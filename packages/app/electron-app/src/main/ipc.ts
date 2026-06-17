/**
 * IPC handler registration.
 *
 * The renderer never imports anything from the Pi SDK directly; it goes
 * through contextBridge. This file is the only place that wires the
 * SessionStore + PiClient + UserSoulService to ipcMain channels.
 *
 * Tests can call `handleIpc(store, fakeIpcMain)` to assert the right
 * channels are registered with the right handlers, without booting Electron.
 */

import type { PiClient } from "./pi-client";
import type { SessionStore } from "./session-store";
import type { UserSoulService } from "./user-soul-service";
import { IPC, type ApiResult, type ChatMessage, type ChatUpdateEvent, type PiStatus, type UserSoulReadResult, err, ok, type SessionId, type SessionInfo } from "../shared/api";

/** Minimal subset of `ipcMain` we depend on; lets us inject a mock in tests. */
export interface IpcMainLike {
	handle(
		channel: string,
		listener: (event: unknown, ...args: any[]) => Promise<unknown> | unknown,
	): void;
}

export interface WindowBroadcaster {
	webContents: { send: (channel: string, payload: unknown) => void };
}

export interface HandleIpcDeps {
	store: SessionStore;
	client: PiClient;
	ipc: IpcMainLike;
	/**
	 * USER.md / SOUL.md editor service. Optional so legacy tests
	 * (which only exercise the session + chat channels) can keep
	 * instantiating `handleIpc` without one. Production wiring in
	 * `src/main/index.ts` always provides it.
	 */
	userSoul?: UserSoulService;
}

export function handleIpc(deps: HandleIpcDeps): void {
	const { store, client, ipc, userSoul } = deps;

	ipc.handle(IPC.SessionList, async (): Promise<ApiResult<SessionInfo[]>> => {
		try {
			const list = await store.list();
			return ok(list);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.SessionCreate, async (_e, name?: string): Promise<ApiResult<SessionInfo>> => {
		try {
			const info = await store.create(name);
			return ok(info);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.SessionOpen, async (_e, id: SessionId): Promise<ApiResult<SessionInfo>> => {
		try {
			const info = await store.setActive(id);
			return ok(info);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.SessionDelete, async (_e, id: SessionId): Promise<ApiResult<true>> => {
		try {
			await store.delete(id);
			return ok(true);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.SessionRename, async (_e, id: SessionId, name: string): Promise<ApiResult<SessionInfo>> => {
		try {
			const info = await store.rename(id, name);
			return ok(info);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.ChatHistory, async (_e, id: SessionId): Promise<ApiResult<ChatMessage[]>> => {
		try {
			const history = await store.history(id);
			return ok(history);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.ChatSend, async (_e, id: SessionId, content: string): Promise<ApiResult<true>> => {
		try {
			await store.send(id, content);
			return ok(true);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.ChatAbort, async (_e, id: SessionId): Promise<ApiResult<true>> => {
		try {
			await store.abort(id);
			return ok(true);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.Status, async (): Promise<ApiResult<PiStatus>> => {
		try {
			// Pull the real status from the client so the Settings view
			// reflects the actual provider / model / session state.
			const status: PiStatus = {
				...client.getStatus(),
				sessionId: store.getActive(),
			};
			return ok(status);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	// USER.md / SOUL.md editor (req-8). All three channels short-
	// circuit to an err envelope when the service is not wired (e.g.
	// in legacy tests that pre-date req-8); the renderer never sees
	// a raw throw.
	ipc.handle(IPC.UserSoulRead, async (): Promise<ApiResult<UserSoulReadResult>> => {
		if (!userSoul) {
			return err("UserSoulService is not configured");
		}
		try {
			const result = await userSoul.read();
			return ok(result);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.UserSoulWrite, async (_e, payload: { userContextContent?: string; agentSoulContent?: string }): Promise<ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>> => {
		if (!userSoul) {
			return err("UserSoulService is not configured");
		}
		try {
			const status = await userSoul.write(payload ?? {});
			return ok(status);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.UserSoulReload, async (): Promise<ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>> => {
		if (!userSoul) {
			return err("UserSoulService is not configured");
		}
		try {
			const status = await userSoul.reload();
			return ok(status);
		} catch (e) {
			return err(messageOf(e));
		}
	});
}

/** Broadcast a chat update to the focused BrowserWindow (if any). */
export function broadcastChatUpdate(window: WindowBroadcaster | null, event: ChatUpdateEvent): void {
	if (!window) return;
	window.webContents.send(IPC.ChatOnUpdate, event);
}

function messageOf(e: unknown): string {
	if (e instanceof Error) return e.message;
	if (typeof e === "string") return e;
	return "Unknown error";
}
