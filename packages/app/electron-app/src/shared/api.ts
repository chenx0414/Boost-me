/**
 * Shared types for the IPC bridge between Electron main, preload, and renderer.
 *
 * These types are duplicated on both sides of the contextBridge boundary.
 * Keep them dependency-free so they can be imported from main (Node) and
 * renderer (browser) without pulling in Pi/Electron types.
 */

/** Identifier for a session - opaque to the renderer. */
export type SessionId = string;

/** Roles a chat message can take. */
export type MessageRole = "user" | "assistant" | "system";

/** Tool call referenced from an assistant message. */
export interface ToolCall {
	id: string;
	name: string;
	arguments: Record<string, unknown>;
}

/** A single message in a chat. */
export interface ChatMessage {
	id: string;
	role: MessageRole;
	content: string;
	toolCalls?: ToolCall[];
	createdAt: number;
}

/** Lightweight session metadata, safe to send to the renderer. */
export interface SessionInfo {
	id: SessionId;
	name: string;
	cwd: string;
	createdAt: number;
	modifiedAt: number;
	messageCount: number;
	firstMessage: string;
	/**
	 * Absolute path to the on-disk JSONL session file. Only present for
	 * sessions loaded from disk (via scanSessionDir); sessions minted
	 * during the current process boot may not have it until the first
	 * listSessions reconcile. The renderer should not depend on it.
	 */
	sessionFile?: string;
}

/** Snapshot of provider / model state for the Settings view. */
export interface PiStatus {
	provider: string | null;
	modelId: string | null;
	thinkingLevel: string | null;
	sessionId: SessionId | null;
	sessionFile: string | null;
	hasCredential: boolean;
	/**
	 * Status of the USER.md / SOUL.md auto-loader. Present only when the
	 * main process was started with a `userSoulConfig` option; absent
	 * otherwise. The renderer can read this to surface "USER.md loaded"
	 * / "SOUL.md loaded" badges in a future release (P1 backlog).
	 */
	userSoulStatus?: {
		hasUserContext: boolean;
		hasAgentSoul: boolean;
	};
}

/**
 * Payload returned from `IPC.UserSoulRead` — the editor pre-fills its
 * textareas with `userContextContent` / `agentSoulContent` and shows
 * the resolved paths in a "文件位置" hint. The `userSoulStatus` mirrors
 * the `PiStatus.userSoulStatus` field (kept in sync via a refresh on
 * read, since the editor is the only consumer that cares).
 */
export interface UserSoulReadResult {
	userContextPath: string;
	userContextContent: string;
	agentSoulPath: string;
	agentSoulContent: string;
	userSoulStatus: {
		hasUserContext: boolean;
		hasAgentSoul: boolean;
	};
}

/** Result envelope returned from every IPC handler. */
export type ApiResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: string };

export const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
export const err = (error: string): ApiResult<never> => ({ ok: false, error });

/** Channel names. Strings are duplicated in main/ipc.ts and preload/index.ts. */
export const IPC = {
	SessionList: "session:list",
	SessionCreate: "session:create",
	SessionOpen: "session:open",
	SessionDelete: "session:delete",
	SessionRename: "session:rename",
	ChatHistory: "chat:history",
	ChatSend: "chat:send",
	ChatAbort: "chat:abort",
	ChatOnUpdate: "chat:on-update",
	Status: "status:get",
	UserSoulRead: "user-soul:read",
	UserSoulWrite: "user-soul:write",
	UserSoulReload: "user-soul:reload",
	LlmConfigList: "llm-config:list",
	LlmConfigPing: "llm-config:ping",
	LlmConfigUpsertProvider: "llm-config:upsert-provider",
	LlmConfigDeleteProvider: "llm-config:delete-provider",
	LlmConfigActivateModel: "llm-config:activate-model",
	AgentList: "agent:list",
	AgentLaunch: "agent:launch",
	AgentStatus: "agent:status",
	AgentStopAll: "agent:stop-all",
	AgentFilesRead: "agent:files:read",
	AgentFilesWrite: "agent:files:write",
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

/** Payload pushed from main to renderer when assistant text streams. */
export interface ChatUpdateEvent {
	sessionId: SessionId;
	messageId: string;
	delta?: string;
	finalContent?: string;
	toolCall?: ToolCall;
	isStreaming: boolean;
}

// ============================================================================
// req-9: LLM config panel types
// ============================================================================

/** A single model entry as exposed to the renderer (denormalized for UI). */
export interface PiModel {
	provider: string;
	id: string;
	name?: string;
	reasoning: boolean;
	input: ("text" | "image")[];
	contextWindow: number;
	maxTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	api: string;
	hasCredential: boolean;
	isUsingOAuth: boolean;
	isCustom: boolean;
	isHidden: boolean;
	/**
	 * Resolved base URL for the provider (from `models.json`). The ping
	 * path uses this directly when present; built-in providers with no
	 * override get `undefined` and the renderer falls back to a known
	 * hardcoded guess (Anthropic's API host for `anthropic-messages`,
	 * `https://<provider>.example.com/v1` for everything else).
	 */
	baseUrl?: string;
}

export type PingKind = "auth" | "not_found" | "rate_limit" | "network" | "timeout" | "missing_auth";

export type PingResultPayload =
	| { ok: true; latencyMs: number }
	| { ok: false; kind: PingKind; message: string; latencyMs: number };

/** Input for upserting a provider. `apiKey` optional (preserved if omitted). */
export interface ProviderUpsertInput {
	name: string;
	kind: "builtin" | "custom";
	apiKey?: string;
	baseUrl?: string;
	api?: string;
	headers?: Record<string, string>;
	models?: Array<{
		id: string;
		name?: string;
		reasoning?: boolean;
		input?: ("text" | "image")[];
		contextWindow?: number;
		maxTokens?: number;
		cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
	}>;
}

/** Snapshot returned by `IPC.LlmConfigList`. */
export interface LlmConfigSnapshot {
	models: PiModel[];
	activeProvider: string | null;
	activeModelId: string | null;
	modelsJsonPath: string;
	authJsonPath: string;
}

// ============================================================================
// AGENT page (req-10) — preset agent list + launch status types
// ============================================================================

/**
 * Shape of one preset agent card as returned to the renderer. The
 * main process serializes `src/shared/agent/registry.ts` entries
 * verbatim; this type exists so the renderer doesn't have to import
 * the main-side service just to read the list.
 */
export interface PresetAgentInfo {
	id: string;
	kind: "agentpoker";
	name: string;
	eyebrow: string;
	description: string;
}

/** Returned from `IPC.AgentList`. */
export interface AgentListPayload {
	agents: PresetAgentInfo[];
}

/**
 * Returned from `IPC.AgentLaunch` / `IPC.AgentStatus`. The renderer
 * uses the `state` field to pick the right UI:
 *   - "idle"     : nothing running; show "进入" button.
 *   - "starting" : dev server is booting; show spinner + "正在启动…".
 *   - "ready"    : `url` is the embeddable URL; render the iframe.
 *   - "failed"   : `reason` is a user-facing error message; render
 *                  a red error pill with a "重试" button.
 */
export type AgentLaunchStatus =
	| { state: "idle" }
	| { state: "starting" }
	| { state: "ready"; url: string }
	| { state: "failed"; reason: string };

/** Returned by `IPC.AgentFilesRead`. */
export interface AgentFilesReadResult {
	agentDir: string;
	userContextPath: string;
	agentSoulPath: string;
	userContextContent: string;
	agentSoulContent: string;
	status: { hasUserContext: boolean; hasAgentSoul: boolean };
}

/** Returned by `IPC.AgentFilesWrite`. */
export interface AgentFilesWriteResult {
	status: { hasUserContext: boolean; hasAgentSoul: boolean };
}

