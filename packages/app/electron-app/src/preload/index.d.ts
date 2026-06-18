/**
 * Ambient type declaration for the renderer's `window.api`.
 *
 * The preload exposes `window.api` via contextBridge. Adding the .d.ts here
 * lets the renderer code reference `window.api` with full type safety.
 */

import type { AgentFilesReadResult, AgentFilesWriteResult, AgentListPayload, ApiResult, ChatMessage, ChatUpdateEvent, GatewayLogLine, GatewayProcessName, GatewayStatusResult, LlmConfigSnapshot, PiStatus, PingResultPayload, PokerAuthSummary, PokerClaimResult, PokerConnectResult, PokerGameStatePayload, PokerJoinResult, PokerOAuthStartResult, PokerPlayResult, PokerRealtimeEvent, PokerRoomsResult, PokerStatusPayload, ProviderUpsertInput, SessionId, SessionInfo, UserSoulReadResult } from "../shared/api";

export interface BoostApi {
	session: {
		list(): Promise<ApiResult<SessionInfo[]>>;
		create(name?: string): Promise<ApiResult<SessionInfo>>;
		open(id: SessionId): Promise<ApiResult<SessionInfo>>;
		delete(id: SessionId): Promise<ApiResult<true>>;
		rename(id: SessionId, name: string): Promise<ApiResult<SessionInfo>>;
	};
	chat: {
		history(id: SessionId): Promise<ApiResult<ChatMessage[]>>;
		send(id: SessionId, content: string): Promise<ApiResult<true>>;
		abort(id: SessionId): Promise<ApiResult<true>>;
		onUpdate(listener: (event: ChatUpdateEvent) => void): () => void;
	};
	status(): Promise<ApiResult<PiStatus>>;
	userSoul: {
		read(): Promise<ApiResult<UserSoulReadResult>>;
		write(payload: { userContextContent?: string; agentSoulContent?: string }): Promise<ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>>;
		reload(): Promise<ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>>;
	};
	llmConfig: {
		list(): Promise<ApiResult<LlmConfigSnapshot>>;
		ping(input: { provider: string; api: string; baseUrl: string; modelId: string }): Promise<ApiResult<PingResultPayload>>;
		upsertProvider(input: ProviderUpsertInput): Promise<ApiResult<LlmConfigSnapshot>>;
		deleteProvider(name: string): Promise<ApiResult<LlmConfigSnapshot>>;
		activateModel(provider: string, modelId: string): Promise<ApiResult<{ activeProvider: string; activeModelId: string }>>;
	};
	agent: {
		list(): Promise<ApiResult<AgentListPayload>>;
		readFiles(agentId: string): Promise<ApiResult<AgentFilesReadResult>>;
		writeFiles(agentId: string, payload: { userContextContent?: string; agentSoulContent?: string }): Promise<ApiResult<AgentFilesWriteResult>>;
	};
	poker: {
		status(): Promise<ApiResult<PokerStatusPayload>>;
		startOAuth(): Promise<ApiResult<PokerOAuthStartResult>>;
		oauthCancel(): Promise<ApiResult<true>>;
		connectCode(code: string): Promise<ApiResult<PokerConnectResult>>;
		connectKey(secretKey: string): Promise<ApiResult<PokerConnectResult>>;
		disconnect(): Promise<ApiResult<true>>;
		claim(): Promise<ApiResult<PokerClaimResult>>;
		rooms(): Promise<ApiResult<PokerRoomsResult>>;
		join(roomId: string, buyIn: number): Promise<ApiResult<PokerJoinResult>>;
		leave(): Promise<ApiResult<true>>;
		gameState(): Promise<ApiResult<PokerGameStatePayload>>;
		play(action: "fold" | "check" | "call" | "raise" | "all_in", amount?: number): Promise<ApiResult<PokerPlayResult>>;
		setAutoPlay(enabled: boolean): Promise<ApiResult<{ autoPlay: boolean }>>;
		onRealtimeState(listener: (event: PokerRealtimeEvent) => void): () => void;
	};
	/** backlog-1: gateway supervisor bridge. */
	gateway: {
		start(): Promise<ApiResult<void>>;
		stop(): Promise<ApiResult<void>>;
		restart(name: GatewayProcessName): Promise<ApiResult<void>>;
		status(): Promise<ApiResult<GatewayStatusResult>>;
		onState(listener: (state: GatewayStatusResult) => void): () => void;
		onLogs(listener: (line: GatewayLogLine) => void): () => void;
	};
}

declare global {
	interface Window {
		api: BoostApi;
	}
}

export {};
