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

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChatMessage, ChatUpdateEvent, PiModel, PiStatus, SessionId, SessionInfo } from "../shared/api";
import { newId, assistantIdFor } from "../shared/messages";
import { scanSessionDir, toSessionInfo, parseSessionHistory, type InternalSession } from "../shared/sessions";
import { loadUserAndSoul, type LoadUserAndSoulOptions, type LoadUserAndSoulResult } from "../shared/user-soul";

const execFileAsync = promisify(execFile);

/** Best-effort "move to trash" for one file. Never throws. */
async function defaultTrash(filePath: string): Promise<void> {
	try {
		await execFileAsync("trash", [filePath]);
		return;
	} catch {
		// `trash` CLI is unavailable on Windows / minimal Linux; fall back.
	}
	try {
		await unlink(filePath);
	} catch {
		// Best-effort: deleting is a courtesy — the metadata entry is
		// already removed from the in-memory map, so a leftover file
		// just means a future listSessions will skip it (header check
		// still works) or the user can rm it manually.
	}
}

export interface PiClientOptions {
	cwd: string;
	/**
	 * Optional explicit path to the Pi CLI entry point
	 * (`packages/coding-agent/dist/cli.js`). Auto-discovered from the
	 * monorepo layout when omitted.
	 */
	cliPath?: string;
	/**
	 * Absolute path to the directory where Pi stores per-cwd session
	 * JSONL files (typically `~/.pi/agent/sessions/--<encoded-cwd>--/`).
	 * When set, the client scans this directory on the first
	 * `listSessions` call to hydrate the in-memory metadata map from
	 * previously-persisted sessions. Without it, the client behaves as
	 * before (single-session per boot, in-memory only).
	 */
	sessionDir?: string;
	/**
	 * Helper that moves a file to the OS trash (or deletes it on
	 * platforms where `trash` is unavailable). Defaults to a best-
	 * effort implementation: `child_process.execFile("trash", ...)`
	 * with an `fs.unlink` fallback. Tests can inject a mock to assert
	 * the call without spawning a subprocess.
	 */
	trash?: (filePath: string) => Promise<void>;
	/**
	 * Optional configuration for the USER.md / SOUL.md auto-loader.
	 * When provided, the client reads `~/.pi/agent/USER.md` and
	 * `~/.pi/agent/SOUL.md` (or the explicit `agentDir` override) at
	 * subprocess-spawn time and forwards their content to Pi via the
	 * `--append-system-prompt` flag. See `src/shared/user-soul.ts` for
	 * the discovery order and XML-block format. When omitted, no
	 * auto-loading happens (legacy / test default).
	 */
	userSoulConfig?: LoadUserAndSoulOptions;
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
	/**
	 * Restart the Pi RPC subprocess so the next prompt picks up the
	 * current contents of USER.md / SOUL.md. The in-memory `activeId`
	 * and chat history are preserved; the next `rpc()` call lazily
	 * spawns a fresh subprocess (with the new `--append-system-prompt`
	 * flag), and `openSession(activeId)` re-issues `switch_session` on
	 * the new proc to restore the active session. Returns the active
	 * session id (unchanged) or `null` if no session is active.
	 */
	reloadUserSoul(): Promise<SessionId | null>;
	/**
	 * List the models the running Pi subprocess currently sees (req-9).
	 * Maps to the `get_available_models` RPC. The returned list includes
	 * custom providers from `models.json` (the registry reads them at
	 * subprocess startup; mid-flight edits to `models.json` are picked
	 * up only after `reloadModelsJson`).
	 */
	listAvailableModels(): Promise<PiModel[]>;
	/**
	 * Set the active provider / model (req-9). Maps to the `set_model`
	 * RPC. Throws when the subprocess rejects the combination.
	 */
	setActiveModel(provider: string, modelId: string): Promise<void>;
	/**
	 * Read the cached provider / model / thinking level. Returns `null`
	 * for each field when no subprocess has been spawned yet. The
	 * underlying cache is refreshed by `listSessions` and `createSession`
	 * (both call `get_state`) and by `setActiveModel` (post-RPC).
	 */
	getActiveModelInfo(): { provider: string | null; modelId: string | null; thinkingLevel: string | null };
	/**
	 * Restart the Pi subprocess so it re-reads `models.json` and
	 * `auth.json` from disk (req-9). Same semantics as `reloadUserSoul`:
	 * kills the proc, drops in-flight RPCs, lazily re-spawns on the next
	 * `rpc()`, preserves `activeId`, and re-issues `switch_session` on
	 * the new proc. Best-effort: a failed re-open is logged and the
	 * user can retry via the next prompt.
	 */
	reloadModelsJson(): Promise<void>;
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
	/**
	 * Cached copy of the most recent `get_state` response's model
	 * sub-fields (req-9). Refreshed by `refreshStateCache` after every
	 * `get_state` RPC and by `setActiveModel` after a successful
	 * `set_model`. Read by `getStatus()` and `getActiveModelInfo()` so
	 * the renderer's "current provider / model" display stays in
	 * lockstep with the running Pi subprocess. Defaults to all-`null`
	 * when no proc is up.
	 */
	private statusCache: {
		provider: string | null;
		modelId: string | null;
		thinkingLevel: string | null;
	} = { provider: null, modelId: null, thinkingLevel: null };

	private readonly cwd: string;
	private readonly cliPath: string;
	private readonly sessionDir: string | undefined;
	private readonly trash: (filePath: string) => Promise<void>;
	private readonly userSoulConfig: LoadUserAndSoulOptions | undefined;
	/**
	 * Pre-computed USER.md / SOUL.md status for `getStatus().userSoulStatus`.
	 * Computed once at construction (the same `loadUserAndSoul` result is
	 * also used in `ensureProc` to build the spawn argv). The renderer
	 * consumes the status without re-reading the disk.
	 */
	private readonly userSoulStatus: { hasUserContext: boolean; hasAgentSoul: boolean } | undefined;
	private readonly metadata: Map<SessionId, InternalSession> = new Map();
	private readonly history: Map<SessionId, ChatMessage[]> = new Map();
	/**
	 * True once the session dir has been scanned and its entries merged
	 * into `metadata`. Cold-start only: subsequent `listSessions` calls
	 * are pure-memory and won't re-read disk.
	 */
	private diskLoaded: boolean = false;
	/**
	 * Set of session ids the user has deleted in this process. Used by
	 * `loadFromDiskIfNeeded` to skip re-hydrating a session whose file
	 * still exists on disk because `trash` failed (the trash helper is
	 * best-effort and never throws — without the tombstone, a failed
	 * delete would resurrect as a ghost on the next restart).
	 */
	private readonly deletedIds: Set<SessionId> = new Set();

	constructor(options: PiClientOptions) {
		this.cwd = options.cwd;
		this.cliPath = options.cliPath ?? findDefaultCliPath();
		this.sessionDir = options.sessionDir;
		this.trash = options.trash ?? defaultTrash;
		this.userSoulConfig = options.userSoulConfig;
		// Compute the user/soul status once at construction. The
		// formatted blocks are not retained — they are emitted in
		// `ensureProc` as the `--append-system-prompt` flag value.
		if (this.userSoulConfig) {
			const result: LoadUserAndSoulResult = loadUserAndSoul(this.userSoulConfig);
			this.userSoulStatus = {
				hasUserContext: result.userContextFile !== undefined,
				hasAgentSoul: result.agentSoulFile !== undefined,
			};
		} else {
			this.userSoulStatus = undefined;
		}
	}

	// ---------- PiClient surface ----------

	async listSessions(): Promise<SessionInfo[]> {
		// On the first call of this process, hydrate metadata from the
		// on-disk session dir so sessions from previous app runs are
		// visible in the sidebar. Skipped when no sessionDir is
		// configured (e.g. legacy callers / tests).
		this.loadFromDiskIfNeeded();
		// The RPC `get_state` reports the current session only. We merge it
		// with the in-memory sessions this process knows about (sessions
		// created in-memory that haven't been persisted yet).
		const state = await this.rpc<{ sessionFile?: string; sessionId?: string; model?: { provider?: string; id?: string } | null; thinkingLevel?: string | null } | null>("get_state", {});
		// req-9: refresh the status cache from the live state so
		// `getStatus()` reports the actual provider / model / thinking
		// level (was hardcoded to `null` in req-1).
		if (state) {
			this.statusCache = {
				provider: state.model?.provider ?? null,
				modelId: state.model?.id ?? null,
				thinkingLevel: state.thinkingLevel ?? null,
			};
		}
		const result: SessionInfo[] = [];
		const seen = new Set<string>();
		if (state && typeof state.sessionFile === "string") {
			const id = state.sessionId ?? state.sessionFile.split("/").pop()?.replace(/\.jsonl$/, "") ?? newId();
			// Skip ids the user has deleted in this process — see the
			// `deletedIds` field. Without this, a stale get_state reply
			// for the deleted session would re-introduce it here.
			if (!this.deletedIds.has(id)) {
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
		const state = await this.rpc<{ sessionId?: string; sessionFile?: string; model?: { provider?: string; id?: string } | null; thinkingLevel?: string | null } | null>("get_state", {});
		// req-9: refresh the status cache so the renderer's "active
		// provider / model" display picks up the values that came with
		// the new session.
		if (state) {
			this.statusCache = {
				provider: state.model?.provider ?? null,
				modelId: state.model?.id ?? null,
				thinkingLevel: state.thinkingLevel ?? null,
			};
		}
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
			// Resume via switch_session so Pi loads the on-disk history
			// (file, leaf, context) for this session. Falls back to
			// new_session when the session has no on-disk file yet (e.g.
			// a session minted during this process that has not been
			// flushed to disk — that path still has to work).
			if (internal.sessionFile) {
				void this.rpc("switch_session", { sessionPath: internal.sessionFile }).catch(() => {
					// RPC failure is non-fatal; the UI will show whatever
					// history is in our cache and Pi will recover on the
					// next prompt.
				});
			} else {
				void this.rpc("new_session", {}).catch(() => {
					// RPC failure is non-fatal here; see createSession.
				});
			}
			const cached = this.history.get(id) ?? [];
			return toSessionInfo(internal, cached.length, cached[0]?.content ?? "");
		};
		const next = this.opChain.then(run, run);
		this.opChain = next.catch(() => undefined);
		return next;
	}

	async deleteSession(id: SessionId): Promise<void> {
		const internal = this.metadata.get(id);
		if (this.activeId === id) {
			this.activeId = null;
			// Drop any in-flight id tied to the deleted session so it
			// can't bleed into the fallback session below.
			this.currentAssistantMessageId = null;
		}
		// Record the tombstone BEFORE removing from metadata so a
		// concurrent listSessions (mid-delete) cannot re-hydrate the
		// file via loadFromDiskIfNeeded.
		this.deletedIds.add(id);
		this.metadata.delete(id);
		this.history.delete(id);
		// Best-effort physical delete: trashing the file keeps the
		// session gone across restarts. Done after the in-memory cleanup
		// so a trash failure can't leave the UI in a weird half-state.
		if (internal?.sessionFile) {
			void this.trash(internal.sessionFile);
		}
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
		// req-9: provider / modelId / thinkingLevel are read from the
		// statusCache populated by `listSessions` / `createSession` /
		// `setActiveModel`. Pre-req-9 these were hardcoded to `null`
		// because no `get_state` bridge existed.
		return {
			provider: this.statusCache.provider,
			modelId: this.statusCache.modelId,
			thinkingLevel: this.statusCache.thinkingLevel,
			sessionId: this.activeId,
			sessionFile: null,
			hasCredential: this.proc !== null,
			userSoulStatus: this.userSoulStatus,
		};
	}

	async getHistory(id: SessionId): Promise<ChatMessage[]> {
		// Cold-start: hydrate from the JSONL if we haven't yet for this
		// id. Subsequent listSessions calls also go through
		// loadFromDiskIfNeeded, but that only fills `metadata` — history
		// is per-id and lazy.
		if (!this.history.has(id)) {
			const internal = this.metadata.get(id);
			const filePath = internal?.sessionFile;
			if (filePath) {
				const entries = parseSessionHistory(filePath);
				const messages: ChatMessage[] = entries.map((e) => ({
					id: e.id,
					role: e.role,
					content: e.content,
					createdAt: e.timestamp,
				}));
				this.history.set(id, messages);
			} else {
				this.history.set(id, []);
			}
		}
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

	// ---------- USER.md / SOUL.md hot reload (req-8) ----------

	/**
	 * Restart the Pi subprocess so the next prompt picks up the current
	 * USER.md / SOUL.md content. The subprocess is the only place
	 * where the formatted append-system-prompt lives (it is collected
	 * at startup by the vendored `resource-loader`), so the only way
	 * to make a new value take effect is to spawn a fresh proc.
	 *
	 * `activeId` and the in-memory chat history are preserved; the
	 * `restartProc` step below clears `activeId` momentarily so the
	 * eager `openSession(id)` call goes through the `switch_session`
	 * branch on the new proc, restoring the leaf + history. If the
	 * eager re-open fails (e.g. the new proc died again), the user's
	 * next prompt will retry via the normal `openSession` path.
	 *
	 * In-flight RPCs at the time of restart are rejected with a clear
	 * error so the renderer can show a toast and let the user retry.
	 */
	async reloadUserSoul(): Promise<SessionId | null> {
		// Capture the active id *before* restarting — after `restartProc`
		// we want to re-open the same session on the new proc, which
		// requires going through the `activeId !== id` branch of
		// `openSession` (the early-return branch would short-circuit
		// because we never reset `activeId`).
		const id = this.activeId;
		await this.restartProc();
		if (id) {
			// Clear activeId so the openSession below issues a fresh
			// `switch_session` (or `new_session`) RPC on the new proc.
			// The renderer can re-render the chat with the cached
			// history we kept in `this.history`.
			this.activeId = null;
			// Re-open the active session on the new proc. Failures are
			// non-fatal: a `switch_session` RPC failure (e.g. the new
			// proc died again) just means the next prompt will retry.
			// A `Session not found` (id missing from metadata) is the
			// same — the user can pick another session from the
			// sidebar. Logged so the developer console surfaces it.
			try {
				await this.openSession(id);
			} catch (error) {
				// eslint-disable-next-line no-console
				console.warn(
					`PiRpcClient.reloadUserSoul: re-open of session ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
		return id;
	}

	// ---------- LLM config panel methods (req-9) ----------

	/**
	 * List the models Pi currently knows about. The vendored RPC
	 * returns the full registry (built-in + custom providers from
	 * `models.json`); we normalise to the renderer's `PiModel` shape
	 * with the auth / hidden / custom flags defaulted to `false` —
	 * the renderer-facing `LlmConfigService` overlays the auth state
	 * from `auth.json` before returning the snapshot to the UI.
	 */
	async listAvailableModels(): Promise<PiModel[]> {
		const { models } = await this.rpc<{ models: Array<{
			provider: string;
			id: string;
			name?: string;
			reasoning?: boolean;
			input?: ("text" | "image")[];
			contextWindow?: number;
			maxTokens?: number;
			cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
			api?: string;
			// Pi's Model type makes baseUrl a required field (see
			// `packages/ai/src/types.ts`). For built-in providers Pi
			// returns its canonical endpoint (e.g.
			// `https://api.minimaxi.com/anthropic` for `minimax-cn`);
			// for custom providers it returns whatever the user put
			// in `models.json`. The renderer (and the ping path)
			// previously fell back to a hardcoded `<provider>.example.com`
			// guess when this field was missing — which made ping
			// for any non-Anthropic built-in provider route to a
			// non-existent host and surface as `auth: Request not
			// allowed`. We project it through to the overlay layer;
			// `LlmConfigService.list()` then uses it as a fallback
			// when the user has no `models.json` override.
			baseUrl?: string;
		}> }>("get_available_models", {});
		return models.map((m) => ({
			provider: m.provider,
			id: m.id,
			name: m.name,
			reasoning: m.reasoning ?? false,
			input: m.input ?? ["text"],
			contextWindow: m.contextWindow ?? 128000,
			maxTokens: m.maxTokens ?? 16384,
			cost: m.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			api: m.api ?? "",
			baseUrl: m.baseUrl,
			hasCredential: false, // filled by LlmConfigService before reaching the renderer
			isUsingOAuth: false,
			isCustom: false,
			isHidden: false,
		}));
	}

	/**
	 * Switch the active model. The Pi subprocess mutates its
	 * in-memory session state and starts using the new model for the
	 * next `prompt`. We eagerly update `statusCache` so the renderer's
	 * "current model" pill updates without waiting for the next
	 * `get_state` round trip.
	 */
	async setActiveModel(provider: string, modelId: string): Promise<void> {
		await this.rpc("set_model", { provider, modelId });
		this.statusCache = { ...this.statusCache, provider, modelId };
	}

	/**
	 * Read the cached active-model triple. Returned by-value so callers
	 * can hold onto the snapshot without seeing subsequent mutations.
	 */
	getActiveModelInfo(): { provider: string | null; modelId: string | null; thinkingLevel: string | null } {
		return { ...this.statusCache };
	}

	/**
	 * Restart the subprocess so the next prompt picks up the current
	 * `models.json` / `auth.json` content. Mirrors `reloadUserSoul`:
	 * kills the proc, drops in-flight RPCs, lazily re-spawns on the
	 * next `rpc()`, preserves `activeId`, and re-opens the same
	 * session on the new proc so the user does not lose their chat
	 * context. A failed re-open is logged but does not reject.
	 */
	async reloadModelsJson(): Promise<void> {
		// Capture the active id *before* restarting so the eager
		// re-open below goes through the `activeId !== id` branch of
		// `openSession` (the early-return branch would short-circuit
		// because we never reset `activeId`).
		const id = this.activeId;
		await this.restartProc();
		if (id) {
			this.activeId = null;
			try {
				await this.openSession(id);
			} catch (error) {
				// eslint-disable-next-line no-console
				console.warn(
					`PiRpcClient.reloadModelsJson: re-open of session ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
		// The new proc's first `get_state` call (during listSessions or
		// createSession) repopulates `statusCache` with the new model
		// registry; no explicit refresh needed here.
	}

	/**
	 * Stop the current subprocess, reject in-flight RPCs, and reset
	 * internal state so the next `rpc()` lazily re-spawns. Used by
	 * `reloadUserSoul` (req-8) and could be reused by future features
	 * (e.g. a "restart Pi" button in Settings).
	 *
	 * Not part of the public `PiClient` interface — restart is a
	 * private implementation detail of the spawn-based client.
	 */
	private async restartProc(): Promise<void> {
		// Capture `proc` in a local so the SIGTERM handler can null it
		// without us touching `this.proc` twice.
		const proc = this.proc;
		this.proc = null;
		this.exitError = null;
		this.stderrTail = [];
		const restartError = new Error("Pi RPC subprocess was restarted (USER.md / SOUL.md hot reload)");
		for (const [, pending] of this.pending) {
			pending.reject(restartError);
		}
		this.pending.clear();
		if (proc) {
			try {
				proc.kill("SIGTERM");
			} catch {
				// ignore
			}
			// Wait for the child to actually exit before returning; this
			// prevents a race where the next `ensureProc()` runs while
			// the old proc is still draining its stdio.
			await new Promise<void>((resolve) => {
				const t = setTimeout(() => resolve(), 500);
				proc.once("exit", () => {
					clearTimeout(t);
					resolve();
				});
				// If the proc already exited before we attached the
				// listener, the `exit` event won't fire — guard with a
				// short poll.
				if (proc.exitCode !== null) {
					clearTimeout(t);
					resolve();
				}
			});
		}
		// Also clear the per-turn assistant message id: the in-flight
		// turn (if any) is gone with the subprocess, and a stale id
		// would otherwise attach a new turn's bubble to the old id.
		this.currentAssistantMessageId = null;
	}

	// ---------- RPC plumbing ----------

	private async ensureProc(): Promise<void> {
		if (this.proc) return;
		if (this.exitError) throw this.exitError;
		// Build the spawn argv. The base shape is `[cli, "--mode", "rpc"]`;
		// when a `userSoulConfig` was provided, the formatted USER/SOUL
		// blocks (if any were discovered) are forwarded as the value of
		// the `--append-system-prompt` flag, which the vendored
		// `resource-loader` collects and `buildSystemPrompt` injects
		// into the system prompt (see the `appendSystemPrompt` field of
		// `BuildSystemPromptOptions`). See `src/shared/user-soul.ts`.
		const argv: string[] = [this.cliPath, "--mode", "rpc"];
		if (this.userSoulConfig) {
			const formatted = loadUserAndSoul(this.userSoulConfig).formattedAppend;
			if (formatted.length > 0) {
				argv.push("--append-system-prompt", formatted);
			}
		}
		const proc = spawn("node", argv, {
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

	/**
	 * On the first listSessions of this process, scan the Pi session
	 * dir and merge every entry into `metadata`. Idempotent: a no-op on
	 * subsequent calls (and on sessions created in-memory after load).
	 *
	 * Pre-populates the `history` map per id (from each file's message
	 * entries) so the first listSessions call returns a complete
	 * SessionInfo — `messageCount` and `firstMessage` are derived from
	 * the in-memory history, and an empty history would surface the
	 * session as a 0-message ghost.
	 */
	private loadFromDiskIfNeeded(): void {
		if (this.diskLoaded) return;
		this.diskLoaded = true;
		if (!this.sessionDir) return;
		const infos = scanSessionDir(this.sessionDir);
		const now = Date.now();
		for (const info of infos) {
			if (this.metadata.has(info.id)) continue;
			// Skip ids the user already deleted this process — see the
			// comment on `deletedIds`. Without this, a failed trash
			// would resurrect the session on the next listSessions.
			if (this.deletedIds.has(info.id)) continue;
			const internal: InternalSession = {
				id: info.id,
				name: info.name,
				cwd: info.cwd || this.cwd,
				createdAt: info.createdAt,
				modifiedAt: info.modifiedAt || now,
				sessionFile: info.sessionFile,
			};
			this.metadata.set(info.id, internal);
			if (info.sessionFile) {
				const entries = parseSessionHistory(info.sessionFile);
				const messages: ChatMessage[] = entries.map((e) => ({
					id: e.id,
					role: e.role,
					content: e.content,
					createdAt: e.timestamp,
				}));
				this.history.set(info.id, messages);
			}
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
