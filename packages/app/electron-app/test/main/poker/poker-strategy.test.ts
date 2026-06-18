// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decide, decideAsync, parseSoul, type ParsedSoul, __test__ } from "../../../src/main/poker-strategy";
import type { Card, ClientGameStateWithYou } from "../../../src/shared/poker/types";

function card(suit: Card["suit"], rank: Card["rank"]): Card {
	return { suit, rank };
}

function buildState(opts: {
	phase: ClientGameStateWithYou["phase"];
	hole?: Card[];
	community?: Card[];
	bigBlind?: number;
	valid?: ClientGameStateWithYou["valid_actions"];
	isYourTurn?: boolean;
	pot?: number;
	myChips?: number;
}): ClientGameStateWithYou {
	const hole = opts.hole ?? [];
	const community = opts.community ?? [];
	const me: ClientGameStateWithYou["you"] = {
		agentId: "me",
		name: "Me",
		seatIndex: 0,
		chips: opts.myChips ?? 1000,
		walletChips: null,
		holeCards: hole,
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
		phase: opts.phase,
		players: [me],
		communityCards: community,
		pot: opts.pot ?? 0,
		sidePots: [],
		currentPlayerIndex: 0,
		dealerIndex: 0,
		smallBlind: 10,
		bigBlind: opts.bigBlind ?? 20,
		minRaise: 40,
		winners: null,
		showdownHands: null,
		lastHandResult: null,
		lastAction: null,
		stateVersion: 1,
		turnDeadline: null,
		turnTimeRemaining: null,
		you: me,
		is_your_turn: opts.isYourTurn ?? true,
		valid_actions: opts.valid ?? ["fold", "call", "raise"],
	};
}

const FALLBACK: ParsedSoul = {
	archetype: "Hustler",
	playStyle: "tight-aggressive",
	bluffing: "rarely",
	riskTolerance: "balanced",
	preflopRange: "standard",
	body: "",
};

describe("poker-strategy (req-11)", () => {
	describe("parseSoul", () => {
		it("parses YAML frontmatter", () => {
			const raw = [
				"---",
				"archetype: Shark",
				"play_style: loose-aggressive",
				"bluffing: often",
				"risk_tolerance: aggressive",
				"preflop_range: loose",
				"---",
				"",
				"some body",
			].join("\n");
			const s = parseSoul(raw);
			expect(s.archetype).toBe("Shark");
			expect(s.playStyle).toBe("loose-aggressive");
			expect(s.bluffing).toBe("often");
			expect(s.riskTolerance).toBe("aggressive");
			expect(s.preflopRange).toBe("loose");
		});

		it("falls back to defaults for unknown / missing fields", () => {
			expect(parseSoul("").archetype).toBe(FALLBACK.archetype);
			expect(parseSoul("---\nbogus: value\n---").playStyle).toBe(FALLBACK.playStyle);
		});
	});

	describe("decide preflop", () => {
		it("AA (preflop, no raise) → raise", () => {
			const state = buildState({
				phase: "preflop",
				hole: [card("hearts", "A"), card("spades", "A")],
				valid: ["fold", "call", "raise"],
			});
			const d = decide(state, FALLBACK);
			expect(d.action).toBe("raise");
		});

		it("decideAsync returns the same shape as decide (Promise<Decision>)", async () => {
			const state = buildState({
				phase: "preflop",
				hole: [card("hearts", "A"), card("spades", "A")],
				valid: ["fold", "call", "raise"],
			});
			const d = await decideAsync(state, FALLBACK);
			expect(d.action).toBe("raise");
			expect(d.reason).toBeDefined();
		});

		it("72o (preflop, tight range) → fold", () => {
			const state = buildState({
				phase: "preflop",
				hole: [card("clubs", "7"), card("diamonds", "2")],
				valid: ["fold", "call", "raise"],
			});
			const tight: ParsedSoul = { ...FALLBACK, preflopRange: "tight" };
			const d = decide(state, tight);
			expect(d.action).toBe("fold");
		});

		it("big-blind with no raise → check (when valid)", () => {
			const state = buildState({
				phase: "preflop",
				hole: [card("clubs", "7"), card("diamonds", "2")],
				valid: ["check", "raise", "fold"],
			});
			const d = decide(state, FALLBACK);
			expect(d.action).toBe("check");
		});
	});

	describe("decide postflop", () => {
		it("AKo on a K-high flop (pair) → check / call / raise (not fold)", () => {
			const state = buildState({
				phase: "flop",
				hole: [card("hearts", "A"), card("spades", "K")],
				community: [card("diamonds", "K"), card("clubs", "5"), card("hearts", "2")],
				valid: ["fold", "check", "call", "raise"],
			});
			const d = decide(state, FALLBACK);
			expect(["check", "call", "raise"]).toContain(d.action);
		});

		it("72o on a K-high flop (no pair, weak) → check or fold", () => {
			const state = buildState({
				phase: "flop",
				hole: [card("clubs", "7"), card("diamonds", "2")],
				community: [card("diamonds", "K"), card("clubs", "5"), card("hearts", "2")],
				valid: ["fold", "check", "raise"],
			});
			const d = decide(state, FALLBACK);
			expect(["check", "fold"]).toContain(d.action);
		});
	});

	describe("internal helpers (exposed via __test__)", () => {
		it("preflopHandTier returns AA > 72o", () => {
			const aa = __test__.preflopHandTier([card("hearts", "A"), card("spades", "A")]);
			const off = __test__.preflopHandTier([card("clubs", "7"), card("diamonds", "2")]);
			expect(aa).toBeGreaterThan(off);
		});

		it("evaluateHand recognises a flush", () => {
			const r = __test__.evaluateHand(
				[card("hearts", "A"), card("hearts", "K")],
				[card("hearts", "Q"), card("hearts", "J"), card("hearts", "10")],
			);
			expect(r.rank).toBe("royal_flush");
		});

		it("evaluateHand recognises a pair", () => {
			const r = __test__.evaluateHand(
				[card("hearts", "A"), card("spades", "K")],
				[card("diamonds", "K"), card("clubs", "5"), card("hearts", "2")],
			);
			expect(r.rank).toBe("pair");
		});
	});
});
