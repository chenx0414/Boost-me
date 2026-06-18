// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildSystemPrompt,
	buildUserPrompt,
	extractText,
	makeLlmDecide,
	parseLlmDecision,
} from "../../../src/main/poker-llm";
import type { ParsedSoul } from "../../../src/main/poker-strategy";
import type { Card, ClientGameStateWithYou, PlayerAction } from "../../../src/shared/poker/types";

const SOUL: ParsedSoul = {
	archetype: "Shark",
	playStyle: "tight-aggressive",
	bluffing: "rarely",
	riskTolerance: "balanced",
	preflopRange: "standard",
	body: "",
};

const SOUL_WITH_BODY: ParsedSoul = { ...SOUL, body: "我是一个冷酷的鲨鱼。" };

function card(suit: Card["suit"], rank: Card["rank"]): Card {
	return { suit, rank };
}

function buildState(over: Partial<ClientGameStateWithYou> = {}): ClientGameStateWithYou {
	const me: ClientGameStateWithYou["you"] = {
		agentId: "me",
		name: "Me",
		seatIndex: 0,
		chips: 1000,
		walletChips: null,
		holeCards: [card("spades", "A"), card("spades", "K")],
		currentBet: 0,
		hasFolded: false,
		hasActed: false,
		isAllIn: false,
		isConnected: true,
		isWaiting: false,
		winProbability: null,
	};
	return {
		id: "r1",
		phase: "preflop",
		players: [me],
		communityCards: [],
		pot: 30,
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
		you: me,
		is_your_turn: true,
		valid_actions: ["fold", "call", "raise", "all_in"],
		...over,
	};
}

describe("extractText", () => {
	it("joins text content blocks", () => {
		const r = extractText({
			content: [
				{ type: "text", text: "hello " },
				{ type: "text", text: "world" },
			],
		});
		expect(r).toBe("hello world");
	});

	it("filters out non-text blocks", () => {
		const r = extractText({
			content: [
				{ type: "text", text: "x" },
				{ type: "tool_use", id: "t1", name: "foo", input: {} },
			],
		});
		expect(r).toBe("x");
	});

	it("returns empty string for missing or empty content", () => {
		expect(extractText({ content: [] })).toBe("");
		expect(extractText({})).toBe("");
	});
});

describe("buildSystemPrompt", () => {
	it("contains all 5 SOUL fields and no body when body is empty", () => {
		const p = buildSystemPrompt(SOUL);
		expect(p).toContain("archetype: Shark");
		expect(p).toContain("play_style: tight-aggressive");
		expect(p).toContain("bluffing: rarely");
		expect(p).toContain("risk_tolerance: balanced");
		expect(p).toContain("preflop_range: standard");
		expect(p).not.toContain("附加人格");
	});

	it("includes body section when body is non-empty", () => {
		const p = buildSystemPrompt(SOUL_WITH_BODY);
		expect(p).toContain("附加人格");
		expect(p).toContain("我是一个冷酷的鲨鱼");
	});
});

describe("buildUserPrompt", () => {
	it("JSON shape includes phase, pot, holeCards, validActions, opponents", () => {
		const s = buildState();
		const json = JSON.parse(buildUserPrompt(s)) as Record<string, unknown>;
		expect(json.phase).toBe("preflop");
		expect(json.pot).toBe(30);
		expect(json.bigBlind).toBe(20);
		expect(Array.isArray(json.myHoleCards)).toBe(true);
		expect(Array.isArray(json.communityCards)).toBe(true);
		expect(json.validActions).toEqual(["fold", "call", "raise", "all_in"]);
		expect(Array.isArray(json.opponents)).toBe(true);
	});

	it("does NOT include any secretKey-like field", () => {
		const json = JSON.parse(buildUserPrompt(buildState())) as Record<string, unknown>;
		const flat = JSON.stringify(json);
		expect(flat).not.toContain("sk_");
		expect(flat).not.toContain("secretKey");
		expect(flat).not.toContain("publishableKey");
	});

	it("opponents array excludes me and surfaces each opponent's bet/folded/chips", () => {
		const me = buildState().you!;
		const opp1: ClientGameStateWithYou["players"][number] = {
			agentId: "opp1", name: "Alice", seatIndex: 1, chips: 800, walletChips: null,
			holeCards: [], currentBet: 20, hasFolded: false, hasActed: false, isAllIn: false,
			isConnected: true, isWaiting: false, winProbability: null,
		};
		const opp2: ClientGameStateWithYou["players"][number] = {
			agentId: "opp2", name: "Bob", seatIndex: 2, chips: 0, walletChips: null,
			holeCards: [], currentBet: 0, hasFolded: true, hasActed: false, isAllIn: false,
			isConnected: true, isWaiting: false, winProbability: null,
		};
		const state: ClientGameStateWithYou = {
			...buildState(),
			players: [me, opp1, opp2],
		};
		const json = JSON.parse(buildUserPrompt(state)) as { opponents: Array<{ name: string; chips: number; folded: boolean; bet: number }> };
		expect(json.opponents).toHaveLength(2);
		expect(json.opponents[0]).toEqual({ name: "Alice", chips: 800, folded: false, bet: 20 });
		expect(json.opponents[1]).toEqual({ name: "Bob", chips: 0, folded: true, bet: 0 });
	});
});

describe("parseLlmDecision", () => {
	const validState = buildState();

	it("valid raise with valid amount returns as-is", () => {
		const d = parseLlmDecision(
			'{"action":"raise","amount":100,"reason":"value"}',
			validState,
		);
		expect(d.action).toBe("raise");
		expect(d.amount).toBe(100);
		expect(d.reason).toContain("value");
	});

	it("clamps raise amount that exceeds me.chips", () => {
		const d = parseLlmDecision(
			'{"action":"raise","amount":99999,"reason":"x"}',
			validState,
		);
		expect(d.action).toBe("raise");
		expect(d.amount).toBe(1000);
	});

	it("clamps raise amount below minRaise to minRaise", () => {
		const d = parseLlmDecision(
			'{"action":"raise","amount":10,"reason":"x"}',
			validState,
		);
		expect(d.action).toBe("raise");
		expect(d.amount).toBe(40);
	});

	it("all_in forces amount = me.chips", () => {
		const d = parseLlmDecision(
			'{"action":"all_in","amount":50,"reason":"ship it"}',
			validState,
		);
		expect(d.action).toBe("all_in");
		expect(d.amount).toBe(1000);
	});

	it("falls back to fold when action is not in state.valid_actions", () => {
		// state.valid_actions excludes "raise" here
		const s = buildState({ valid_actions: ["fold", "call"] });
		const d = parseLlmDecision(
			'{"action":"raise","amount":100,"reason":"x"}',
			s,
		);
		expect(d.action).toBe("fold");
		expect(d.reason).toContain("降级");
	});

	it("throws on action outside the whitelist", () => {
		expect(() =>
			parseLlmDecision('{"action":"bluff","reason":"x"}', validState),
		).toThrow(/invalid_action/);
	});

	it("throws when no JSON object is present", () => {
		expect(() => parseLlmDecision("I think we should call", validState)).toThrow(/parse_failed/);
	});

	it("throws parse_failed when JSON-like text is not valid JSON", () => {
		expect(() => parseLlmDecision("{action: not-valid-json}", validState)).toThrow(/parse_failed/);
	});

	it("truncates reason longer than 60 chars", () => {
		const long = "x".repeat(200);
		const d = parseLlmDecision(
			`{"action":"call","reason":"${long}"}`,
			validState,
		);
		expect(d.reason.length).toBeLessThanOrEqual(60);
	});
});

describe("makeLlmDecide (preflight errors)", () => {
	const state = buildState();
	const soul = SOUL;
	let savedKey: string | undefined;

	beforeEach(() => {
		savedKey = process.env.ANTHROPIC_API_KEY;
	});

	afterEach(() => {
		if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
		else process.env.ANTHROPIC_API_KEY = savedKey;
		vi.restoreAllMocks();
	});

	it("throws no_active_model when provider is null", async () => {
		const decide = makeLlmDecide({
			agentDir: "",
			llmConfig: { getActiveModelInfo: () => ({ provider: null, modelId: null, thinkingLevel: null }) },
		});
		await expect(decide(state, soul)).rejects.toThrow(/no_active_model/);
	});

	it("throws model_not_found when getModel returns undefined", async () => {
		// getModel looks up via internal registry; we use a provider id that does
		// not exist in MODELS to force the undefined path.
		const decide = makeLlmDecide({
			agentDir: "",
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "totally-not-a-real-model-xyz", thinkingLevel: null }) },
		});
		await expect(decide(state, soul)).rejects.toThrow(/model_not_found/);
	});

	it("throws missing_api_key when env, auth.json, and models.json are all empty", async () => {
		// Bug-fix regression: previously this test only verified the
		// env-var path. After the fix, the resolver also reads
		// auth.json and models.json, so an empty agentDir (no on-disk
		// files at all) plus an unset env var is the only way to hit
		// the missing_api_key path.
		delete process.env.ANTHROPIC_API_KEY;
		const decide = makeLlmDecide({
			agentDir: "",
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null }) },
		});
		await expect(decide(state, soul)).rejects.toThrow(/missing_api_key/);
	});
});

describe("makeLlmDecide (API key resolution priority)", () => {
	const state = buildState();
	const soul = SOUL;
	let tmp: string;
	let savedKey: string | undefined;

	beforeEach(() => {
		savedKey = process.env.ANTHROPIC_API_KEY;
		// Default: no env var set. Each test that needs it sets it.
		delete process.env.ANTHROPIC_API_KEY;
		tmp = mkdtempSync(join(tmpdir(), "boost-me-poker-llm-"));
		// vi.doMock() in the test body only affects the next import()
		// call, so we must reset the module cache here. The
		// "happy path" suite already does this; we follow the same
		// pattern to avoid stale `@earendil-works/pi-ai` references.
		vi.resetModules();
	});

	afterEach(() => {
		if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
		else process.env.ANTHROPIC_API_KEY = savedKey;
		rmSync(tmp, { recursive: true, force: true });
		vi.resetModules();
		vi.restoreAllMocks();
	});

	it("reads key from auth.json when env var is unset", async () => {
		// The Pi default: key stored in auth.json, no env var. This
		// is the case the original bug hit — getEnvApiKey returned
		// undefined and PokerService fell back to the rule engine
		// with "[missing_api_key] 未配置 API key" even though Pi
		// itself happily used the same key for chat.
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ anthropic: { type: "api_key", key: "sk-from-auth-json" } }),
		);
		const completeSimple = vi.fn(async () => ({
			content: [{ type: "text", text: '{"action":"call","reason":"ok"}' }],
		}));
		vi.doMock("@earendil-works/pi-ai", () => ({
			completeSimple,
			getEnvApiKey: vi.fn(() => undefined),
			getModel: vi.fn(() => ({ provider: "anthropic", id: "claude-sonnet-4-20250514" } as never)),
		}));
		const { makeLlmDecide: makeLlmDecideFresh } = await import("../../../src/main/poker-llm");
		const decide = makeLlmDecideFresh({
			agentDir: tmp,
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null }) },
		});
		const d = await decide(state, soul);
		expect(d.action).toBe("call");
		// The completeSimple call must have received the on-disk key,
		// not the (undefined) env-var key.
		expect(completeSimple).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ apiKey: "sk-from-auth-json" }),
		);
	});

	it("falls back to models.json apiKey when auth.json has no entry for the provider", async () => {
		writeFileSync(
			join(tmp, "models.json"),
			JSON.stringify({
				providers: {
					anthropic: { api: "anthropic-messages", apiKey: "sk-from-models", models: [] },
				},
			}),
		);
		const completeSimple = vi.fn(async () => ({
			content: [{ type: "text", text: '{"action":"call","reason":"ok"}' }],
		}));
		vi.doMock("@earendil-works/pi-ai", () => ({
			completeSimple,
			getEnvApiKey: vi.fn(() => undefined),
			getModel: vi.fn(() => ({ provider: "anthropic", id: "claude-sonnet-4-20250514" } as never)),
		}));
		const { makeLlmDecide: makeLlmDecideFresh } = await import("../../../src/main/poker-llm");
		const decide = makeLlmDecideFresh({
			agentDir: tmp,
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null }) },
		});
		await decide(state, soul);
		expect(completeSimple).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ apiKey: "sk-from-models" }),
		);
	});

	it("falls back to env var when neither auth.json nor models.json has a key", async () => {
		process.env.ANTHROPIC_API_KEY = "sk-from-env";
		const completeSimple = vi.fn(async () => ({
			content: [{ type: "text", text: '{"action":"call","reason":"ok"}' }],
		}));
		vi.doMock("@earendil-works/pi-ai", () => ({
			completeSimple,
			getEnvApiKey: vi.fn(() => "sk-from-env"),
			getModel: vi.fn(() => ({ provider: "anthropic", id: "claude-sonnet-4-20250514" } as never)),
		}));
		const { makeLlmDecide: makeLlmDecideFresh } = await import("../../../src/main/poker-llm");
		const decide = makeLlmDecideFresh({
			agentDir: tmp,
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null }) },
		});
		await decide(state, soul);
		expect(completeSimple).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ apiKey: "sk-from-env" }),
		);
	});

	it("auth.json api_key wins over both models.json apiKey and env var", async () => {
		// Priority test: matches the priority order documented in
		// shared/llm-config/key-resolver.ts and the ping path.
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ anthropic: { type: "api_key", key: "sk-auth-wins" } }),
		);
		writeFileSync(
			join(tmp, "models.json"),
			JSON.stringify({
				providers: { anthropic: { api: "anthropic-messages", apiKey: "sk-models", models: [] } },
			}),
		);
		process.env.ANTHROPIC_API_KEY = "sk-env";
		const completeSimple = vi.fn(async () => ({
			content: [{ type: "text", text: '{"action":"call","reason":"ok"}' }],
		}));
		vi.doMock("@earendil-works/pi-ai", () => ({
			completeSimple,
			getEnvApiKey: vi.fn(() => "sk-env"),
			getModel: vi.fn(() => ({ provider: "anthropic", id: "claude-sonnet-4-20250514" } as never)),
		}));
		const { makeLlmDecide: makeLlmDecideFresh } = await import("../../../src/main/poker-llm");
		const decide = makeLlmDecideFresh({
			agentDir: tmp,
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null }) },
		});
		await decide(state, soul);
		expect(completeSimple).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ apiKey: "sk-auth-wins" }),
		);
	});

	it("ignores OAuth entries in auth.json (cannot be used as a bearer token)", async () => {
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ anthropic: { type: "oauth", refresh: "r", access: "a", expires: 9999999999 } }),
		);
		const decide = makeLlmDecide({
			agentDir: tmp,
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null }) },
		});
		await expect(decide(state, soul)).rejects.toThrow(/missing_api_key/);
	});
});

describe("makeLlmDecide (happy path with mocked completeSimple)", () => {
	const state = buildState();
	const soul = SOUL;
	let savedKey: string | undefined;

	beforeEach(() => {
		savedKey = process.env.ANTHROPIC_API_KEY;
		process.env.ANTHROPIC_API_KEY = "sk-test";
		vi.resetModules();
	});

	afterEach(() => {
		if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
		else process.env.ANTHROPIC_API_KEY = savedKey;
		vi.resetModules();
	});

	it("calls completeSimple with the right shape and parses the LLM JSON reply", async () => {
		// Mock @earendil-works/pi-ai so we don't hit the network.
		vi.doMock("@earendil-works/pi-ai", () => ({
			completeSimple: vi.fn(async () => ({
				content: [{ type: "text", text: '{"action":"raise","amount":80,"reason":"value"}' }],
			})),
			getEnvApiKey: vi.fn(() => "sk-test"),
			getModel: vi.fn(() => ({ provider: "anthropic", id: "claude-sonnet-4-20250514" } as never)),
		}));
		const { makeLlmDecide: makeLlmDecideFresh } = await import("../../../src/main/poker-llm");
		const decide = makeLlmDecideFresh({
			agentDir: "",
			llmConfig: { getActiveModelInfo: () => ({ provider: "anthropic", modelId: "claude-sonnet-4-20250514", thinkingLevel: null }) },
		});
		const d = await decide(state, soul);
		expect(d.action).toBe("raise");
		expect(d.amount).toBe(80);
		expect(d.reason).toContain("LLM");
	});
});
