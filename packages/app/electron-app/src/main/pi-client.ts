/**
 * PiRpcClient — RPC adapter that talks to the Pi coding-agent over stdio JSONL.
 *
 * Why RPC instead of in-process SDK:
 *   - The upstream `@earendil-works/pi-coding-agent` is an ESM-only package
 *     whose `package.json` `exports` field only declares `"import"`. An
 *     Electron CJS main process cannot `require()` it, and bundling the
 *     whole SDK (with all LLM providers) into our main bundle pulls in
 *     `node:sqlite` which is not available in Electron 33's bundled Node.
 *   - RPC mode (`pi --mode rpc`) runs the agent in a child process that
 *     uses any Node version, so we sidestep both the ESM/CJS boundary and
 *     the node:sqlite version issue.
 *
 * The protocol:
 *   - Stdin: one JSONL command per line. Commands have a `type` discriminator
 *     and an optional `id` for response correlation.
 *   - Stdout: JSONL records. Records with `type: "response"` are correlated
 *     to a pending command by `id`. All other records are forwarded as
 *     `AgentSessionEvent` (or wrapper events like `extension_ui_request`).
 *   - See `packages/coding-agent/src/modes/rpc/rpc-types.ts` and
 *     `rpc-mode.ts` in the upstream repo for the full schema.
 *
 * This module deliberately re-implements the RPC client (instead of
 * importing the upstream `RpcClient`) so the Electron main process never
 * has to load the ESM SDK.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChatMessage, ChatUpdateEvent, PiStatus, SessionId, SessionInfo } from "../shared/api";
import { newId, assistantIdFor } from "../shared/messages";
import { toSessionInfo, type InternalSession } from "../shared/sessions";

export interface PiClientOptions {
	cwd: string;
	/**
	 * Optional explicit path to the Pi CLI entry point
	 * (`packages/coding-agent/dist/cli.js`). Auto-discovered from the
	 * monorepo layout when omitted.
	 */
	cliPath?: string;
}

export type ChatObserver = (event: ChatUpdateEvent) => void;

export interface PiClient {
	listSessions(): Promise<SessionInfo[]>;
	createSession(name?: string): Promise<SessionInfo>;
	openSession(id: SessionId): Promise<SessionInfo>;
	deleteSession(id: SessionId): Promise<void>;
	renameSession(id: SessionId, name: string): Promise<void>;
	getStatus(): PiStatus;
	getHistory(id: SessionId): Promise<ChatMessage[]>;
	prompt(id: SessionId, content: string): Promise<void>;
	abort(id: SessionId): Promise<void>;
	onUpdate(observer: ChatObserver): () => void;
	dispose(): Promise<void>;
}

// ---------- RPC protocol types (subset we actually use) ----------

interface RpcResponse {
	id?: string;
	type: "response";
	command: string;
	success: boolean;
	data?: unknown;
	error?: string;
}

interface RpcEventBase {
	type: string;
	[key: string]: unknown;
}

// ---------- CLI discovery ----------

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function findDefaultCliPath(): string {
	// Walk up from this file looking for `packages/coding-agent/dist/cli.js`.
	// Works in both the built Electron layout (`out/main/index.js`) and
	// during dev runs via `tsx`/`vitest`.
	let dir = __dirname;
	for (let i = 0; i < 10; i++) {
		const candidate = join(dir, "packages/coding-agent/dist/cli.js");
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	throw new Error(
		`Could not find packages/coding-agent/dist/cli.js. Build the monorepo first: \`npm run build\` in the repo root.`,
	);
}

// ---------- PiRpcClient ----------

/**
 * Default implementation that spawns `pi --mode rpc` and speaks the JSONL
 * protocol. Keeps an in-memory cache of sessions and chat history so the
 * renderer can list/render without round-tripping to Pi.
 */
export class PiRpcClient implements PiClient {
	private proc: ChildProcess | null = null;
	private observers: Set<ChatObserver> = new Set();
	private nextId = 1;
	/** In-flight request resolvers, keyed by correlation id. */
	private pending: Map<string, { resolve: (response: RpcResponse) => void; reject: (error: Error) => void }> = new Map();
	/** Ring buffer of recent stderr lines, surfaced on startup failure. */
	private stderrTail: string[] = [];
	private exitError: Error | null = null;

	private activeId: SessionId | null = null;
	/**
	 * Serializes openSession/prompt so two overlapping calls can't clobber
	 * each other's active id.
	 */
	private opChain: Promise<unknown> = Promise.resolve();
	/**
	 * Per-turn assistant message id. Set when a new turn begins (turn_start
	 * or message_start with role=assistant) and cleared when the turn ends
	 * (message_end or turn_end). Every ChatUpdateEvent for the in-flight
	 * turn carries this id so the renderer's reducer puts each turn in its
	 * own bubble instead of merging all turns into one.
	 */
	private currentAssistantMessageId: string | null = null;

	private readonly cwd: string;
	private readonly cliPath: string;
	private readonly metadata: Map<SessionId, InternalSession> = new Map();
	private readonly history: Map<SessionId, ChatMessage[]> = new Map();

	constructor(options: PiClientOptions) {
		this.cwd = options.cwd;
		this.cliPath = options.cliPath ?? findDefaultCliPath();
	}

	// ---------- PiClient surface ----------

	async listSessions(): Promise<SessionInfo[]> {
		// The RPC `get_state` reports the current session only. We merge it
		// with the in-memory sessions this process knows about (sessions
		// created in-memory that haven't been persisted yet).
		const state = await this.rpc<{ sessionFile?: string; sessionId?: string } | null>("get_state", {});
		const result: SessionInfo[] = [];
		const seen = new Set<string>();
		if (state && typeof state.sessionFile === "string") {
			const id = state.sessionId ?? state.sessionFile.split("/").pop()?.replace(/\.jsonl$/, "") ?? state.sessionFile;
			// Promote Pi's real sessionId into our metadata if we don't
			// know it yet. If we *do* already have an entry keyed by the
			// current activeId (typically a short 8-hex placeholder from
			// the legacy createSession path), migrate it in-place to Pi's
			// canonical id so the list never carries two entries for the
			// same Pi session.
			if (!this.metadata.has(id)) {
				if (this.activeId && this.activeId !== id && this.metadata.has(this.activeId)) {
					const prior = this.metadata.get(this.activeId)!;
					this.metadata.delete(this.activeId);
					if (this.history.has(this.activeId)) {
						const h = this.history.get(this.activeId)!;
						this.history.delete(this.activeId);
						this.history.set(id, h);
					}
					this.metadata.set(id, { ...prior, id, modifiedAt: Date.now() });
				} else {
					const now = Date.now();
					// If we have a current active session, inherit its name so
					// the list doesn't show "Untitled" for an existing chat.
					const priorName = this.activeId ? this.metadata.get(this.activeId)?.name : undefined;
					this.metadata.set(id, {
						id,
						name: priorName ?? "Untitled",
						cwd: this.cwd,
						createdAt: now,
						modifiedAt: now,
					});
					if (this.activeId && this.history.has(this.activeId)) {
						this.history.set(id, this.history.get(this.activeId) ?? []);
					}
				}
				// Switch the active id to the canonical Pi sessionId so
				// subsequent operations stay in sync.
				this.activeId = id;
			}
			seen.add(id);
			const internal = this.metadata.get(id);
			result.push({
				id,
				name: internal?.name ?? "Untitled",
				cwd: this.cwd,
				createdAt: internal?.createdAt ?? 0,
				modifiedAt: internal?.modifiedAt ?? 0,
				messageCount: (this.history.get(id) ?? []).length,
				firstMessage: this.history.get(id)?.[0]?.content ?? "",
			});
		}
		for (const [id, internal] of this.metadata) {
			if (seen.has(id)) continue;
			result.push(toSessionInfo(
				internal,
				(this.history.get(id) ?? []).length,
				this.history.get(id)?.[0]?.content ?? "",
			));
		}
		return result.sort((a, b) => b.modifiedAt - a.modifiedAt);
	}

	async createSession(name?: string): Promise<SessionInfo> {
		// Pi assigns its own canonical sessionId (a UUID) on `new_session`.
		// We must wait for that id before publishing the session to the
		// renderer: if we minted a local placeholder id first, the next
		// listSessions would see Pi's id in get_state and *promote* it as
		// a second entry, leaving a ghost row in the sidebar (+2 per
		// + New click). See CLAUDE.md §"Pi sessionId reconciliation".
		await this.rpc("new_session", {});
		const state = await this.rpc<{ sessionId?: string; sessionFile?: string } | null>("get_state", {});
		const piId = (state && typeof state.sessionId === "string")
			? state.sessionId
			: (state && typeof state.sessionFile === "string")
				? (state.sessionFile.split("/").pop()?.replace(/\.jsonl$/, "") ?? newId())
				: newId();
		const now = Date.now();
		const internal: InternalSession = {
			id: piId,
			name: name?.trim() || "New chat",
			cwd: this.cwd,
			createdAt: now,
			modifiedAt: now,
		};
		this.metadata.set(piId, internal);
		this.history.set(piId, []);
		this.activeId = piId;
		return toSessionInfo(internal, 0, "");
	}

	async openSession(id: SessionId): Promise<SessionInfo> {
		const internal = this.metadata.get(id);
		if (!internal) {
			throw new Error(`Session not found: ${id}`);
		}
		const run = async (): Promise<SessionInfo> => {
			if (this.activeId === id) {
				return toSessionInfo(internal, (this.history.get(id) ?? []).length, this.history.get(id)?.[0]?.content ?? "");
			}
			this.activeId = id;
			// Clear any in-flight assistant message id from the previous
			// session — otherwise a delayed text_delta or message_end for
			// the previous session could land in this one.
			this.currentAssistantMessageId = null;
			void this.rpc("new_session", {}).catch(() => {
				// RPC failure is non-fatal here; see createSession.
			});
			const cached = this.history.get(id) ?? [];
			return toSessionInfo(internal, cached.length, cached[0]?.content ?? "");
		};
		const next = this.opChain.then(run, run);
		this.opChain = next.catch(() => undefined);
		return next;
	}

	async deleteSession(id: SessionId): Promise<void> {
		if (this.activeId === id) {
			this.activeId = null;
			// Drop any in-flight id tied to the deleted session so it
			// can't bleed into the fallback session below.
			this.currentAssistantMessageId = null;
		}
		this.metadata.delete(id);
		this.history.delete(id);
		// If the deleted session was the active one, start a new empty session
		// so the renderer always has an active id to talk to.
		if (this.activeId === null) {
			const created = await this.createSession("New chat");
			this.activeId = created.id;
		}
	}

	async renameSession(id: SessionId, name: string): Promise<void> {
		const internal = this.metadata.get(id);
		if (!internal) {
			throw new Error(`Session not found: ${id}`);
		}
		const trimmed = name.trim();
		if (trimmed.length === 0) {
			throw new Error("Session name must not be empty");
		}
		this.metadata.set(id, { ...internal, name: trimmed, modifiedAt: Date.now() });
	}

	getStatus(): PiStatus {
		return {
			provider: null,
			modelId: null,
			thinkingLevel: null,
			sessionId: this.activeId,
			sessionFile: null,
			hasCredential: this.proc !== null,
		};
	}

	async getHistory(id: SessionId): Promise<ChatMessage[]> {
		return [...(this.history.get(id) ?? [])];
	}

	async prompt(id: SessionId, content: string): Promise<void> {
		if (content.trim().length === 0) {
			throw new Error("Prompt content must not be empty");
		}
		if (this.activeId !== id) {
			await this.openSession(id);
		}
		const userMessage: ChatMessage = {
			id: newId(),
			role: "user",
			content,
			createdAt: Date.now(),
		};
		this.appendHistory(id, userMessage);
		await this.rpc("prompt", { message: content, streamingBehavior: "steer" });
	}

	async abort(id: SessionId): Promise<void> {
		if (this.activeId !== id) return;
		await this.rpc("abort", {});
	}

	onUpdate(observer: ChatObserver): () => void {
		this.observers.add(observer);
		return () => {
			this.observers.delete(observer);
		};
	}

	async dispose(): Promise<void> {
		this.observers.clear();
		this.pending.clear();
		if (this.proc) {
			const proc = this.proc;
			this.proc = null;
			try {
				proc.kill("SIGTERM");
			} catch {
				// ignore
			}
			// Give the child a moment to exit cleanly.
			await new Promise<void>((resolve) => {
				const t = setTimeout(() => resolve(), 500);
				proc.once("exit", () => {
					clearTimeout(t);
					resolve();
				});
			});
		}
	}

	// ---------- RPC plumbing ----------

	private async ensureProc(): Promise<void> {
		if (this.proc) return;
		if (this.exitError) throw this.exitError;
		const proc = spawn("node", [this.cliPath, "--mode", "rpc"], {
			cwd: this.cwd,
			stdio: ["pipe", "pipe", "pipe"],
			env: { ...process.env },
		});
		this.proc = proc;

		proc.stderr?.setEncoding("utf8");
		proc.stderr?.on("data", (chunk: string) => {
			for (const line of chunk.split(/\r?\n/)) {
				if (!line) continue;
				this.stderrTail.push(line);
				if (this.stderrTail.length > 50) this.stderrTail.shift();
			}
		});

		proc.stdout?.setEncoding("utf8");
		let buffer = "";
		proc.stdout?.on("data", (chunk: string) => {
			buffer += chunk;
			let idx: number;
			while ((idx = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, idx);
				buffer = buffer.slice(idx + 1);
				if (line.trim().length > 0) this.handleLine(line);
			}
		});

		proc.on("exit", (code) => {
			const err = new Error(
				`Pi RPC process exited unexpectedly with code ${code ?? "null"}.\n` +
					`Stderr tail:\n${this.stderrTail.join("\n")}`,
			);
			this.exitError = err;
			this.proc = null;
			// Reject all in-flight requests so callers don't hang.
			for (const [, pending] of this.pending) {
				pending.reject(err);
			}
			this.pending.clear();
		});
	}

	private handleLine(line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			// Non-JSON line (e.g. a stray warning). Ignore.
			return;
		}
		if (!parsed || typeof parsed !== "object") return;
		const obj = parsed as RpcEventBase;
		if (obj.type === "response") {
			const resp = obj as unknown as RpcResponse;
			if (resp.id) {
				const pending = this.pending.get(resp.id);
				if (pending) {
					this.pending.delete(resp.id);
					if (resp.success) pending.resolve(resp);
					else pending.reject(new Error(resp.error ?? "RPC error"));
				}
			}
			return;
		}
		// Treat everything else as an AgentSessionEvent we can forward.
		this.handleEvent(obj);
	}

	private handleEvent(event: RpcEventBase): void {
		if (this.activeId === null) return;
		// Each new turn gets a fresh message id so the renderer renders one
		// bubble per turn. Pi's current RPC events don't include a stable
		// per-message id on `message_start`, so we mint one on `turn_start`
		// and only adopt `message.id` if Pi ever supplies one (forward
		// compat — preferring it would survive across multiple streaming
		// events for the same assistant message).
		if (event.type === "turn_start") {
			this.currentAssistantMessageId = newId();
		} else if (event.type === "message_start") {
			const msg = (event as { message?: { id?: string; role?: string } }).message;
			if (msg?.role === "assistant" && typeof msg.id === "string" && msg.id.length > 0) {
				this.currentAssistantMessageId = msg.id;
			}
		} else if (event.type === "turn_end") {
			this.currentAssistantMessageId = null;
		}

		const assistantId = this.currentAssistantMessageId ?? (this.activeId ? assistantIdFor(this.activeId) : "");
		if (event.type === "message_update") {
			const inner = (event as { assistantMessageEvent?: { type: string; [k: string]: unknown } }).assistantMessageEvent;
			if (inner && inner.type === "text_delta") {
				// Defensive: if Pi streamed text_delta without a preceding
				// turn_start / message_start, mint a fresh id so the
				// bubble stays scoped to this turn (a later turn_end or
				// message_end can then clear it).
				if (this.currentAssistantMessageId === null) {
					this.currentAssistantMessageId = newId();
				}
				const delta = typeof inner.delta === "string" ? inner.delta : "";
				this.emit({ sessionId: this.activeId, messageId: this.currentAssistantMessageId, delta, isStreaming: true });
			}
		} else if (event.type === "message_end") {
			const msg = (event as { message?: { role: string; content?: Array<{ type: string; text?: string }> } }).message;
			if (msg?.role === "assistant") {
				const finalText = (msg.content ?? [])
					.filter((c) => c.type === "text")
					.map((c) => c.text ?? "")
					.join("");
				const finalMessage: ChatMessage = {
					id: assistantId,
					role: "assistant",
					content: finalText,
					createdAt: Date.now(),
				};
				this.appendHistory(this.activeId, finalMessage);
				this.emit({ sessionId: this.activeId, messageId: assistantId, finalContent: finalText, isStreaming: false });
				// The turn's assistant message is over; clear the id so the
				// next message_start / turn_start mints a fresh one.
				this.currentAssistantMessageId = null;
			}
		}
	}

	private emit(event: ChatUpdateEvent): void {
		for (const observer of this.observers) {
			try {
				observer(event);
			} catch {
				// Observers are best-effort.
			}
		}
	}

	private appendHistory(id: SessionId, message: ChatMessage): void {
		const existing = this.history.get(id) ?? [];
		const idx = existing.findIndex((m) => m.id === message.id);
		if (idx >= 0) {
			const next = existing.slice();
			next[idx] = message;
			this.history.set(id, next);
		} else {
			this.history.set(id, [...existing, message]);
		}
	}

	private async rpc<T>(command: string, body: Record<string, unknown>): Promise<T> {
		await this.ensureProc();
		const id = String(this.nextId++);
		const line = JSON.stringify({ id, type: command, ...body }) + "\n";
		return new Promise<T>((resolve, reject) => {
			if (!this.proc?.stdin) {
				reject(new Error("Pi RPC process is not running"));
				return;
			}
			this.pending.set(id, {
				resolve: (resp) => resolve(resp.data as T),
				reject,
			});
			this.proc.stdin.write(line, (err) => {
				if (err) {
					this.pending.delete(id);
					reject(err);
				}
			});
		});
	}
}
