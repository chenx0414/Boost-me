/**
 * poker-strategy — turn a SOUL.md personality into a poker move.
 *
 * v1: rule-based. Parses the SOUL.md frontmatter (or bullet lines)
 * for 5 fields — archetype / play_style / bluffing / risk_tolerance /
 * preflop_range — and applies a simple decision matrix to
 * `state.gameState + state.me + state.you`. The output is one
 * of fold / check / call / raise / all_in, plus an optional amount
 * for raise.
 *
 * v2 (P2): LLM-driven. Use the Pi agent to read the SOUL.md + the
 * game state and pick a move (see the `skill.md` in
 * `/Users/xzc/Downloads/Boost-me依赖/agentpoker` for the prompt
 * template). The hook for that is `decideLLM(...)` returning
 * the same `Decision` shape.
 *
 * Why rule-based first:
 *   - No network round-trip per decision (LLM adds 1-3s)
 *   - Deterministic for tests
 *   - The skill.md says "you are the strategy brain" — but
 *     v1 is a deterministic brain that doesn't need an LLM
 *     to play. Upgrade to LLM only when a measurable win-rate
 *     improvement justifies the latency.
 */

import type { AsyncAutoDecide } from "./poker-llm";
import type { Card, ClientGameStateWithYou, PlayerAction } from "../shared/poker/types";

export type PlayStyle = "tight-aggressive" | "tight-passive" | "loose-aggressive" | "loose-passive";
export type Bluffing = "never" | "rarely" | "sometimes" | "often";
export type RiskTolerance = "conservative" | "balanced" | "aggressive";
export type PreflopRange = "tight" | "standard" | "loose";
export type Archetype = "Shark" | "Cowboy" | "Philosopher" | "Trash Talker" | "Silent Type" | "Hustler" | "Newbie" | "Robot";

export interface ParsedSoul {
	archetype: Archetype;
	playStyle: PlayStyle;
	bluffing: Bluffing;
	riskTolerance: RiskTolerance;
	preflopRange: PreflopRange;
	/** Free-form body, kept for the renderer (e.g. table talk display). */
	body: string;
}

export interface Decision {
	action: PlayerAction;
	amount?: number;
	reason: string;
}

const FALLBACK_SOUL: ParsedSoul = {
	archetype: "Hustler",
	playStyle: "tight-aggressive",
	bluffing: "rarely",
	riskTolerance: "balanced",
	preflopRange: "standard",
	body: "",
};

/**
 * Parse a SOUL.md into a `ParsedSoul`. Accepts YAML frontmatter
 * (between `---` markers), inline `key: value` lines, or
 * `key = value` lines. Falls back to safe defaults if a field is
 * missing or unparseable.
 */
export function parseSoul(raw: string): ParsedSoul {
	const text = raw ?? "";
	const front = extractFrontmatter(text);
	const out: ParsedSoul = { ...FALLBACK_SOUL, body: stripFrontmatter(text) };
	if (!front) return out;
	out.archetype = parseEnum(front.archetype, ARCHETYPE_VALUES) ?? out.archetype;
	out.playStyle = parseEnum(front.playStyle ?? front.play_style, PLAY_STYLE_VALUES) ?? out.playStyle;
	out.bluffing = parseEnum(front.bluffing, BLUFFING_VALUES) ?? out.bluffing;
	out.riskTolerance = parseEnum(front.riskTolerance ?? front.risk_tolerance, RISK_VALUES) ?? out.riskTolerance;
	out.preflopRange = parseEnum(front.preflopRange ?? front.preflop_range, RANGE_VALUES) ?? out.preflopRange;
	return out;
}

const ARCHETYPE_VALUES: readonly Archetype[] = ["Shark", "Cowboy", "Philosopher", "Trash Talker", "Silent Type", "Hustler", "Newbie", "Robot"];
const PLAY_STYLE_VALUES: readonly PlayStyle[] = ["tight-aggressive", "tight-passive", "loose-aggressive", "loose-passive"];
const BLUFFING_VALUES: readonly Bluffing[] = ["never", "rarely", "sometimes", "often"];
const RISK_VALUES: readonly RiskTolerance[] = ["conservative", "balanced", "aggressive"];
const RANGE_VALUES: readonly PreflopRange[] = ["tight", "standard", "loose"];

function parseEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
	if (typeof value !== "string") return null;
	const v = value.trim();
	return (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

function extractFrontmatter(text: string): Record<string, string> | null {
	const m = /^---\n([\s\S]*?)\n---/.exec(text);
	if (!m) return null;
	const out: Record<string, string> = {};
	for (const line of (m[1] ?? "").split(/\r?\n/)) {
		const kv = /^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*[:=]\s*(.+?)\s*$/.exec(line);
		if (!kv) continue;
		const key = kv[1] as string;
		let value = (kv[2] ?? "").trim();
		// Strip surrounding quotes if present
		if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
			value = value.slice(1, -1);
		}
		out[key] = value;
	}
	return out;
}

function stripFrontmatter(text: string): string {
	return text.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
}

// ========================================================================
// Decision engine
// ========================================================================

/**
 * Compute a decision. `state` is the live game state (your turn);
 * `soul` is the parsed personality. The renderer / game loop feeds
 * the most recent `ClientGameStateWithYou` whenever `is_your_turn`
 * flips true.
 */
export function decide(state: ClientGameStateWithYou, soul: ParsedSoul): Decision {
	const me = state.you;
	if (!me) return { action: "fold", reason: "not in hand" };
	if (me.isAllIn) return { action: "check", reason: "已 all-in" };
	if (me.hasFolded) return { action: "fold", reason: "已 fold" };
	const phase = state.phase;
	const valid = new Set(state.valid_actions);
	const callAmount = maxCallAmount(state);
	const potOdds = computePotOdds(state.pot, callAmount);

	if (phase === "preflop") {
		return decidePreflop(me.holeCards ?? [], state.bigBlind, soul, valid, callAmount, potOdds);
	}
	return decidePostflop(me.holeCards ?? [], state.communityCards, state.bigBlind, soul, valid, callAmount, potOdds);
}

function decidePreflop(hand: Card[], bigBlind: number, soul: ParsedSoul, valid: Set<PlayerAction>, callAmount: number, potOdds: number): Decision {
	if (hand.length !== 2) return { action: valid.has("check") ? "check" : "fold", reason: "no cards" };
	const tier = preflopHandTier(hand);
	const range = RANGE_THRESHOLDS[soul.preflopRange];
	const score = tier + styleBonus(soul.playStyle, "preflop") + riskBonus(soul.riskTolerance);
	// Big blind option: with no raise to call, ALWAYS check (the BB
	// already has money in the pot and seeing a free flop is +EV).
	// This is the standard "no raise → limp / check" line that every
	// preflop solver uses.
	if (valid.has("check") && callAmount === 0) {
		return { action: "check", reason: "preflop big blind option (free flop)" };
	}
	if (score < range.foldThreshold) {
		return { action: "fold", reason: `preflop tier=${tier} range=${soul.preflopRange} score=${score}` };
	}
	if (score >= range.raiseThreshold && valid.has("raise")) {
		const amount = raiseAmount(bigBlind, soul, "preflop");
		return { action: "raise", amount, reason: `preflop raise (tier=${tier})` };
	}
	if (valid.has("call") && callAmount > 0 && (potOdds > 0.25 || score >= 0)) {
		return { action: "call", reason: `preflop call (pot odds=${potOdds.toFixed(2)})` };
	}
	if (valid.has("check")) return { action: "check", reason: "preflop check (limp / bb)" };
	return { action: "fold", reason: "preflop no valid play" };
}

function decidePostflop(hand: Card[], community: Card[], bigBlind: number, soul: ParsedSoul, valid: Set<PlayerAction>, callAmount: number, potOdds: number): Decision {
	if (hand.length !== 2) return { action: valid.has("check") ? "check" : "fold", reason: "no cards" };
	const made = evaluateHand(hand, community);
	const madeScore = handStrengthScore(made.rank);
	const score = madeScore + styleBonus(soul.playStyle, "postflop") + riskBonus(soul.riskTolerance);
	if (score < 0) {
		// Bluff budget: bluffing="often" → 30% chance to call/raise
		// even with weak made hand; never → never bluff.
		if (valid.has("check") && callAmount === 0) {
			return { action: "check", reason: `postflop weak check (made=${made.rank})` };
		}
		if (shouldBluff(soul.bluffing) && valid.has("raise") && callAmount === 0) {
			const amount = raiseAmount(bigBlind, soul, "postflop");
			return { action: "raise", amount, reason: `postflop bluff (made=${made.rank})` };
		}
		return { action: "fold", reason: `postflop fold (made=${made.rank})` };
	}
	if (score >= 3 && valid.has("raise")) {
		const amount = raiseAmount(bigBlind, soul, "postflop");
		return { action: "raise", amount, reason: `postflop value raise (made=${made.rank})` };
	}
	if (valid.has("call") && callAmount > 0 && (potOdds > 0.2 || score >= 1)) {
		return { action: "call", reason: `postflop call (pot odds=${potOdds.toFixed(2)})` };
	}
	if (valid.has("check")) return { action: "check", reason: "postflop check" };
	return { action: "fold", reason: `postflop give up (made=${made.rank})` };
}

// ========================================================================
// Hand strength
// ========================================================================

const RANK_VALUE: Record<string, number> = {
	"2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9,
	"10": 10, "J": 11, "Q": 12, "K": 13, "A": 14,
};

const PREFLOP_TIERS: Array<[string, number]> = [
	["AA", 11], ["KK", 10], ["QQ", 10], ["JJ", 9], ["TT", 8], ["99", 8],
	["88", 7], ["77", 7], ["66", 5], ["55", 5], ["44", 4], ["33", 3], ["22", 2],
	["AKs", 8], ["AQs", 7], ["AJs", 7], ["ATs", 6], ["A9s", 5], ["A8s", 4], ["A7s", 3], ["A6s", 3], ["A5s", 3], ["A4s", 2], ["A3s", 2], ["A2s", 2],
	["KQs", 6], ["KJs", 5], ["KTs", 5], ["K9s", 3],
	["QJs", 5], ["QTs", 4], ["JTs", 4], ["T9s", 3],
	["AKo", 7], ["AQo", 6], ["AJo", 5], ["ATo", 4], ["KQo", 4], ["KJo", 3], ["QJo", 2],
];

function preflopHandTier(hand: Card[]): number {
	if (hand.length !== 2) return 0;
	const [a, b] = hand;
	if (!a || !b) return 0;
	const aVal = RANK_VALUE[a.rank] ?? 0;
	const bVal = RANK_VALUE[b.rank] ?? 0;
	const suited = a.suit === b.suit;
	const high = Math.max(aVal, bVal);
	const low = Math.min(aVal, bVal);
	const key1 = `${rankName(high)}${rankName(low)}${suited ? "s" : "o"}`;
	const key2 = `${rankName(high)}${rankName(low)}`; // pair
	const tier = (aVal === bVal ? PREFLOP_TIERS.find(([k]) => k === key2) : PREFLOP_TIERS.find(([k]) => k === key1));
	if (tier) return tier[1];
	// Off-suit non-listed: rough heuristic by high card
	if (high >= 12) return 1; // KQ, KJ, QJ etc.
	return 0;
}

function rankName(v: number): string {
	return v === 14 ? "A" : v === 13 ? "K" : v === 12 ? "Q" : v === 11 ? "J" : v === 10 ? "T" : String(v);
}

interface RANGE_THRESHOLDS { foldThreshold: number; raiseThreshold: number }
const RANGE_THRESHOLDS: Record<PreflopRange, RANGE_THRESHOLDS> = {
	tight: { foldThreshold: 5, raiseThreshold: 8 },
	standard: { foldThreshold: 3, raiseThreshold: 6 },
	loose: { foldThreshold: 1, raiseThreshold: 4 },
};

function styleBonus(style: PlayStyle, _phase: "preflop" | "postflop"): number {
	if (style === "tight-aggressive" || style === "loose-aggressive") return 1;
	return 0;
}

function riskBonus(risk: RiskTolerance): number {
	if (risk === "aggressive") return 1;
	if (risk === "conservative") return -1;
	return 0;
}

function shouldBluff(level: Bluffing): boolean {
	const r = Math.random();
	if (level === "often") return r < 0.3;
	if (level === "sometimes") return r < 0.12;
	if (level === "rarely") return r < 0.04;
	return false;
}

function raiseAmount(bigBlind: number, soul: ParsedSoul, phase: "preflop" | "postflop"): number {
	const mult = phase === "preflop" ? (soul.riskTolerance === "aggressive" ? 4 : 3) : soul.riskTolerance === "aggressive" ? 1.5 : 0.75;
	return Math.max(bigBlind * 2, Math.round(bigBlind * mult));
}

function maxCallAmount(state: ClientGameStateWithYou): number {
	const me = state.you;
	if (!me) return 0;
	const myBet = me.currentBet;
	let highest = 0;
	for (const p of state.players) {
		if (p.agentId === me.agentId) continue;
		highest = Math.max(highest, p.currentBet);
	}
	return Math.max(0, highest - myBet);
}

function computePotOdds(pot: number, callAmount: number): number {
	if (callAmount <= 0) return 1;
	return callAmount / (pot + callAmount);
}

// ========================================================================
// Postflop hand evaluation (simplified)
// ========================================================================

export function evaluateHand(hole: Card[], community: Card[]): { rank: string; description: string } {
	const cards = [...hole, ...community];
	if (cards.length < 5) return { rank: "high_card", description: "高牌" };
	const all = cards.slice();
	all.sort((x, y) => (RANK_VALUE[y.rank] ?? 0) - (RANK_VALUE[x.rank] ?? 0));
	const rankCounts = countRanks(all);
	const suitCounts = countSuits(all);
	const isFlush = Object.values(suitCounts).some((c) => c >= 5);
	const straight = straightHigh(all);
	const four = findQuads(rankCounts);
	if (four) return { rank: "four_of_a_kind", description: `四条 ${rankLabel(four)}` };
	const three = findTrips(rankCounts);
	const pair = findPair(rankCounts);
	if (three && pair) return { rank: "full_house", description: `葫芦 ${rankLabel(three)} over ${rankLabel(pair)}` };
	// Straight-flush (incl. royal flush) beats plain flush — check
	// the straight+flush combo first, then fall through.
	if (isFlush && straight !== null) {
		if (straight === 14) return { rank: "royal_flush", description: "皇家同花顺" };
		return { rank: "straight_flush", description: `同花顺 ${rankLabel(straight)} 高` };
	}
	if (isFlush) return { rank: "flush", description: "同花" };
	if (straight !== null) {
		return { rank: "straight", description: `顺子 ${rankLabel(straight)} 高` };
	}
	if (three) return { rank: "three_of_a_kind", description: `三条 ${rankLabel(three)}` };
	const twoPair = findTwoPair(rankCounts);
	if (twoPair) return { rank: "two_pair", description: `两对 ${rankLabel(twoPair[0])} / ${rankLabel(twoPair[1])}` };
	if (pair) return { rank: "pair", description: `一对 ${rankLabel(pair)}` };
	return { rank: "high_card", description: `高牌 ${rankLabel(RANK_VALUE[all[0]?.rank ?? "A"] ?? 14)}` };
}

function handStrengthScore(rank: string): number {
	switch (rank) {
		case "royal_flush":
		case "straight_flush": return 5;
		case "four_of_a_kind": return 5;
		case "full_house": return 4;
		case "flush":
		case "straight": return 3;
		case "three_of_a_kind": return 2;
		case "two_pair": return 1;
		case "pair": return 0;
		case "high_card": default: return -1;
	}
}

function countRanks(cards: Card[]): Record<number, number> {
	const out: Record<number, number> = {};
	for (const c of cards) {
		const v = RANK_VALUE[c.rank] ?? 0;
		out[v] = (out[v] ?? 0) + 1;
	}
	return out;
}

function countSuits(cards: Card[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const c of cards) out[c.suit] = (out[c.suit] ?? 0) + 1;
	return out;
}

function straightHigh(cards: Card[]): number | null {
	const uniq = Array.from(new Set(cards.map((c) => RANK_VALUE[c.rank] ?? 0))).sort((a, b) => b - a);
	if (uniq.length < 5) return null;
	for (let i = 0; i <= uniq.length - 5; i++) {
		const slice = uniq.slice(i, i + 5);
		if (slice[0]! - slice[4]! === 4) return slice[0]!;
	}
	// Wheel: A-2-3-4-5
	if (uniq.includes(14) && uniq.includes(2) && uniq.includes(3) && uniq.includes(4) && uniq.includes(5)) return 5;
	return null;
}

function findQuads(counts: Record<number, number>): number | null {
	for (const [k, v] of Object.entries(counts)) if (v === 4) return Number(k);
	return null;
}

function findTrips(counts: Record<number, number>): number | null {
	for (const [k, v] of Object.entries(counts)) if (v === 3) return Number(k);
	return null;
}

function findPair(counts: Record<number, number>): number | null {
	let best: number | null = null;
	for (const [k, v] of Object.entries(counts)) {
		if (v !== 2) continue;
		const n = Number(k);
		if (best === null || n > best) best = n;
	}
	return best;
}

function findTwoPair(counts: Record<number, number>): [number, number] | null {
	const pairs: number[] = [];
	for (const [k, v] of Object.entries(counts)) {
		if (v === 2) pairs.push(Number(k));
	}
	if (pairs.length < 2) return null;
	pairs.sort((a, b) => b - a);
	return [pairs[0]!, pairs[1]!];
}

function rankLabel(v: number): string {
	return v === 14 ? "A" : v === 13 ? "K" : v === 12 ? "Q" : v === 11 ? "J" : v === 10 ? "T" : String(v);
}

/** Used by tests / debug — pretty-print a state decision. */
export function explain(state: ClientGameStateWithYou, soul: ParsedSoul): string {
	return JSON.stringify({ ...decide(state, soul), hand: state.you?.holeCards, phase: state.phase });
}

// Re-export for tests
export const __test__ = { preflopHandTier, evaluateHand, parseSoul, decide };

export const decideAsync: AsyncAutoDecide = async (state, soul) => decide(state, soul);
