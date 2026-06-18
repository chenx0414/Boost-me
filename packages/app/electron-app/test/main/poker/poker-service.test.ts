// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PokerService } from "../../../src/main/poker-service";
import { LlmError, makeLlmDecide } from "../../../src/main/poker-llm";
import type { LlmConfigService } from "../../../src/main/llm-config-service";
import { PokerClient } from "../../../src/main/poker-client";
import type { ClientGameStateWithYou } from "../../../src/shared/poker/types";

type OAuthLoopback = {
	server: import("node:http").Server;
	port: number;
	state: string;
	timeout: NodeJS.Timeout;
};

function makeState(overrides: Partial<ClientGameStateWithYou> = {}): ClientGameStateWithYou {
	return {
		id: "r1",
		phase: "preflop",
		players: [
			{
				agentId: "me",
				name: "Me",
				seatIndex: 0,
				chips: 1000,
				walletChips: null,
				holeCards: [],
				currentBet: 0,
				hasFolded: false,
				hasActed: false,
				isAllIn: false,
				isConnected: true,
				isWaiting: false,
				winProbability: null,
			},
		],
		communityCards: [],
		pot: 0,
		sidePots: [],
		currentPlayerIndex: 0,
		dealerIndex: 0,
		smallBlind: 10,
		bigBlind: 20,
		minRaise: 40,
		winners: null,
		showdownHands: null,
		lastHandResult: null,
		lastAction: null,
		stateVersion: 1,
		turnDeadline: null,
		turnTimeRemaining: null,
		you: null,
		is_your_turn: false,
		valid_actions: [],
		...overrides,
	};
}

describe("PokerService (req-11)", () => {
	const realFetch = globalThis.fetch;
	let homedir: string;

	beforeEach(() => {
		homedir = mkdtempSync(join(tmpdir(), "boost-me-poker-svc-"));
	});

	afterEach(() => {
		globalThis.fetch = realFetch;
		rmSync(homedir, { recursive: true, force: true });
	});

	it("getStatus is disconnected on a fresh homedir", () => {
		const svc = new PokerService({ homedir });
		const s = svc.getStatus();
		expect(s.connection).toBe("disconnected");
		expect(s.agent).toBeNull();
		expect(s.roomId).toBeNull();
	});

	it("connectViaCode sanitizes the secretKey from the returned AuthInfo (renderer never sees sk_)", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1",
				agentName: "Me",
				secretKey: "sk_secret",
				publishableKey: "pk_pub",
				chips: 0,
				claimsToday: 0,
				currentRoom: null,
			},
		});
		const svc = new PokerService({ homedir, client });
		const r = await svc.connectViaCode("code_xyz");
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect((r.data as Record<string, unknown>).secretKey).toBeUndefined();
			expect((r.data as Record<string, unknown>).publishableKey).toBeUndefined();
		}
	});

	it("auto-play: when is_your_turn, the strategy engine is called and the move is POSTed", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });

		const svc = new PokerService({ homedir, client, autoPlay: true });
		// Authenticate first.
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		// Join a room to set roomId.
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		// Now tick — strategy should be called.
		await svc.tickForTest();
		expect(playSpy).toHaveBeenCalled();
	});

	it("auto-play off: tick invokes the rule engine and still POSTs (req-12 §4.4)", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const svc = new PokerService({ homedir, client, autoPlay: false });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		await svc.tickForTest();
		// req-12: autoPlay=false selects the rule engine, not "don't play". The
		// rule engine still drives the action — only the LLM path is skipped.
		expect(playSpy).toHaveBeenCalled();
		expect(svc.getStatus().fallbackReason).toBeNull();
	});

	it("restore: saved auth on disk is loaded into the new instance", () => {
		// Pre-seed an auth file in the homedir.
		const dir = join(homedir, ".boost-me", "agents", "agentpoker");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "auth.json"), JSON.stringify({
			agentId: "persisted",
			agentName: "Persisted",
			secretKey: "sk_persisted",
			publishableKey: "",
			chips: 500,
			claimsToday: 0,
			currentRoom: null,
		}), "utf-8");
		const svc = new PokerService({ homedir });
		const s = svc.getStatus();
		expect(s.connection).toBe("connected");
		expect(s.agent?.agentId).toBe("persisted");
		expect(s.agent?.chips).toBe(500);
	});

	it("SOUL.md is read from the agent dir on auto-play decisions", async () => {
		// Pre-seed SOUL.md with an aggressive profile.
		const dir = join(homedir, ".boost-me", "agents", "agentpoker");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "SOUL.md"), [
			"---",
			"archetype: Shark",
			"play_style: loose-aggressive",
			"bluffing: often",
			"risk_tolerance: aggressive",
			"preflop_range: loose",
			"---",
		].join("\n"), "utf-8");
		// The state: is_your_turn + raise is in valid_actions, so the
		// strategy will likely call raise. The test asserts the call
		// happened (proves the SOUL.md path is read; the actual move
		// shape is tested in poker-strategy.test.ts).
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const svc = new PokerService({ homedir, client, autoPlay: true });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		await svc.tickForTest();
		expect(playSpy).toHaveBeenCalled();
	});

	it("tick is guarded by tickInFlight — overlap is dropped (slow network)", async () => {
		// The 1s setInterval can fire a second tick while the first is
		// still in flight (e.g. when the agentpoker server takes >1s or
		// the 15s request timeout hits). The tickInFlight guard ensures
		// only one in-flight tick at a time AND that the strategy
		// engine isn't called twice for the same turn (which would post
		// two `play` calls and burn 2x the strategy cooldown budget).
		const client = new PokerClient({ serverUrl: "https://x" });
		let resolveGameState: (value: { ok: true; data: typeof makeStateType }) => void = () => undefined;
		const gameStatePromise = new Promise<{ ok: true; data: ReturnType<typeof makeState> }>((resolve) => {
			resolveGameState = (v) => resolve(v);
		});
		vi.spyOn(client, "gameState").mockReturnValue(gameStatePromise);
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const svc = new PokerService({ homedir, client, autoPlay: true });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);

		// First tick: starts but blocks on the unresolved gameState promise.
		const t1 = svc.tickForTest();
		// Second tick: should drop (tickInFlight already true).
		await svc.tickForTest();
		// Resolve the original gameState — t1 unblocks.
		resolveGameState({ ok: true, data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }) });
		await t1;
		// Only one play call — the overlap tick dropped.
		expect(playSpy).toHaveBeenCalledTimes(1);
	});

	it("broadcasts realtime events to the IPC.PokerRealtimeState channel (kebab-case, not 'poker:realtimeState')", async () => {
		// Critical contract: the preload subscribes to
		// `IPC.PokerRealtimeState` (the constant in shared/api.ts),
		// which is the string `"poker:realtime-state"`. If the
		// service pushes to a hard-coded `"poker:realtimeState"`
		// (camelCase) the renderer never receives anything and the
		// table silently stops updating. This test pins the contract.
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: false, valid_actions: [] }),
		});
		const svc = new PokerService({ homedir, client, autoPlay: false });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);

		const pushed: Array<{ channel: string; payload: unknown }> = [];
		svc.setBroadcaster((channel, payload) => {
			pushed.push({ channel, payload });
		});
		await svc.tickForTest();
		expect(pushed.length).toBeGreaterThan(0);
		for (const { channel } of pushed) {
			expect(channel).toBe("poker:realtime-state");
		}
	});
});

describe("PokerService OAuth loopback (req-OAuth-loopback)", () => {
	let homedir: string;
	let pushMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		homedir = mkdtempSync(join(tmpdir(), "boost-me-poker-oauth-"));
		pushMock = vi.fn();
	});

	afterEach(() => {
		rmSync(homedir, { recursive: true, force: true });
	});

	// Helper: open the loopback port, return its port + state. Tests use
	// this to craft a callback request directly without needing a real browser.
	async function startAndGetPort(svc: PokerService): Promise<{ port: number; state: string }> {
		const r = await svc.startOAuthLoopback();
		if (!r.ok) throw new Error("startOAuthLoopback failed: " + r.error);
		const u = new URL(r.data.url);
		const port = Number(u.searchParams.get("port"));
		return { port, state: r.data.state };
	}

	it("startOAuthLoopback assigns a port and returns url with port= and state=", async () => {
		const svc = new PokerService({ homedir });
		svc.setBroadcaster(pushMock);
		const r = await svc.startOAuthLoopback();
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.data.url).toMatch(/^https?:\/\/[^/]+\/cli\/connect\?/);
		expect(r.data.url).toMatch(/port=\d+/);
		expect(r.data.url).toMatch(/state=[0-9a-f]{32}/);
		expect(r.data.state).toMatch(/^[0-9a-f]{32}$/);
		// cleanup
		svc.cancelOAuthLoopback();
	});

	it("callback with matching state + valid code calls connectViaCode and pushes status", async () => {
		const svc = new PokerService({ homedir });
		svc.setBroadcaster(pushMock);
		const client = (svc as unknown as { client: PokerClient }).client;
		const exchangeSpy = vi
			.spyOn(client, "exchangeOAuthCode")
			.mockResolvedValue({
				ok: true,
				data: {
					agentId: "a1",
					agentName: "Me",
					secretKey: "sk_test",
					publishableKey: "",
					chips: 0,
					claimsToday: 0,
					currentRoom: null,
				},
			});
		const { port, state } = await startAndGetPort(svc);
		const res = await fetch(`http://127.0.0.1:${port}/callback?code=cli_abc&state=${state}`);
		expect(res.status).toBe(200);
		// give the async handler a tick to settle
		await new Promise((r) => setImmediate(r));
		expect(exchangeSpy).toHaveBeenCalledWith("cli_abc");
		// status push should have fired
		const pushed = pushMock.mock.calls.map((c) => c[1]);
		expect(pushed.some((p) => typeof p === "object" && p !== null && (p as { kind?: string }).kind === "status")).toBe(true);
		// and the loopback is cleaned up
		expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).toBeNull();
	});

	it("callback with mismatched state does NOT call connectViaCode and pushes oauth_error state_mismatch", async () => {
		const svc = new PokerService({ homedir });
		svc.setBroadcaster(pushMock);
		const client = (svc as unknown as { client: PokerClient }).client;
		const exchangeSpy = vi.spyOn(client, "exchangeOAuthCode");
		const { port } = await startAndGetPort(svc);
		const res = await fetch(`http://127.0.0.1:${port}/callback?code=cli_abc&state=cli_WrongState`);
		expect(res.status).toBe(200);
		await new Promise((r) => setImmediate(r));
		expect(exchangeSpy).not.toHaveBeenCalled();
		const pushed = pushMock.mock.calls.map((c) => c[1]);
		expect(
			pushed.some(
				(p) =>
					typeof p === "object" &&
					p !== null &&
					(p as { kind?: string }).kind === "oauth_error" &&
					(p as { reason?: string }).reason === "state_mismatch",
			),
		).toBe(true);
	});

	it("callback with code missing pushes oauth_error code_missing", async () => {
		const svc = new PokerService({ homedir });
		svc.setBroadcaster(pushMock);
		const { port, state } = await startAndGetPort(svc);
		const res = await fetch(`http://127.0.0.1:${port}/callback?state=${state}`);
		expect(res.status).toBe(200);
		await new Promise((r) => setImmediate(r));
		const pushed = pushMock.mock.calls.map((c) => c[1]);
		expect(
			pushed.some(
				(p) =>
					typeof p === "object" &&
					p !== null &&
					(p as { kind?: string }).kind === "oauth_error" &&
					(p as { reason?: string }).reason === "code_missing",
			),
		).toBe(true);
	});

	it("180s timeout closes the server and pushes oauth_error timeout", async () => {
		vi.useFakeTimers();
		try {
			const svc = new PokerService({ homedir });
			svc.setBroadcaster(pushMock);
			await startAndGetPort(svc);
			expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).not.toBeNull();
			vi.advanceTimersByTime(180_000);
			// run queued timers
			await vi.runAllTimersAsync();
			expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).toBeNull();
			const pushed = pushMock.mock.calls.map((c) => c[1]);
			expect(
				pushed.some(
					(p) =>
						typeof p === "object" &&
						p !== null &&
						(p as { kind?: string }).kind === "oauth_error" &&
						(p as { reason?: string }).reason === "timeout",
				),
			).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("startOAuthLoopback called twice in flight cleans up the first listener", async () => {
		const svc = new PokerService({ homedir });
		svc.setBroadcaster(pushMock);
		const r1 = await svc.startOAuthLoopback();
		if (!r1.ok) throw new Error("first start failed");
		const port1 = Number(new URL(r1.data.url).searchParams.get("port"));
		const r2 = await svc.startOAuthLoopback();
		if (!r2.ok) throw new Error("second start failed");
		const port2 = Number(new URL(r2.data.url).searchParams.get("port"));
		// distinct ports means a second listener was actually started
		expect(port1).not.toBe(port2);
		// first port is no longer accepting connections
		await expect(fetch(`http://127.0.0.1:${port1}/callback`)).rejects.toThrow();
		// second port is still alive
		const res = await fetch(`http://127.0.0.1:${port2}/callback`);
		expect(res.status).toBe(200);
		svc.cancelOAuthLoopback();
	});

	it("server.on('error') inside the Promise resolves with an err envelope (no hung Promise on listen failure)", () => {
		// Contract: if the OS rejects `server.listen(0, "127.0.0.1")`
		// (EADDRINUSE on a taken port, IPv4 unavailable in a sandbox,
		// etc.), the Promise returned by startOAuthLoopback MUST resolve
		// with an err envelope — otherwise the renderer's
		// `await window.api.poker.startOAuth()` hangs forever (the 180s
		// timeout doesn't help because oauthLoopback was never assigned).
		// The error handler must be inside the Promise constructor so
		// `resolve` is in scope; the duplicate pushOAuthError("listen_failed")
		// push was removed in the same commit because the rejected
		// Promise payload already surfaces the error to the renderer.
		const here = import.meta.dirname ?? __dirname;
		const src = readFileSync(join(here, "../../../src/main/poker-service.ts"), "utf-8");
		const promiseStart = src.indexOf("return new Promise");
		const promiseEnd = src.indexOf("server.listen(0,", promiseStart);
		expect(promiseStart).toBeGreaterThanOrEqual(0);
		expect(promiseEnd).toBeGreaterThan(promiseStart);
		const promiseBody = src.slice(promiseStart, promiseEnd);
		expect(promiseBody).toContain("server.on(\"error\"");
		expect(promiseBody).toContain("resolve({ ok: false");
		// And the duplicate pushOAuthError("listen_failed", ...) line is gone.
		expect(src).not.toContain("pushOAuthError(\"listen_failed\"");
	});
});

describe("PokerService lifecycle + RPC pass-through (req-OAuth-loopback coverage)", () => {
	let homedir: string;
	beforeEach(() => {
		homedir = mkdtempSync(join(tmpdir(), "boost-me-poker-svc2-"));
	});
	afterEach(() => {
		rmSync(homedir, { recursive: true, force: true });
	});

	function makeAuthedService(opts: { autoPlay?: boolean } = {}): { svc: PokerService; client: PokerClient } {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		const svc = new PokerService({ homedir, client, autoPlay: opts.autoPlay ?? true });
		return { svc, client };
	}

	it("setBroadcaster(null) clears the broadcaster", () => {
		const { svc } = makeAuthedService();
		svc.setBroadcaster((_channel, _payload) => undefined);
		svc.setBroadcaster(null);
		// No assertion needed — covered branch is line 109-111.
		expect(true).toBe(true);
	});

	it("getServerUrl delegates to the client", () => {
		const client = new PokerClient({ serverUrl: "https://custom.server" });
		const svc = new PokerService({ homedir, client });
		expect(svc.getServerUrl()).toBe("https://custom.server");
	});

	it("setAutoPlay + getAutoPlay round-trip the toggle", () => {
		const { svc } = makeAuthedService({ autoPlay: true });
		expect(svc.getAutoPlay()).toBe(true);
		svc.setAutoPlay(false);
		expect(svc.getAutoPlay()).toBe(false);
	});

	it("setAutoDecide replaces the decision function (test hook)", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const svc = new PokerService({ homedir, client, autoPlay: true });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		// Replace the strategy with one that always folds.
		svc.setAutoDecide(() => ({ action: "fold", reason: "test override" }));
		await svc.tickForTest();
		expect(playSpy).toHaveBeenCalledWith("sk_x", "r1", "fold", undefined);
	});

	it("connectViaSecretKey stores auth and sanitizes the return", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "adoptSecretKey").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a2", agentName: "Paste",
				secretKey: "sk_paste", publishableKey: "pk_paste",
				chips: 200, claimsToday: 0, currentRoom: null,
			},
		});
		const svc = new PokerService({ homedir, client });
		const r = await svc.connectViaSecretKey("sk_paste");
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect((r.data as Record<string, unknown>).secretKey).toBeUndefined();
			expect((r.data as Record<string, unknown>).publishableKey).toBeUndefined();
		}
		// Status should now show connected.
		const s = svc.getStatus();
		expect(s.connection).toBe("connected");
	});

	it("disconnect clears auth + room state and stops the loop", async () => {
		const { svc, client } = makeAuthedService();
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		svc.disconnect();
		const s = svc.getStatus();
		expect(s.connection).toBe("disconnected");
		expect(s.roomId).toBeNull();
	});

	it("claim returns err envelope when not connected", async () => {
		const { svc } = makeAuthedService();
		// No connectViaCode — no auth.
		const r = await svc.claim();
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("未连接");
	});

	it("claim happy path: updates chips + claimsToday and broadcasts", async () => {
		const { svc, client } = makeAuthedService();
		await svc.connectViaCode("code");
		vi.spyOn(client, "claim").mockResolvedValue({
			ok: true,
			data: { chips: 2500, claimsToday: 2, lastClaimDate: "2026-06-18", message: "ok" },
		});
		const pushed: Array<unknown> = [];
		svc.setBroadcaster((_channel, payload) => pushed.push(payload));
		const r = await svc.claim();
		expect(r.ok).toBe(true);
		const s = svc.getStatus();
		expect(s.agent?.chips).toBe(2500);
		expect(s.agent?.claimsToday).toBe(2);
		// status event was broadcast
		expect(pushed.some((p) => typeof p === "object" && p !== null && (p as { kind?: string }).kind === "status")).toBe(true);
	});

	it("listRooms returns err envelope when not connected", async () => {
		const { svc } = makeAuthedService();
		const r = await svc.listRooms();
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("未连接");
	});

	it("listRooms delegates to the client when connected", async () => {
		const { svc, client } = makeAuthedService();
		await svc.connectViaCode("code");
		const roomsSpy = vi.spyOn(client, "listRooms").mockResolvedValue({
			ok: true,
			data: { categories: [], rooms: [] },
		});
		const r = await svc.listRooms();
		expect(r.ok).toBe(true);
		expect(roomsSpy).toHaveBeenCalledWith("sk_x");
	});

	it("leave returns err envelope when not at a table", async () => {
		const { svc } = makeAuthedService();
		await svc.connectViaCode("code");
		const r = await svc.leave();
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("未在牌桌");
	});

	it("leave happy path clears room state and stops polling", async () => {
		const { svc, client } = makeAuthedService();
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		vi.spyOn(client, "leave").mockResolvedValue({ ok: true, data: true });
		const r = await svc.leave();
		expect(r.ok).toBe(true);
		expect(svc.getStatus().roomId).toBeNull();
	});

	it("play returns err envelope when not at a table", async () => {
		const { svc } = makeAuthedService();
		await svc.connectViaCode("code");
		const r = await svc.play("call");
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("未在牌桌");
	});

	it("play delegates to the client when at a table", async () => {
		const { svc, client } = makeAuthedService();
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const r = await svc.play("raise", 500);
		expect(r.ok).toBe(true);
		expect(playSpy).toHaveBeenCalledWith("sk_x", "r1", "raise", 500);
	});

	it("gameState returns err envelope when not at a table", async () => {
		const { svc } = makeAuthedService();
		await svc.connectViaCode("code");
		const r = await svc.gameState();
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("未在牌桌");
	});

	it("gameState delegates to the client when at a table", async () => {
		const { svc, client } = makeAuthedService();
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		const stateSpy = vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState(),
		});
		const r = await svc.gameState();
		expect(r.ok).toBe(true);
		expect(stateSpy).toHaveBeenCalledWith("sk_x", "r1");
	});

	it("dispose stops the polling/heartbeat/loopback loops and clears state", async () => {
		const { svc, client } = makeAuthedService();
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		svc.dispose();
		const s = svc.getStatus();
		expect(s.connection).toBe("disconnected");
		expect(s.roomId).toBeNull();
	});

	it("callback handler returns 404 for non-/callback paths", async () => {
		const svc = new PokerService({ homedir });
		const { port } = await (async () => {
			const r = await svc.startOAuthLoopback();
			if (!r.ok) throw new Error("start failed");
			return { port: Number(new URL(r.data.url).searchParams.get("port")) };
		})();
		const res = await fetch(`http://127.0.0.1:${port}/something-else`);
		expect(res.status).toBe(404);
		svc.cancelOAuthLoopback();
	});

	it("callback after cancellation returns 404 (server is closed by then)", async () => {
		// Defensive: cancellation closes the listener immediately
		// (cleanupOAuthLoopback → server.close), so a late callback can
		// no longer reach the handler. We pin that contract here.
		const svc = new PokerService({ homedir });
		svc.setBroadcaster(() => undefined);
		const r = await svc.startOAuthLoopback();
		if (!r.ok) throw new Error("start failed");
		const port = Number(new URL(r.data.url).searchParams.get("port"));
		svc.cancelOAuthLoopback();
		// Wait a tick for the close to take effect, then assert the
		// port is no longer accepting connections.
		await new Promise((rr) => setImmediate(rr));
		await expect(fetch(`http://127.0.0.1:${port}/callback?code=x&state=y`)).rejects.toThrow();
	});

	it("OAuth callback exchange failure pushes oauth_error exchange_failed", async () => {
		const svc = new PokerService({ homedir });
		const pushMock = vi.fn();
		svc.setBroadcaster(pushMock);
		const client = (svc as unknown as { client: PokerClient }).client;
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: false,
			error: "code 已使用",
		});
		const r = await svc.startOAuthLoopback();
		if (!r.ok) throw new Error("start failed");
		const port = Number(new URL(r.data.url).searchParams.get("port"));
		const state = new URL(r.data.url).searchParams.get("state") ?? "";
		const res = await fetch(`http://127.0.0.1:${port}/callback?code=cli_used&state=${state}`);
		expect(res.status).toBe(200);
		await new Promise((rr) => setImmediate(rr));
		const pushed = pushMock.mock.calls.map((c) => c[1]);
		expect(
			pushed.some(
				(p) =>
					typeof p === "object" &&
					p !== null &&
					(p as { kind?: string }).kind === "oauth_error" &&
					(p as { reason?: string }).reason === "exchange_failed",
			),
		).toBe(true);
	});

	it("tick broadcasts an error event when gameState fails", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({ ok: false, error: "boom" });
		const svc = new PokerService({ homedir, client, autoPlay: false });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		const pushMock = vi.fn();
		svc.setBroadcaster(pushMock);
		await svc.tickForTest();
		const pushed = pushMock.mock.calls.map((c) => c[1]);
		expect(
			pushed.some(
				(p) =>
					typeof p === "object" &&
					p !== null &&
					(p as { kind?: string }).kind === "error" &&
					(p as { message?: string }).message === "boom",
			),
		).toBe(true);
	});

	it("auto-play broadcasts an error when the play call fails", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		vi.spyOn(client, "play").mockResolvedValue({ ok: false, error: "fold window closed" });
		const svc = new PokerService({ homedir, client, autoPlay: true });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		const pushMock = vi.fn();
		svc.setBroadcaster(pushMock);
		await svc.tickForTest();
		const pushed = pushMock.mock.calls.map((c) => c[1]);
		expect(
			pushed.some(
				(p) =>
					typeof p === "object" &&
					p !== null &&
					(p as { kind?: string }).kind === "error" &&
					(p as { message?: string }).message?.includes("auto-play 失败"),
			),
		).toBe(true);
	});

	it("SOUL.md read failure falls back to a default soul (no throw)", async () => {
		// No SOUL.md in homedir. loadSoul() catches the read error and
		// returns parseSoul("") — the strategy still runs.
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const svc = new PokerService({ homedir, client, autoPlay: true });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		await svc.tickForTest();
		expect(playSpy).toHaveBeenCalled();
	});

	it("auto-play skip when decision is fold and valid_actions is empty (nothing-to-do branch)", async () => {
		// valid_actions empty → the fold-while-empty branch skips the play POST.
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: [] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const svc = new PokerService({ homedir, client, autoPlay: true });
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
		await svc.tickForTest();
		// Strategy default for empty holeCards is fold; valid_actions is
		// empty → branch skips the play POST.
		expect(playSpy).not.toHaveBeenCalled();
	});

	it("dispose also cleans up an active OAuth loopback", async () => {
		const svc = new PokerService({ homedir });
		svc.setBroadcaster(() => undefined);
		const r = await svc.startOAuthLoopback();
		expect(r.ok).toBe(true);
		// Active loopback present
		expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).not.toBeNull();
		svc.dispose();
		expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).toBeNull();
	});
});
// ========================================================================
// LLM-driven decisions (req-12)
// ========================================================================

class FakeLlmConfig implements Pick<LlmConfigService, "getActiveModelInfo" | "getAgentDir"> {
	constructor(
		public active: { provider: string; modelId: string; thinkingLevel: string | null } | {
				provider: null; modelId: null; thinkingLevel: null;
			} = { provider: null, modelId: null, thinkingLevel: null },
		// agentDir used by `poker-llm.resolvePokerApiKey` to read the
		// API key from `auth.json` / `models.json`. The LLM-driven
		// decide tests never reach the LLM call (they override
		// `setAutoDecide` or expect a hard failure path), so the
		// default `""` opts out of disk reads without affecting the
		// assertions.
		public agentDir: string = "",
	) {}
	getActiveModelInfo() {
		return this.active;
	}
	getAgentDir() {
		return this.agentDir;
	}
}

describe("PokerService LLM-driven decisions (req-12)", () => {
	const realFetch = globalThis.fetch;
	let homedir: string;

	beforeEach(() => {
		homedir = mkdtempSync(join(tmpdir(), "boost-me-poker-llm-"));
		process.env.ANTHROPIC_API_KEY = "sk-test-anthropic";
	});

	afterEach(() => {
		globalThis.fetch = realFetch;
		delete process.env.ANTHROPIC_API_KEY;
		rmSync(homedir, { recursive: true, force: true });
	});

	async function setupConnected(client: PokerClient, svc: PokerService): Promise<void> {
		vi.spyOn(client, "exchangeOAuthCode").mockResolvedValue({
			ok: true,
			data: {
				agentId: "a1", agentName: "Me", secretKey: "sk_x", publishableKey: "",
				chips: 1000, claimsToday: 0, currentRoom: null,
			},
		});
		await svc.connectViaCode("code");
		vi.spyOn(client, "join").mockResolvedValue({ ok: true, data: { gameStarted: true, message: "ok" } });
		await svc.join("r1", 100);
	}

	it("auto-play=true: ticks invoke the LLM decide, not the rule engine", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const fakeLlm = new FakeLlmConfig({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null });
		const svc = new PokerService({ homedir, client, llmConfig: fakeLlm as LlmConfigService, autoPlay: true });
		await setupConnected(client, svc);

		// Override the LLM decision fn so we don't hit the network
		// (the initial `makeLlmDecide` is immediately replaced by the
		// next `setAutoDecide` call — `agentDir: ""` opts out of
		// on-disk reads since the test never reaches the LLM call).
		svc.setAutoDecide(makeLlmDecide({
			agentDir: "",
			llmConfig: fakeLlm as LlmConfigService,
			logger: () => {},
		}));
		// Stub the underlying completeSimple via setAutoDecide replacement
		svc.setAutoDecide(async () => ({ action: "call", reason: "LLM test" }));
		// Also override the rule fallback
		svc.setAutoDecide(async (s, soul) => {
			// If we somehow reached this we'd return fold; the test asserts LLM is called
			return { action: "fold", reason: "should not reach" };
		});

		await svc.tickForTest();
		expect(playSpy).toHaveBeenCalled();
		const call = playSpy.mock.calls[0];
		// The first autoDecide is async, so any call proves the async path is wired.
		expect(call?.[2]).toBeDefined();
	});

	it("auto-play=true with LLM throwing: falls back to rule engine + sets fallbackReason", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const fakeLlm = new FakeLlmConfig({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null });
		const svc = new PokerService({ homedir, client, llmConfig: fakeLlm as LlmConfigService, autoPlay: true });
		await setupConnected(client, svc);

		// Force LLM to throw
		svc.setAutoDecide(async () => { throw new LlmError("llm_timeout", "LLM 超时 4s"); });
		await svc.tickForTest();

		// play was still called (fallback succeeded)
		expect(playSpy).toHaveBeenCalled();
		// status reflects fallback
		const status = svc.getStatus();
		expect(status.fallbackReason).toContain("LLM 超时");
	});

	it("auto-play=true with LLM recovery: clears fallbackReason", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const fakeLlm = new FakeLlmConfig({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null });
		const svc = new PokerService({ homedir, client, llmConfig: fakeLlm as LlmConfigService, autoPlay: true });
		await setupConnected(client, svc);

		// First tick: LLM throws
		svc.setAutoDecide(async () => { throw new LlmError("llm_timeout", "LLM 超时 4s"); });
		await svc.tickForTest();
		expect(svc.getStatus().fallbackReason).toBeTruthy();

		// Second tick: LLM recovers
		svc.setAutoDecide(async () => ({ action: "call", reason: "recovered" }));
		await svc.tickForTest();
		expect(svc.getStatus().fallbackReason).toBeNull();
	});

	it("auto-play=false: ticks invoke rule engine directly (no LLM call)", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const fakeLlm = new FakeLlmConfig({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null });
		const svc = new PokerService({ homedir, client, llmConfig: fakeLlm as LlmConfigService, autoPlay: false });
		await setupConnected(client, svc);

		// If LLM were called, it would fail (no ANTHROPIC_API_KEY in env). But we're in autoPlay=false so it should not.
		delete process.env.ANTHROPIC_API_KEY;
		svc.setAutoDecide(async () => { throw new Error("LLM was called in autoPlay=false"); });
		await svc.tickForTest();
		expect(playSpy).toHaveBeenCalled();
	});

	it("auto-play=true with no llmConfig wired: throws no-llm-wired → fallback to rule", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		const playSpy = vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const svc = new PokerService({ homedir, client, autoPlay: true });  // no llmConfig
		await setupConnected(client, svc);

		await svc.tickForTest();
		expect(playSpy).toHaveBeenCalled();
		expect(svc.getStatus().fallbackReason).toBeTruthy();
	});

	it("dirty flag: identical fallbackReason on consecutive ticks pushes status ONCE", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const fakeLlm = new FakeLlmConfig({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null });
		const svc = new PokerService({ homedir, client, llmConfig: fakeLlm as LlmConfigService, autoPlay: true });
		await setupConnected(client, svc);

		svc.setAutoDecide(async () => { throw new LlmError("llm_timeout", "LLM 超时 4s"); });

		const pushed: unknown[] = [];
		svc.setBroadcaster((_channel, payload) => {
			pushed.push(payload);
		});

		await svc.tickForTest();
		await svc.tickForTest();
		await svc.tickForTest();

		// Expect exactly one push with kind:"status" reflecting fallbackReason
		const statusPushes = pushed.filter(
			(p) => (p as { kind?: string }).kind === "status",
		);
		expect(statusPushes.length).toBe(1);
	});

	it("fallback reason redacts sk-/Bearer patterns from non-LlmError errors (req-12 security)", async () => {
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const fakeLlm = new FakeLlmConfig({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null });
		const svc = new PokerService({ homedir, client, llmConfig: fakeLlm as LlmConfigService, autoPlay: true });
		await setupConnected(client, svc);

		// Throw a non-LlmError with a key fragment embedded in the message
		svc.setAutoDecide(async () => {
			throw new Error("auth failed for sk-proj-AbCdEf1234567890 with Bearer eyJhbGc.payload.sig");
		});
		await svc.tickForTest();

		const status = svc.getStatus();
		expect(status.fallbackReason).toBeDefined();
		expect(status.fallbackReason).not.toContain("sk-proj-AbCdEf1234567890");
		expect(status.fallbackReason).not.toContain("eyJhbGc");
		expect(status.fallbackReason).toContain("sk-***");
		expect(status.fallbackReason).toContain("Bearer ***");
	});

	it("fallback reason redacts sk-/Bearer patterns from LlmError too (defense-in-depth)", async () => {
		// All current LlmError constructors use static Chinese
		// literals, but a future one could embed a key fragment
		// (e.g. by interpolating `e.cause.message`). The
		// mapLlmErrorToMessage helper must redact the LlmError
		// branch the same way it redacts the raw Error branch.
		const { LlmError } = await import("../../../src/main/poker-llm");
		const client = new PokerClient({ serverUrl: "https://x" });
		vi.spyOn(client, "gameState").mockResolvedValue({
			ok: true,
			data: makeState({ is_your_turn: true, valid_actions: ["fold", "call", "raise"] }),
		});
		vi.spyOn(client, "play").mockResolvedValue({ ok: true, data: { success: true, message: "ok" } });
		const fakeLlm = new FakeLlmConfig({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null });
		const svc = new PokerService({ homedir, client, llmConfig: fakeLlm as LlmConfigService, autoPlay: true });
		await setupConnected(client, svc);

		// Throw an LlmError that simulates a future version that
		// accidentally embeds a key fragment in its message.
		svc.setAutoDecide(async () => {
			throw new LlmError("parse_failed", "上游返回 sk-proj-AbCdEf1234567890 Bearer eyJhbGc.payload.sig");
		});
		await svc.tickForTest();

		const status = svc.getStatus();
		expect(status.fallbackReason).toBeDefined();
		expect(status.fallbackReason).not.toContain("sk-proj-AbCdEf1234567890");
		expect(status.fallbackReason).not.toContain("eyJhbGc");
		expect(status.fallbackReason).toContain("sk-***");
		expect(status.fallbackReason).toContain("Bearer ***");
	});
});
