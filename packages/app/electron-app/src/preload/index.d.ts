/**
 * Ambient type declaration for the renderer's `window.api`.
 *
 * The preload exposes `window.api` via contextBridge. Adding the .d.ts here
 * lets the renderer code reference `window.api` with full type safety.
 */

import type { AgentFilesReadResult, AgentFilesWriteResult, AgentLaunchStatus, AgentListPayload, ApiResult, ChatMessage, ChatUpdateEvent, LlmConfigSnapshot, PiStatus, PingResultPayload, ProviderUpsertInput, SessionId, SessionInfo, UserSoulReadResult } from "../shared/api";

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
		launch(agentId: string): Promise<ApiResult<{ status: AgentLaunchStatus }>>;
		status(agentId: string): Promise<ApiResult<{ status: AgentLaunchStatus }>>;
		stopAll(): Promise<ApiResult<true>>;
		readFiles(agentId: string): Promise<ApiResult<AgentFilesReadResult>>;
		writeFiles(agentId: string, payload: { userContextContent?: string; agentSoulContent?: string }): Promise<ApiResult<AgentFilesWriteResult>>;
	};
}

declare global {
	interface Window {
		api: BoostApi;
	}
}

export {};
