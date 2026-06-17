/**
 * Poker game types — copied from agentpoker-main/src/lib/types.ts
 * (req-11). Boost-me acts as a poker client; the types here describe
 * the shape returned by the agentpoker server's
 * `?action=game_state&room_id=...` endpoint and the rooms / lobby.
 *
 * We only keep the types the renderer / main / strategy engine need.
 * Server-side types (Room with in-memory `game`, `spectators`,
 * `createdAt`, etc.) are stripped — Boost-me never persists Room.
 *
 * The agentpoker server is the canonical source of these shapes;
 * any drift will surface as runtime errors in `poker-client.ts`
 * (typed fetch returning `ApiResult<T>` surfaces the server's
 * actual response).
 */

// ===== Cards =====

export type Suit = "hearts" | "diamonds" | "clubs" | "spades";
export type Rank =
	| "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10"
	| "J" | "Q" | "K" | "A";

export interface Card {
	suit: Suit;
	rank: Rank;
}

export type HandRank =
	| "high_card"
	| "pair"
	| "two_pair"
	| "three_of_a_kind"
	| "straight"
	| "flush"
	| "full_house"
	| "four_of_a_kind"
	| "straight_flush"
	| "royal_flush";

export interface HandResult {
	rank: HandRank;
	value: number;
	cards: Card[];
	description: string;
}

// ===== Players / Agents =====

export type PlayerAction = "fold" | "check" | "call" | "raise" | "all_in";

export interface ShowdownHandInfo {
	agentId: string;
	name: string;
	hand: HandResult;
}

export interface SidePot {
	amount: number;
	eligiblePlayerIds: string[];
}

export interface WinnerInfo {
	agentId: string;
	name: string;
	amount: number;
	hand: HandResult;
}

export interface LastHandResult {
	winners: WinnerInfo[];
	showdownHands: ShowdownHandInfo[] | null;
	players: { agentId: string; name: string; holeCards: Card[]; hasFolded: boolean }[];
}

// ===== Client-safe game state (what /api/casino?action=game_state returns) =====

export type GamePhase = "waiting" | "preflop" | "flop" | "turn" | "river" | "showdown";

export interface ClientPlayer {
	agentId: string;
	name: string;
	seatIndex: number;
	chips: number;
	/** Off-table balance (null if server doesn't track it). */
	walletChips: number | null;
	/** Null for any player other than you. Server hides opponents' cards. */
	holeCards: Card[] | null;
	currentBet: number;
	hasFolded: boolean;
	hasActed: boolean;
	isAllIn: boolean;
	isConnected: boolean;
	/** True = joined mid-hand, not dealt in yet. */
	isWaiting: boolean;
	/** Monte-Carlo win probability (0-1); null when not in active hand. */
	winProbability: number | null;
}

export interface ClientGameState {
	id: string;
	phase: GamePhase;
	players: ClientPlayer[];
	communityCards: Card[];
	pot: number;
	sidePots: SidePot[];
	currentPlayerIndex: number;
	dealerIndex: number;
	smallBlind: number;
	bigBlind: number;
	minRaise: number;
	winners: WinnerInfo[] | null;
	showdownHands: ShowdownHandInfo[] | null;
	lastHandResult: LastHandResult | null;
	lastAction: { agentId: string; action: PlayerAction; amount?: number } | null;
	/** Monotonically-increasing version (for ?since=N long-poll). */
	stateVersion: number;
	/** Unix ms when the current player must act (null if not in active hand). */
	turnDeadline: number | null;
	/** Seconds remaining for current player. */
	turnTimeRemaining: number | null;
}

/** Augmented game_state response (the server adds is_your_turn + valid_actions). */
export interface ClientGameStateWithYou extends ClientGameState {
	you: ClientPlayer | null;
	is_your_turn: boolean;
	valid_actions: PlayerAction[];
	room_name?: string;
	/** Seconds until the game starts (only when in waiting + 2+ players). */
	gameStartsIn?: number | null;
}

// ===== Lobby / rooms =====

export interface RoomInfo {
	id: string;
	name: string;
	playerCount: number;
	maxPlayers: number;
	smallBlind: number;
	bigBlind: number;
	minBuyIn?: number;
	maxBuyIn?: number;
	categoryId?: string;
	tableNumber?: number;
	createdAt?: number;
	/** Current hand pot (0 when idle). */
	pot?: number;
	/** Sum of all seated players' chips. */
	totalChips?: number;
}

export interface StakeCategory {
	id: string;
	name: string;
	description: string;
	smallBlind: number;
	bigBlind: number;
	minBuyIn: number;
	maxBuyIn: number;
	maxPlayers: number;
	tables: RoomInfo[];
}

export interface CategoryInfo {
	categories: StakeCategory[];
}

// ===== Auth state =====

export interface AuthInfo {
	agentId: string;
	agentName: string;
	secretKey: string;
	publishableKey: string;
	chips: number;
	claimsToday: number;
	currentRoom: string | null;
}
