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
import { IPC, type AgentFilesReadResult, type AgentFilesWriteResult, type AgentListPayload, type ApiResult, type ChatMessage, type ChatUpdateEvent, type GatewayLogLine, type GatewayProcessName, type GatewayStatusResult, type LlmConfigSnapshot, type PiStatus, type PingResultPayload, type PokerClaimResult, type PokerConnectResult, type PokerGameStatePayload, type PokerJoinResult, type PokerOAuthStartResult, type PokerPlayResult, type PokerRoomsResult, type PokerStatusPayload, type ProviderUpsertInput, type SessionId, type SessionInfo, type UserSoulReadResult, type PokerRealtimeEvent } from "../shared/api";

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
		/** Subscribe to realtime events pushed from main (state / decision / error / status). */
		onRealtimeState(listener: (event: PokerRealtimeEvent) => void): () => void;
	};
	/** backlog-1: gateway supervisor bridge — drives the
	 *  `pi-gateway-runner` triple (rpc / feishu / cron). */
	gateway: {
		start(): Promise<ApiResult<void>>;
		stop(): Promise<ApiResult<void>>;
		restart(name: GatewayProcessName): Promise<ApiResult<void>>;
		status(): Promise<ApiResult<GatewayStatusResult>>;
		/** Subscribe to supervisor state snapshots (push). */
		onState(listener: (state: GatewayStatusResult) => void): () => void;
		/** Subscribe to supervisor log lines (push). */
		onLogs(listener: (line: GatewayLogLine) => void): () => void;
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
		readFiles: (agentId) => ipcRenderer.invoke(IPC.AgentFilesRead, agentId),
		writeFiles: (agentId, payload) => ipcRenderer.invoke(IPC.AgentFilesWrite, agentId, payload),
	},
	poker: {
		status: () => ipcRenderer.invoke(IPC.PokerStatus),
		startOAuth: () => ipcRenderer.invoke(IPC.PokerStartOAuth),
		oauthCancel: () => ipcRenderer.invoke(IPC.PokerOAuthCancel),
		connectCode: (code) => ipcRenderer.invoke(IPC.PokerConnectCode, code),
		connectKey: (secretKey) => ipcRenderer.invoke(IPC.PokerConnectKey, secretKey),
		disconnect: () => ipcRenderer.invoke(IPC.PokerDisconnect),
		claim: () => ipcRenderer.invoke(IPC.PokerClaim),
		rooms: () => ipcRenderer.invoke(IPC.PokerRooms),
		join: (roomId, buyIn) => ipcRenderer.invoke(IPC.PokerJoin, roomId, buyIn),
		leave: () => ipcRenderer.invoke(IPC.PokerLeave),
		gameState: () => ipcRenderer.invoke(IPC.PokerGameState),
		play: (action, amount) => ipcRenderer.invoke(IPC.PokerPlay, action, amount),
		setAutoPlay: (enabled) => ipcRenderer.invoke(IPC.PokerSetAutoPlay, enabled),
		onRealtimeState: (listener) => {
			const handler = (_e: IpcRendererEvent, event: PokerRealtimeEvent) => listener(event);
			ipcRenderer.on(IPC.PokerRealtimeState, handler);
			return () => ipcRenderer.removeListener(IPC.PokerRealtimeState, handler);
		},
	},
	gateway: {
		start: () => ipcRenderer.invoke(IPC.GatewayStart),
		stop: () => ipcRenderer.invoke(IPC.GatewayStop),
		restart: (name) => ipcRenderer.invoke(IPC.GatewayRestart, { name }),
		status: () => ipcRenderer.invoke(IPC.GatewayStatus),
		onState: (listener) => {
			const handler = (_e: IpcRendererEvent, payload: GatewayStatusResult) => listener(payload);
			ipcRenderer.on(IPC.GatewayState, handler);
			return () => ipcRenderer.removeListener(IPC.GatewayState, handler);
		},
		onLogs: (listener) => {
			const handler = (_e: IpcRendererEvent, payload: GatewayLogLine) => listener(payload);
			ipcRenderer.on(IPC.GatewayLogs, handler);
			return () => ipcRenderer.removeListener(IPC.GatewayLogs, handler);
		},
	},
};

contextBridge.exposeInMainWorld("api", api);
