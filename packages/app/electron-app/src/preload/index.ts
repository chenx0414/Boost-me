/**
 * Preload script.
 *
 * Runs in an isolated context with access to ipcRenderer. The renderer
 * receives only the curated `window.api` object; nothing else is exposed.
 *
 * No Node modules are available in the renderer. Use `window.api.*` to
 * talk to the main process.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IPC, type AgentFilesReadResult, type AgentFilesWriteResult, type AgentLaunchStatus, type AgentListPayload, type ApiResult, type ChatMessage, type ChatUpdateEvent, type LlmConfigSnapshot, type PiStatus, type PingResultPayload, type ProviderUpsertInput, type SessionId, type SessionInfo, type UserSoulReadResult } from "../shared/api";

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

const api: BoostApi = {
	session: {
		list: () => ipcRenderer.invoke(IPC.SessionList),
		create: (name) => ipcRenderer.invoke(IPC.SessionCreate, name),
		open: (id) => ipcRenderer.invoke(IPC.SessionOpen, id),
		delete: (id) => ipcRenderer.invoke(IPC.SessionDelete, id),
		rename: (id, name) => ipcRenderer.invoke(IPC.SessionRename, id, name),
	},
	chat: {
		history: (id) => ipcRenderer.invoke(IPC.ChatHistory, id),
		send: (id, content) => ipcRenderer.invoke(IPC.ChatSend, id, content),
		abort: (id) => ipcRenderer.invoke(IPC.ChatAbort, id),
		onUpdate: (listener) => {
			const handler = (_e: IpcRendererEvent, event: ChatUpdateEvent) => listener(event);
			ipcRenderer.on(IPC.ChatOnUpdate, handler);
			return () => ipcRenderer.removeListener(IPC.ChatOnUpdate, handler);
		},
	},
	status: () => ipcRenderer.invoke(IPC.Status),
	userSoul: {
		read: () => ipcRenderer.invoke(IPC.UserSoulRead),
		write: (payload) => ipcRenderer.invoke(IPC.UserSoulWrite, payload),
		reload: () => ipcRenderer.invoke(IPC.UserSoulReload),
	},
	llmConfig: {
		list: () => ipcRenderer.invoke(IPC.LlmConfigList),
		ping: (input) => ipcRenderer.invoke(IPC.LlmConfigPing, input),
		upsertProvider: (input) => ipcRenderer.invoke(IPC.LlmConfigUpsertProvider, input),
		deleteProvider: (name) => ipcRenderer.invoke(IPC.LlmConfigDeleteProvider, name),
		activateModel: (provider, modelId) => ipcRenderer.invoke(IPC.LlmConfigActivateModel, provider, modelId),
	},
	agent: {
		list: () => ipcRenderer.invoke(IPC.AgentList),
		launch: (agentId) => ipcRenderer.invoke(IPC.AgentLaunch, agentId),
		status: (agentId) => ipcRenderer.invoke(IPC.AgentStatus, agentId),
		stopAll: () => ipcRenderer.invoke(IPC.AgentStopAll),
		readFiles: (agentId) => ipcRenderer.invoke(IPC.AgentFilesRead, agentId),
		writeFiles: (agentId, payload) => ipcRenderer.invoke(IPC.AgentFilesWrite, agentId, payload),
	},
};

contextBridge.exposeInMainWorld("api", api);
