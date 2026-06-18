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
	AgentFilesRead: "agent:files:read",
	AgentFilesWrite: "agent:files:write",
	// req-11: poker client (Boost-me as a poker agent)
	PokerStatus: "poker:status",
	PokerConnectCode: "poker:connect-code",
	PokerConnectKey: "poker:connect-key",
	PokerDisconnect: "poker:disconnect",
	PokerClaim: "poker:claim",
	PokerRooms: "poker:rooms",
	PokerJoin: "poker:join",
	PokerLeave: "poker:leave",
	PokerGameState: "poker:game-state",
	PokerPlay: "poker:play",
	PokerSetAutoPlay: "poker:set-auto-play",
	PokerStartOAuth: "poker:start-oauth",
	PokerOAuthCancel: "poker:oauth-cancel",
	PokerRealtimeState: "poker:realtime-state",
	// backlog-1: gateway supervisor bridge (Electron main spawns
	// `@earendil-works/pi-gateway-runner` at boot, exposes status/logs).
	GatewayStart: "gateway:start",
	GatewayStop: "gateway:stop",
	GatewayRestart: "gateway:restart",
	GatewayStatus: "gateway:status",
	GatewayState: "gateway:state",
	GatewayLogs: "gateway:logs",
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

// ============================================================================
// backlog-1: gateway supervisor bridge types
// ============================================================================

/** One of the three supervisor-managed child processes. */
export type GatewayProcessName = "rpc" | "feishu" | "cron";

/** Per-process state snapshot returned by the supervisor's `getState()`. */
export interface GatewayProcessStatus {
	status: string;
	pid?: number;
	startedAt?: number;
}

/** Full gateway state payload (matches the supervisor's `GatewayState` shape). */
export interface GatewayStatusResult {
	rpc: GatewayProcessStatus;
	feishu: GatewayProcessStatus;
	cron: GatewayProcessStatus;
}

/** Renderer → main `gateway:restart` payload. */
export interface GatewayRestartInput {
	name: GatewayProcessName;
}

/** Main → renderer `gateway:logs` push payload. */
export interface GatewayLogLine {
	ts: number;
	level: "info" | "warn" | "error";
	source: GatewayProcessName | "supervisor";
	message: string;
}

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

// (req-10's `AgentLaunchStatus` and `AgentLaunch/Status/StopAll`
//  IPC channels are removed in req-11 — see
//  `docs/superpowers/specs/2026-06-17-req-11-poker-agent-design.md`.)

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

// ============================================================================
// req-11: poker client types (Boost-me acts as a poker agent)
// ============================================================================

import type { ClientGameStateWithYou, PlayerAction, RoomInfo, StakeCategory } from "./poker/types";

/** Sanitized AuthInfo — sk_ / pk_ stripped before crossing the IPC boundary. */
export interface PokerAuthSummary {
	agentId: string;
	agentName: string;
	chips: number;
	claimsToday: number;
	currentRoom: string | null;
}

/** Returned by `IPC.PokerStatus`. */
export interface PokerStatusPayload {
	connection: "disconnected" | "connecting" | "connected";
	serverUrl: string;
	agent: PokerAuthSummary | null;
	roomId: string | null;
	roomName: string | null;
	autoPlay: boolean;
	/**
	 * null = LLM is healthy. Non-null = LLM is unavailable, value is the
	 * zh-CN reason (e.g. "LLM 超时 4s"). Renderer surfaces this as a
	 * helper text next to the auto-play toggle.
	 */
	fallbackReason: string | null;
}

/** Returned by `IPC.PokerConnectCode` / `IPC.PokerConnectKey`. */
export interface PokerConnectResult {
	agent: PokerAuthSummary;
}

/** Returned by `IPC.PokerClaim`. */
export interface PokerClaimResult {
	chips: number;
	claimsToday: number;
	lastClaimDate: string;
	message: string;
}

/** Returned by `IPC.PokerRooms`. */
export interface PokerRoomsResult {
	categories: StakeCategory[];
	rooms: RoomInfo[];
}

/** Returned by `IPC.PokerJoin`. */
export interface PokerJoinResult {
	gameStarted: boolean;
	message: string;
}

/** Returned by `IPC.PokerGameState`. */
export type PokerGameStatePayload = ClientGameStateWithYou;

/** Returned by `IPC.PokerPlay`. */
export interface PokerPlayResult {
	success: boolean;
	message: string;
}

export type OAuthErrorReason =
	| "state_mismatch"
	| "code_missing"
	| "exchange_failed"
	| "timeout"
	| "listen_failed";

/** Returned by `IPC.PokerStartOAuth`. */
export interface PokerOAuthStartResult {
	url: string;
	state: string;
}

/** Pushed from main → renderer via `IPC.PokerRealtimeState`. */
export type PokerRealtimeEvent =
	| { kind: "state"; state: ClientGameStateWithYou }
	| { kind: "decision"; decision: { action: PlayerAction; amount?: number; reason: string } }
	| { kind: "error"; message: string }
	| { kind: "status"; status: PokerStatusPayload }
	| { kind: "oauth_state"; phase: "waiting" | "cancelled" }
	| { kind: "oauth_error"; reason: OAuthErrorReason; message: string };

