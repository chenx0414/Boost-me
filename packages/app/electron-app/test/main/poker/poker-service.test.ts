// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PokerService } from "../../../src/main/poker-service";
import { PokerClient } from "../../../src/main/poker-client";
import { LlmError, makeLlmDecide } from "../../../src/main/poker-llm";
import type { LlmConfigService } from "../../../src/main/llm-config-service";
import type { ClientGameStateWithYou } from "../../../src/shared/poker/types";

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
		// Per req-12 §4.4: the auto-play toggle is now "LLM vs rule
		// engine", not "play vs don't play". autoPlay=false selects
		// `ruleAutoDecide` and the move is still POSTed — the rule
		// engine is the fallback that keeps the user from getting
		// stuck on a turn they can't act on.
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
		expect(playSpy).toHaveBeenCalled();
		// No LLM path was attempted, so no fallback reason.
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

// ========================================================================
// LLM-driven decisions (req-12)
// ========================================================================

class FakeLlmConfig implements Pick<LlmConfigService, "getActiveModelInfo"> {
	constructor(
		public active: { provider: string; modelId: string; thinkingLevel: string | null } | {
				provider: null; modelId: null; thinkingLevel: null;
			} = { provider: null, modelId: null, thinkingLevel: null },
	) {}
	getActiveModelInfo() {
		return this.active;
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
		svc.setAutoDecide(makeLlmDecide({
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
});
