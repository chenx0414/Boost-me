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
import { IPC, type ApiResult, type ChatMessage, type ChatUpdateEvent, type PiStatus, type SessionId, type SessionInfo } from "../shared/api";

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
};

contextBridge.exposeInMainWorld("api", api);
