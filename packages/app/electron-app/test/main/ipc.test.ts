import { describe, expect, it, vi } from "vitest";
import { broadcastChatUpdate, handleIpc, type IpcMainLike, type WindowBroadcaster } from "../../src/main/ipc";
import type { GatewaySupervisorBridge } from "../../src/main/gateway-supervisor-bridge";
import { IPC } from "../../src/shared/api";
import type { PiClient } from "../../src/main/pi-client";
import type { SessionStore } from "../../src/main/session-store";
import type { UserSoulService } from "../../src/main/user-soul-service";

function makeFakeIpc(): IpcMainLike & { handlers: Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown> } {
	const handlers = new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown>();
	return {
		handlers,
		handle(channel, listener) {
			handlers.set(channel, listener);
		},
	};
}

function makeFakeClient(overrides: Partial<PiClient> = {}): PiClient {
	return {
		listSessions: vi.fn(async () => []),
		createSession: vi.fn(async () => ({ id: "x", name: "x", cwd: "/t", createdAt: 0, modifiedAt: 0, messageCount: 0, firstMessage: "" } as never)),
		openSession: vi.fn(async () => ({ id: "x", name: "x", cwd: "/t", createdAt: 0, modifiedAt: 0, messageCount: 0, firstMessage: "" } as never)),
		deleteSession: vi.fn(async () => undefined),
		renameSession: vi.fn(async () => undefined),
		getStatus: vi.fn(() => ({ provider: null, modelId: null, thinkingLevel: null, sessionId: null, sessionFile: null, hasCredential: false })),
		getHistory: vi.fn(async () => []),
		prompt: vi.fn(async () => undefined),
		abort: vi.fn(async () => undefined),
		onUpdate: vi.fn(() => () => undefined),
		dispose: vi.fn(async () => undefined),
		...overrides,
	} as unknown as PiClient;
}

function makeFakeStore(overrides: Partial<SessionStore> = {}): SessionStore {
	return {
		list: vi.fn(async () => []),
		create: vi.fn(async (_name?: string) => ({
			id: "new",
			name: "x",
			cwd: "/t",
			createdAt: 0,
			modifiedAt: 0,
			messageCount: 0,
			firstMessage: "",
		})),
		setActive: vi.fn(async (id: string) => ({
			id,
			name: "x",
			cwd: "/t",
			createdAt: 0,
			modifiedAt: 0,
			messageCount: 0,
			firstMessage: "",
		})),
		delete: vi.fn(async () => undefined),
		rename: vi.fn(async (id: string, name: string) => ({
			id,
			name,
			cwd: "/t",
			createdAt: 0,
			modifiedAt: 0,
			messageCount: 0,
			firstMessage: "",
		})),
		history: vi.fn(async () => []),
		send: vi.fn(async () => undefined),
		abort: vi.fn(async () => undefined),
		getActive: vi.fn(() => null),
		initialize: vi.fn(async () => ({
			id: "x",
			name: "x",
			cwd: "/t",
			createdAt: 0,
			modifiedAt: 0,
			messageCount: 0,
			firstMessage: "",
		})),
		...overrides,
	} as unknown as SessionStore;
}

describe("IPC handlers", () => {
	it("registers every invoke channel declared in shared/api (except broadcast channels)", () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		// `chat:on-update` is a broadcast (main -> renderer) channel and is
		// intentionally not registered as an invoke handler.
		const broadcastChannels = new Set<string>([IPC.ChatOnUpdate, IPC.PokerRealtimeState, IPC.GatewayState, IPC.GatewayLogs]);
		const missing: string[] = [];
		for (const channel of Object.values(IPC)) {
			if (broadcastChannels.has(channel)) continue;
			if (!ipc.handlers.has(channel)) missing.push(channel);
		}
		expect(missing).toEqual([]);
	});

	it("session:list delegates to store.list and returns ok envelope", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore({
			list: vi.fn(async () => [{ id: "a", name: "A" } as never]),
		});
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.SessionList);
		const result = await handler?.({}, undefined);
		expect(result).toEqual({ ok: true, data: [{ id: "a", name: "A" }] });
		expect(store.list).toHaveBeenCalled();
	});

	it("session:create forwards name and returns ok", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.SessionCreate);
		const result = await handler?.({}, "My chat");
		expect(result).toMatchObject({ ok: true, data: { name: "x" } });
		expect(store.create).toHaveBeenCalledWith("My chat");
	});

	it("session:delete returns err envelope on throw", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore({
			delete: vi.fn(async () => {
				throw new Error("kaboom");
			}),
		});
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.SessionDelete);
		const result = await handler?.({}, "abc");
		expect(result).toEqual({ ok: false, error: "kaboom" });
	});

	it("chat:send routes id and content to store.send", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.ChatSend);
		const result = await handler?.({}, "s1", "hello");
		expect(result).toEqual({ ok: true, data: true });
		expect(store.send).toHaveBeenCalledWith("s1", "hello");
	});

	it("status:get returns the active session id and the client's status fields", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore({ getActive: vi.fn(() => "s1") });
		const client = makeFakeClient({
			getStatus: vi.fn(() => ({ provider: "anthropic", modelId: "claude-opus-4-8", thinkingLevel: "medium", sessionId: null, sessionFile: "/tmp/x", hasCredential: true })),
		});
		handleIpc({ store, client, ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.Status);
		const result = await handler?.({}, undefined);
		expect(result).toMatchObject({
			ok: true,
			data: { sessionId: "s1", provider: "anthropic", modelId: "claude-opus-4-8", sessionFile: "/tmp/x", hasCredential: true },
		});
		expect(client.getStatus).toHaveBeenCalled();
	});

	it("session:open forwards id and returns the active session info", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.SessionOpen);
		const result = await handler?.({}, "s42");
		expect(result).toMatchObject({ ok: true, data: { id: "s42" } });
		expect(store.setActive).toHaveBeenCalledWith("s42");
	});

	it("session:rename forwards id and name", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.SessionRename);
		const result = await handler?.({}, "s1", "Renamed");
		expect(result).toMatchObject({ ok: true, data: { id: "s1", name: "Renamed" } });
		expect(store.rename).toHaveBeenCalledWith("s1", "Renamed");
	});

	it("chat:history returns ok envelope with messages", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore({ history: vi.fn(async () => [{ id: "u1", role: "user", content: "x", createdAt: 1 }]) });
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.ChatHistory);
		const result = await handler?.({}, "s1");
		expect(result).toMatchObject({ ok: true, data: [{ id: "u1" }] });
	});

	it("chat:abort forwards id to store.abort", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.ChatAbort);
		const result = await handler?.({}, "s1");
		expect(result).toEqual({ ok: true, data: true });
		expect(store.abort).toHaveBeenCalledWith("s1");
	});

	it("non-Error throws are surfaced as 'Unknown error'", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore({ list: vi.fn(async () => { throw 42 as unknown; }) });
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.SessionList);
		const result = await handler?.({}, undefined);
		expect(result).toEqual({ ok: false, error: "Unknown error" });
	});

	it("string throws are surfaced as themselves", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore({ list: vi.fn(async () => { throw "string-error"; }) });
		handleIpc({ store, client: makeFakeClient(), ipc, getWindow: () => null });
		const handler = ipc.handlers.get(IPC.SessionList);
		const result = await handler?.({}, undefined);
		expect(result).toEqual({ ok: false, error: "string-error" });
	});
});

describe("broadcastChatUpdate", () => {
	it("sends the event to the window webContents", () => {
		const sent: Array<{ channel: string; payload: unknown }> = [];
		const win: WindowBroadcaster = { webContents: { send: (c, p) => sent.push({ channel: c, payload: p }) } };
		broadcastChatUpdate(win, { sessionId: "s1", messageId: "m1", delta: "x", isStreaming: true });
		expect(sent).toEqual([{ channel: IPC.ChatOnUpdate, payload: { sessionId: "s1", messageId: "m1", delta: "x", isStreaming: true } }]);
	});

	it("no-op when window is null", () => {
		// Should not throw.
		broadcastChatUpdate(null, { sessionId: "s1", messageId: "m1", isStreaming: false });
		expect(true).toBe(true);
	});
});

/**
 * USER.md / SOUL.md editor channels (req-8). The service is injected
 * into `handleIpc`; the IPC layer wraps every call in an `ApiResult`
 * envelope so the renderer never sees raw throws.
 */
function makeFakeUserSoul(overrides: Partial<UserSoulService> = {}): UserSoulService {
	return {
		read: vi.fn(async () => ({
			userContextPath: "/p/USER.md",
			userContextContent: "u",
			agentSoulPath: "/p/SOUL.md",
			agentSoulContent: "s",
			userSoulStatus: { hasUserContext: true, hasAgentSoul: true },
		})),
		write: vi.fn(async () => ({ hasUserContext: true, hasAgentSoul: true })),
		reload: vi.fn(async () => ({ hasUserContext: true, hasAgentSoul: true })),
		getUserContextPath: vi.fn(() => "/p/USER.md"),
		getAgentSoulPath: vi.fn(() => "/p/SOUL.md"),
		getStatus: vi.fn(() => ({ hasUserContext: true, hasAgentSoul: true })),
		...overrides,
	} as unknown as UserSoulService;
}

describe("USER.md / SOUL.md IPC (req-8)", () => {
	it("registers all three user-soul invoke channels when a service is provided", () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		handleIpc({ store, client: makeFakeClient(), ipc, userSoul: makeFakeUserSoul() });
		expect(ipc.handlers.has(IPC.UserSoulRead)).toBe(true);
		expect(ipc.handlers.has(IPC.UserSoulWrite)).toBe(true);
		expect(ipc.handlers.has(IPC.UserSoulReload)).toBe(true);
	});

	it("user-soul:read returns the service payload as an ok envelope", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		const userSoul = makeFakeUserSoul();
		handleIpc({ store, client: makeFakeClient(), ipc, userSoul });
		const handler = ipc.handlers.get(IPC.UserSoulRead);
		const result = await handler?.({}, undefined);
		expect(result).toMatchObject({
			ok: true,
			data: { userContextContent: "u", agentSoulContent: "s", userSoulStatus: { hasUserContext: true, hasAgentSoul: true } },
		});
	});

	it("user-soul:write forwards the payload to the service", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		const userSoul = makeFakeUserSoul();
		handleIpc({ store, client: makeFakeClient(), ipc, userSoul });
		const handler = ipc.handlers.get(IPC.UserSoulWrite);
		const result = await handler?.({}, { userContextContent: "new" });
		expect(result).toMatchObject({ ok: true, data: { hasUserContext: true, hasAgentSoul: true } });
		expect((userSoul.write as unknown as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith({ userContextContent: "new" });
	});

	it("user-soul:reload triggers the service reload hook and returns the refreshed status", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		const userSoul = makeFakeUserSoul();
		handleIpc({ store, client: makeFakeClient(), ipc, userSoul });
		const handler = ipc.handlers.get(IPC.UserSoulReload);
		const result = await handler?.({}, undefined);
		expect(result).toMatchObject({ ok: true, data: { hasUserContext: true, hasAgentSoul: true } });
		expect(userSoul.reload).toHaveBeenCalled();
	});

	it("user-soul channels return err envelope when the service is not wired", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		// No userSoul — should still register the channels but every call
		// resolves to an err envelope (so the renderer can show a clear
		// "service unavailable" message).
		handleIpc({ store, client: makeFakeClient(), ipc });
		const readHandler = ipc.handlers.get(IPC.UserSoulRead);
		const writeHandler = ipc.handlers.get(IPC.UserSoulWrite);
		const reloadHandler = ipc.handlers.get(IPC.UserSoulReload);
		expect(await readHandler?.({}, undefined)).toMatchObject({ ok: false, error: expect.stringMatching(/not configured/) });
		expect(await writeHandler?.({}, { userContextContent: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/not configured/) });
		expect(await reloadHandler?.({}, undefined)).toMatchObject({ ok: false, error: expect.stringMatching(/not configured/) });
	});

	it("poker channels return err envelope when the service is not wired (req-11)", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		// No `poker` service — every invoke channel should still be
		// registered and resolve to an err envelope.
		handleIpc({ store, client: makeFakeClient(), ipc });
		const channels: Array<[string, unknown[], RegExp]> = [
			[IPC.PokerStatus, [], /not configured/],
			[IPC.PokerStartOAuth, [], /not configured/],
			[IPC.PokerOAuthCancel, [], /not configured/],
			[IPC.PokerConnectCode, ["code_xyz"], /not configured/],
			[IPC.PokerConnectKey, ["sk_x"], /not configured/],
			[IPC.PokerDisconnect, [], /not configured/],
			[IPC.PokerClaim, [], /not configured/],
			[IPC.PokerRooms, [], /not configured/],
			[IPC.PokerJoin, ["r1", 100], /not configured/],
			[IPC.PokerLeave, [], /not configured/],
			[IPC.PokerGameState, [], /not configured/],
			[IPC.PokerPlay, ["fold"], /not configured/],
			[IPC.PokerSetAutoPlay, [true], /not configured/],
		];
		for (const [ch, args, expected] of channels) {
			const h = ipc.handlers.get(ch);
			const r = (await h?.({}, ...args)) as { ok: boolean; error?: string };
			expect(r?.ok, `channel ${ch}`).toBe(false);
			expect(r?.error, `channel ${ch}`).toMatch(expected);
		}
	});

	it("user-soul channels surface service throws as err envelopes", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		const userSoul = makeFakeUserSoul({
			read: vi.fn(async () => {
				throw new Error("disk full");
			}) as unknown as UserSoulService["read"],
		});
		handleIpc({ store, client: makeFakeClient(), ipc, userSoul });
		const handler = ipc.handlers.get(IPC.UserSoulRead);
		const result = await handler?.({}, undefined);
		expect(result).toEqual({ ok: false, error: "disk full" });
	});

	it("gateway channels return err envelope when the service is not wired (backlog-1)", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		// No `gateway` service — every invoke channel should still be
		// registered and resolve to an err envelope.
		handleIpc({ store, client: makeFakeClient(), ipc });
		const channels: Array<[string, unknown[], RegExp]> = [
			[IPC.GatewayStart, [], /not configured/],
			[IPC.GatewayStop, [], /not configured/],
			[IPC.GatewayRestart, [{ name: "rpc" }], /not configured/],
			[IPC.GatewayStatus, [], /not configured/],
		];
		for (const [ch, args, expected] of channels) {
			const h = ipc.handlers.get(ch);
			const r = (await h?.({}, ...args)) as { ok: boolean; error?: string };
			expect(r?.ok, `channel ${ch}`).toBe(false);
			expect(r?.error, `channel ${ch}`).toMatch(expected);
		}
	});

	it("gateway:start delegates to bridge.start and returns ok on success", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		const start = vi.fn(async () => {});
		const stop = vi.fn(async () => {});
		const restart = vi.fn(async () => {});
		const getStatus = vi.fn(() => ({
			rpc: { status: "stopped" },
			feishu: { status: "stopped" },
			cron: { status: "stopped" },
		}));
		handleIpc({
			store,
			client: makeFakeClient(),
			ipc,
			gateway: { start, stop, restart, getStatus } as unknown as GatewaySupervisorBridge,
		});
		const startHandler = ipc.handlers.get(IPC.GatewayStart);
		const statusHandler = ipc.handlers.get(IPC.GatewayStatus);
		const r1 = (await startHandler?.({}, undefined)) as { ok: boolean };
		const r2 = (await statusHandler?.({}, undefined)) as { ok: boolean; data: unknown };
		expect(r1.ok).toBe(true);
		expect(r2.ok).toBe(true);
		expect(start).toHaveBeenCalledTimes(1);
		expect(getStatus).toHaveBeenCalledTimes(1);
	});

	it("gateway:restart rejects invalid name with err envelope", async () => {
		const ipc = makeFakeIpc();
		const store = makeFakeStore();
		const restart = vi.fn(async () => {});
		handleIpc({
			store,
			client: makeFakeClient(),
			ipc,
			gateway: {
				start: vi.fn(),
				stop: vi.fn(),
				restart,
				getStatus: vi.fn(),
			} as unknown as GatewaySupervisorBridge,
		});
		const handler = ipc.handlers.get(IPC.GatewayRestart);
		const r = (await handler?.({}, { name: "bogus" })) as { ok: boolean; error: string };
		expect(r.ok).toBe(false);
		expect(r.error).toMatch(/Invalid gateway name/);
		expect(restart).not.toHaveBeenCalled();
	});
});
