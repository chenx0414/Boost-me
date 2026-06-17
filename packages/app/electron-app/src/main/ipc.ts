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
import type { LlmConfigService } from "./llm-config-service";
import type { AgentService } from "./agent-service";
import { IPC, type AgentFilesReadResult, type AgentFilesWriteResult, type AgentLaunchStatus, type AgentListPayload, type ApiResult, type ChatMessage, type ChatUpdateEvent, type LlmConfigSnapshot, type PiStatus, type PingResultPayload, type ProviderUpsertInput, type UserSoulReadResult, err, ok, type SessionId, type SessionInfo } from "../shared/api";
import { PRESET_AGENTS } from "../shared/agent/registry";
import { readAgentFiles, writeAgentFiles } from "../shared/agent/agent-files";
import { homedir as defaultHomedir } from "node:os";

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
	/**
	 * LLM config panel service (req-9). Optional so legacy tests
	 * (which pre-date req-9 and only exercise session + chat + user-
	 * soul channels) can keep instantiating `handleIpc` without one.
	 * Production wiring in `src/main/index.ts` always provides it.
	 */
	llmConfig?: LlmConfigService;
	/**
	 * AGENT page service (req-10). Optional so legacy tests can keep
	 * instantiating `handleIpc` without one. Production wiring in
	 * `src/main/index.ts` always provides it.
	 */
	agent?: AgentService;
	/**
	 * Resolved home dir for per-AGENT file paths (default
	 * `os.homedir()`). Tests pass a tmp dir. The agent files live at
	 * `<homedir>/.boost-me/agents/<agentId>/{USER.md, SOUL.md}` and
	 * are the per-AGENT counterpart to the global Pi USER.md / SOUL.md.
	 */
	homedir?: string;
}

export function handleIpc(deps: HandleIpcDeps): void {
	const { store, client, ipc, userSoul, llmConfig, agent } = deps;
	const homedir = deps.homedir ?? defaultHomedir();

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

	// LLM config panel (req-9). All five channels short-circuit to
	// an err envelope when the service is not wired (e.g. in legacy
	// tests that pre-date req-9); the renderer never sees a raw
	// throw. Service exceptions are caught and surfaced via the
	// standard `messageOf` helper so the renderer can show the
	// underlying message.
	ipc.handle(IPC.LlmConfigList, async (): Promise<ApiResult<LlmConfigSnapshot>> => {
		if (!llmConfig) {
			return err("LlmConfigService is not configured");
		}
		try {
			const snapshot = await llmConfig.list();
			return ok(snapshot);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.LlmConfigPing, async (_e, input: { provider: string; api: string; baseUrl: string; modelId: string }): Promise<ApiResult<PingResultPayload>> => {
		if (!llmConfig) {
			return err("LlmConfigService is not configured");
		}
		try {
			const result = await llmConfig.ping(input);
			return ok(result);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.LlmConfigUpsertProvider, async (_e, input: ProviderUpsertInput): Promise<ApiResult<LlmConfigSnapshot>> => {
		if (!llmConfig) {
			return err("LlmConfigService is not configured");
		}
		try {
			const snapshot = await llmConfig.upsertProvider(input);
			return ok(snapshot);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.LlmConfigDeleteProvider, async (_e, name: string): Promise<ApiResult<LlmConfigSnapshot>> => {
		if (!llmConfig) {
			return err("LlmConfigService is not configured");
		}
		try {
			const snapshot = await llmConfig.deleteProvider(name);
			return ok(snapshot);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.LlmConfigActivateModel, async (_e, provider: string, modelId: string): Promise<ApiResult<{ activeProvider: string; activeModelId: string }>> => {
		if (!llmConfig) {
			return err("LlmConfigService is not configured");
		}
		try {
			const active = await llmConfig.activateModel(provider, modelId);
			return ok(active);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	// ---- AGENT page (req-10) ----
	// The renderer lists the registry verbatim; the main process is the
	// one place that owns the registry + launcher. Tests can short-
	// circuit the agent service by omitting it from the deps object.

	ipc.handle(IPC.AgentList, async (): Promise<ApiResult<AgentListPayload>> => {
		return ok({
			agents: PRESET_AGENTS.map((a) => ({
				id: a.id,
				kind: a.kind,
				name: a.name,
				eyebrow: a.eyebrow,
				description: a.description,
			})),
		});
	});

	ipc.handle(IPC.AgentLaunch, async (_e, agentId: string): Promise<ApiResult<{ status: AgentLaunchStatus }>> => {
		if (!agent) {
			return err("AgentService is not configured");
		}
		try {
			if (agentId === "agentpoker") {
				const result = await agent.launchPoker();
				return ok(result);
			}
			return err(`未知的 AGENT id: ${agentId}`);
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.AgentStatus, async (_e, agentId: string): Promise<ApiResult<{ status: AgentLaunchStatus }>> => {
		if (!agent) {
			return err("AgentService is not configured");
		}
		return ok({ status: agent.getStatus(agentId) });
	});

	ipc.handle(IPC.AgentStopAll, async (): Promise<ApiResult<true>> => {
		if (!agent) {
			return err("AgentService is not configured");
		}
		agent.stopAll();
		return ok(true as const);
	});

	ipc.handle(IPC.AgentFilesRead, async (_e, agentId: string): Promise<ApiResult<AgentFilesReadResult>> => {
		try {
			const r = readAgentFiles(homedir, agentId);
			return ok({
				agentDir: r.paths.agentDir,
				userContextPath: r.paths.userContextPath,
				agentSoulPath: r.paths.agentSoulPath,
				userContextContent: r.userContextContent,
				agentSoulContent: r.agentSoulContent,
				status: r.status,
			});
		} catch (e) {
			return err(messageOf(e));
		}
	});

	ipc.handle(IPC.AgentFilesWrite, async (_e, agentId: string, payload: { userContextContent?: string; agentSoulContent?: string }): Promise<ApiResult<AgentFilesWriteResult>> => {
		try {
			const r = writeAgentFiles(homedir, agentId, payload);
			return ok({ status: r.status });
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
