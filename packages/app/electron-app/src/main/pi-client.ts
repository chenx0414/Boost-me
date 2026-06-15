/**
 * Thin adapter around the Pi coding-agent SDK.
 *
 * Responsibilities:
 *   - Create / open / list sessions via SessionManager.
 *   - Subscribe to AgentSession events and re-emit them as ChatUpdateEvent
 *     payloads to a single observer (the IPC layer).
 *   - Expose prompt / abort / history primitives that are easy to mock in tests.
 *
 * The adapter is intentionally stateless beyond the active session; the
 * SessionStore owns persistence and the IPC layer owns channel routing.
 */

import { createAgentSession, type AgentSession, type AgentSessionEvent, SessionManager } from "@earendil-works/pi-coding-agent";
import type { ChatMessage, ChatUpdateEvent, PiStatus, SessionId, SessionInfo } from "../shared/api";
import { toSessionInfo, type InternalSession } from "../shared/sessions";
import { newId } from "../shared/messages";

export interface PiClientOptions {
	cwd: string;
}

export interface SessionChatMessage {
	role: "user" | "assistant" | "system";
	content: string;
	toolName?: string;
}

export type ChatObserver = (event: ChatUpdateEvent) => void;

/**
 * The minimal surface the IPC layer needs from the SDK.
 * Defined as an interface so tests can pass a mock without booting Electron.
 */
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

/**
 * Default in-process implementation. It boots one `AgentSession` at a time
 * (the "active" session) and proxies all events through the observer.
 *
 * Note: Pi's SessionManager does not yet expose a delete API in the
 * documented surface, so deleteSession is implemented as "remove the file
 * from disk via the agent directory layout". We keep it best-effort.
 */
export class PiSdkClient implements PiClient {
	private activeSession: AgentSession | null = null;
	private activeId: SessionId | null = null;
	private observers: Set<ChatObserver> = new Set();
	private unsubscribe: (() => void) | null = null;
	private readonly cwd: string;
	private readonly history: Map<SessionId, ChatMessage[]> = new Map();
	private readonly metadata: Map<SessionId, InternalSession> = new Map();
	/**
	 * Serializes openSession/prompt so that two overlapping invocations
	 * can't clobber each other's active session / id. Concurrent callers
	 * chain onto the same promise; the last one's result wins for activeId.
	 */
	private opChain: Promise<unknown> = Promise.resolve();

	constructor(options: PiClientOptions) {
		this.cwd = options.cwd;
	}

	async listSessions(): Promise<SessionInfo[]> {
		// Merge two sources of truth: sessions persisted on disk (via
		// SessionManager.list) and any in-memory-only entries that this
		// client knows about (e.g. fallbacks created after the user
		// deleted the last session).
		const persisted = await SessionManager.list(this.cwd);
		const result: SessionInfo[] = [];
		const seen = new Set<string>();
		for (const info of persisted) {
			seen.add(info.id);
			const displayName = info.name ?? (info.firstMessage.slice(0, 32) || "Untitled");
			result.push(toSessionInfo(
				{
					id: info.id,
					name: displayName,
					cwd: info.cwd || this.cwd,
					createdAt: info.created.getTime(),
					modifiedAt: info.modified.getTime(),
				},
				info.messageCount,
				info.firstMessage,
			));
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
		const id = newId();
		const now = Date.now();
		const internal: InternalSession = {
			id,
			name: name?.trim() || "New chat",
			cwd: this.cwd,
			createdAt: now,
			modifiedAt: now,
		};
		this.metadata.set(id, internal);
		this.history.set(id, []);
		return toSessionInfo(internal, 0, "");
	}

	async openSession(id: SessionId): Promise<SessionInfo> {
		const internal = this.metadata.get(id);
		if (!internal) {
			throw new Error(`Session not found: ${id}`);
		}
		const run = async (): Promise<SessionInfo> => {
			// If the requested id is already the active one, no work to do.
			if (this.activeId === id && this.activeSession) {
				return toSessionInfo(internal, (this.history.get(id) ?? []).length, this.history.get(id)?.[0]?.content ?? "");
			}
			await this.tearDownActive();
			const sessionManager = SessionManager.create(this.cwd);
			const { session } = await createAgentSession({ sessionManager });
			this.activeSession = session;
			this.activeId = id;
			this.wireSession(session, id);
			const cached = this.history.get(id) ?? [];
			return toSessionInfo(internal, cached.length, cached[0]?.content ?? "");
		};
		const next = this.opChain.then(run, run);
		// Swallow rejections on the chain itself so a failure in one op
		// doesn't poison subsequent ones, but re-throw for the caller.
		this.opChain = next.catch(() => undefined);
		return next;
	}

	async deleteSession(id: SessionId): Promise<void> {
		if (this.activeId === id) {
			await this.tearDownActive();
		}
		this.metadata.delete(id);
		this.history.delete(id);
		// Best-effort: Pi's SessionManager doesn't expose a public delete,
		// so we only forget it locally. A future iteration can call into
		// the agent dir to remove the file.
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
		const session = this.activeSession;
		const model = session?.model;
		return {
			provider: model?.provider ?? null,
			modelId: model?.id ?? null,
			thinkingLevel: session?.thinkingLevel ?? null,
			sessionId: this.activeId,
			sessionFile: session?.sessionFile ?? null,
			hasCredential: Boolean(model),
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
		const session = this.activeSession;
		if (!session) {
			throw new Error(`No active session for ${id}`);
		}
		if (session.isStreaming) {
			throw new Error("Another prompt is already in flight for this session");
		}
		const userMessage: ChatMessage = {
			id: newId(),
			role: "user",
			content,
			createdAt: Date.now(),
		};
		this.appendHistory(id, userMessage);
		// Pi AgentSession.prompt handles streaming; we just await completion.
		await session.prompt(content);
	}

	async abort(id: SessionId): Promise<void> {
		if (this.activeId !== id) return;
		const session = this.activeSession;
		if (!session) return;
		await session.abort();
	}

	onUpdate(observer: ChatObserver): () => void {
		this.observers.add(observer);
		return () => {
			this.observers.delete(observer);
		};
	}

	async dispose(): Promise<void> {
		await this.tearDownActive();
		this.observers.clear();
	}

	private wireSession(session: AgentSession, id: SessionId): void {
		const assistantId = `${id}-assistant`;
		const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
			this.handleEvent(id, assistantId, event);
		});
		// Defensive: if a prior listener was somehow left registered,
		// tear it down before we overwrite the handle.
		if (this.unsubscribe) {
			this.unsubscribe();
		}
		this.unsubscribe = unsubscribe;
	}

	private handleEvent(sessionId: SessionId, assistantId: string, event: AgentSessionEvent): void {
		if (event.type === "message_update") {
			const inner = event.assistantMessageEvent as { type: string; [key: string]: unknown };
			if (inner.type === "text_delta") {
				const delta = typeof inner.delta === "string" ? inner.delta : "";
				this.emit({ sessionId, messageId: assistantId, delta, isStreaming: true });
			} else if (inner.type === "toolcall_start") {
				// `contentIndex` points at the tool call entry inside
				// `partial.content`. Extract id + name; arguments arrive via
				// subsequent `toolcall_delta` events (see backlog item).
				const contentIndex = typeof inner.contentIndex === "number" ? inner.contentIndex : -1;
				const partial = inner.partial as { content?: Array<{ id?: string; name?: string; type?: string }> } | undefined;
				const block = contentIndex >= 0 ? partial?.content?.[contentIndex] : undefined;
				if (block && block.id && block.name) {
					this.emit({
						sessionId,
						messageId: assistantId,
						toolCall: { id: block.id, name: block.name, arguments: {} },
						isStreaming: true,
					});
				}
			}
			// Other message_update variants (toolcall_delta, thinking_*) are
			// intentionally not surfaced as chat updates yet; see P1 backlog.
		} else if (event.type === "message_end") {
			const msg = event.message;
			if (msg.role === "assistant") {
				const finalText = msg.content
					.filter((c) => c.type === "text")
					.map((c) => ("text" in c ? c.text : ""))
					.join("");
				const finalTools = msg.content
					.filter((c) => c.type === "toolCall")
					.map((c) => ("id" in c && "name" in c ? { id: c.id, name: c.name, arguments: (c as { arguments?: Record<string, unknown> }).arguments ?? {} } : null))
					.filter((t): t is { id: string; name: string; arguments: Record<string, unknown> } => t !== null);
				const finalMessage: ChatMessage = {
					id: assistantId,
					role: "assistant",
					content: finalText,
					toolCalls: finalTools.length > 0 ? finalTools : undefined,
					createdAt: Date.now(),
				};
				this.appendHistory(sessionId, finalMessage);
				this.emit({ sessionId, messageId: assistantId, finalContent: finalText, isStreaming: false });
			}
		}
	}

	private appendHistory(id: SessionId, message: ChatMessage): void {
		const existing = this.history.get(id) ?? [];
		// Replace any in-progress message with the same id (e.g. on final).
		const idx = existing.findIndex((m) => m.id === message.id);
		if (idx >= 0) {
			const next = existing.slice();
			next[idx] = message;
			this.history.set(id, next);
		} else {
			this.history.set(id, [...existing, message]);
		}
	}

	private emit(event: ChatUpdateEvent): void {
		for (const observer of this.observers) {
			try {
				observer(event);
			} catch {
				// Observers are best-effort; never let one break the chain.
			}
		}
	}

	private async tearDownActive(): Promise<void> {
		if (this.unsubscribe) {
			this.unsubscribe();
			this.unsubscribe = null;
		}
		if (this.activeSession) {
			this.activeSession.dispose();
			this.activeSession = null;
		}
		this.activeId = null;
	}
}
