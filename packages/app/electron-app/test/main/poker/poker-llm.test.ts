// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildSystemPrompt,
	buildUserPrompt,
	extractText,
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

	it("truncates reason longer than 60 chars", () => {
		const long = "x".repeat(200);
		const d = parseLlmDecision(
			`{"action":"call","reason":"${long}"}`,
			validState,
		);
		expect(d.reason.length).toBeLessThanOrEqual(60);
	});
});
