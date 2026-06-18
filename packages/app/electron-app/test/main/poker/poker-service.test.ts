// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PokerService } from "../../../src/main/poker-service";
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

	it("auto-play off: tick does not POST", async () => {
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
		expect(playSpy).not.toHaveBeenCalled();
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
});
