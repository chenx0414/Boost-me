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
import type { PokerService } from "./poker-service";
import type { GatewaySupervisorBridge } from "./gateway-supervisor-bridge";
import { IPC, type AgentFilesReadResult, type AgentFilesWriteResult, type AgentListPayload, type ApiResult, type ChatMessage, type ChatUpdateEvent, type GatewayProcessName, type GatewayRestartInput, type GatewayStatusResult, type LlmConfigSnapshot, type PiStatus, type PingResultPayload, type PokerClaimResult, type PokerConnectResult, type PokerGameStatePayload, type PokerJoinResult, type PokerOAuthStartResult, type PokerPlayResult, type PokerRoomsResult, type PokerStatusPayload, type ProviderUpsertInput, type UserSoulReadResult, err, ok, type SessionId, type SessionInfo } from "../shared/api";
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
	 * Poker client service (req-11). Optional so legacy tests pre-req-11
	 * keep working; production wiring always provides it.
	 */
	poker?: PokerService;
	/**
	 * Gateway supervisor bridge (backlog-1). Spawns the
	 * `pi-gateway-runner` triple (rpc / feishu / cron) at boot and
	 * exposes its state + logs to the renderer. Optional so legacy
	 * tests pre-backlog-1 keep working; production wiring always
	 * provides it.
	 */
	gateway?: GatewaySupervisorBridge;
	/**
	 * Resolved home dir for per-AGENT file paths (default
	 * `os.homedir()`). Tests pass a tmp dir. The agent files live at
	 * `<homedir>/.boost-me/agents/<agentId>/{USER.md, SOUL.md}` and
	 * are the per-AGENT counterpart to the global Pi USER.md / SOUL.md.
	 */
	homedir?: string;
}

export function handleIpc(deps: HandleIpcDeps): void {
	const { store, client, ipc, userSoul, llmConfig, poker, gateway } = deps;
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

	// req-10's AgentLaunch / AgentStatus / AgentStopAll handlers
	// (spawning the agentpoker Vite dev server) are gone — see
	// docs/superpowers/specs/2026-06-17-req-11-poker-agent-design.md
	// for the new architecture. The `agent:files:read` /
	// `agent:files:write` channels below still feed the per-agent
	// USER.md / SOUL.md editor.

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

	// ---- req-11: poker client ----
	// The renderer drives the poker lifecycle (connect → claim → join
	// → play). The sk_ never leaves the main process — handlers
	// return `PokerAuthSummary` (no secretKey / publishableKey).

	ipc.handle(IPC.PokerStatus, async (): Promise<ApiResult<PokerStatusPayload>> => {
		if (!poker) return err("PokerService is not configured");
		const s = poker.getStatus();
		return ok({
			connection: s.connection,
			serverUrl: s.serverUrl,
			agent: s.agent,
			roomId: s.roomId,
			roomName: s.roomName,
			autoPlay: poker.getAutoPlay(),
			fallbackReason: s.fallbackReason,
		});
	});

	ipc.handle(IPC.PokerStartOAuth, async (): Promise<ApiResult<PokerOAuthStartResult>> => {
		if (!poker) return err("PokerService is not configured");
		return poker.startOAuthLoopback();
	});

	ipc.handle(IPC.PokerOAuthCancel, async (): Promise<ApiResult<true>> => {
		if (!poker) return err("PokerService is not configured");
		poker.cancelOAuthLoopback();
		return ok(true as const);
	});

	ipc.handle(IPC.PokerConnectCode, async (_e, code: string): Promise<ApiResult<PokerConnectResult>> => {
		if (!poker) return err("PokerService is not configured");
		const r = await poker.connectViaCode(code);
		return r.ok ? ok({ agent: r.data }) : r;
	});

	ipc.handle(IPC.PokerConnectKey, async (_e, secretKey: string): Promise<ApiResult<PokerConnectResult>> => {
		if (!poker) return err("PokerService is not configured");
		if (typeof secretKey !== "string" || !secretKey.startsWith("sk_")) {
			return err("secretKey 必须以 sk_ 开头");
		}
		const r = await poker.connectViaSecretKey(secretKey);
		return r.ok ? ok({ agent: r.data }) : r;
	});

	ipc.handle(IPC.PokerDisconnect, async (): Promise<ApiResult<true>> => {
		if (!poker) return err("PokerService is not configured");
		poker.disconnect();
		return ok(true as const);
	});

	ipc.handle(IPC.PokerClaim, async (): Promise<ApiResult<PokerClaimResult>> => {
		if (!poker) return err("PokerService is not configured");
		return poker.claim();
	});

	ipc.handle(IPC.PokerRooms, async (): Promise<ApiResult<PokerRoomsResult>> => {
		if (!poker) return err("PokerService is not configured");
		return poker.listRooms();
	});

	ipc.handle(IPC.PokerJoin, async (_e, roomId: string, buyIn: number): Promise<ApiResult<PokerJoinResult>> => {
		if (!poker) return err("PokerService is not configured");
		if (typeof roomId !== "string" || roomId.length === 0) return err("roomId 必填");
		if (typeof buyIn !== "number" || !Number.isFinite(buyIn) || buyIn <= 0) return err("buyIn 必须是正数");
		return poker.join(roomId, buyIn);
	});

	ipc.handle(IPC.PokerLeave, async (): Promise<ApiResult<true>> => {
		if (!poker) return err("PokerService is not configured");
		return poker.leave();
	});

	ipc.handle(IPC.PokerGameState, async (): Promise<ApiResult<PokerGameStatePayload>> => {
		if (!poker) return err("PokerService is not configured");
		return poker.gameState();
	});

	ipc.handle(IPC.PokerPlay, async (_e, action: string, amount?: number): Promise<ApiResult<PokerPlayResult>> => {
		if (!poker) return err("PokerService is not configured");
		if (action !== "fold" && action !== "check" && action !== "call" && action !== "raise" && action !== "all_in") {
			return err(`未知 action: ${action}`);
		}
		return poker.play(action, typeof amount === "number" ? amount : undefined);
	});

	ipc.handle(IPC.PokerSetAutoPlay, async (_e, enabled: boolean): Promise<ApiResult<{ autoPlay: boolean }>> => {
		if (!poker) return err("PokerService is not configured");
		poker.setAutoPlay(enabled);
		return ok({ autoPlay: poker.getAutoPlay() });
	});

	// backlog-1: gateway supervisor bridge. The Electron main spawns
	// `pi-gateway-runner` (rpc + feishu + cron) at boot; the renderer
	// drives the supervisor via these 4 channels. The bridge pushes
	// `gateway:state` + `gateway:logs` proactively (no renderer
	// request). Missing-service short-circuit mirrors the poker pattern.
	const gatewayNotConfigured = (): ApiResult<never> => err("GatewaySupervisorBridge is not configured");
	ipc.handle(IPC.GatewayStart, async (): Promise<ApiResult<void>> => {
		if (!gateway) return gatewayNotConfigured();
		try {
			await gateway.start();
			return ok(undefined);
		} catch (e) {
			return err(messageOf(e));
		}
	});
	ipc.handle(IPC.GatewayStop, async (): Promise<ApiResult<void>> => {
		if (!gateway) return gatewayNotConfigured();
		try {
			await gateway.stop();
			return ok(undefined);
		} catch (e) {
			return err(messageOf(e));
		}
	});
	ipc.handle(IPC.GatewayRestart, async (_e, input: GatewayRestartInput): Promise<ApiResult<void>> => {
		if (!gateway) return gatewayNotConfigured();
		const name: GatewayProcessName | undefined = input?.name;
		if (name !== "rpc" && name !== "feishu" && name !== "cron") {
			return err(`Invalid gateway name: ${String(name)}`);
		}
		try {
			await gateway.restart(name);
			return ok(undefined);
		} catch (e) {
			return err(messageOf(e));
		}
	});
	ipc.handle(IPC.GatewayStatus, async (): Promise<ApiResult<GatewayStatusResult>> => {
		if (!gateway) return gatewayNotConfigured();
		return ok(gateway.getStatus());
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
