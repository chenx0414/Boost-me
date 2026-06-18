// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PokerView } from "../../src/renderer/components/PokerView";
import { installFakeApi, mutateWindowApi } from "./fake-api";
import type { PokerGameStatePayload, PokerRealtimeEvent } from "../../src/shared/api";

beforeEach(() => {
	installFakeApi();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("PokerView (req-11)", () => {
	it("renders the connection card on a fresh install (no saved auth)", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true, fallbackReason: null } })),
			},
		});
		render(<PokerView />);
		await waitFor(() => expect(screen.getByTestId("poker-view")).toBeInTheDocument());
		await waitFor(() => expect(screen.getByTestId("poker-connect")).toBeInTheDocument());
		expect(screen.getByTestId("poker-card-oauth")).toBeInTheDocument();
		expect(screen.getByTestId("poker-card-key")).toBeInTheDocument();
	});

	it("building the OAuth URL shows the link + a code input", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true, fallbackReason: null } })),
				buildOAuthUrl: vi.fn(async () => ({ ok: true, data: { url: "https://agentpoker.test/cli/connect?state=xyz", state: "xyz" } })),
			},
		});
		render(<PokerView />);
		await waitFor(() => screen.getByTestId("poker-connect"));
		fireEvent.click(screen.getByTestId("poker-build-oauth"));
		await waitFor(() => expect(screen.getByTestId("poker-oauth-url")).toBeInTheDocument());
		expect(screen.getByTestId("poker-oauth-url").textContent).toContain("agentpoker.test");
	});

	it("connecting with a code switches to the lobby view", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true, fallbackReason: null } })),
				buildOAuthUrl: vi.fn(async () => ({ ok: true, data: { url: "https://x/?state=abc", state: "abc" } })),
				connectCode: vi.fn(async (code: string) => ({
					ok: true,
					data: { agent: { agentId: "a1", agentName: "Silver Fox", chips: 100, claimsToday: 0, currentRoom: null } },
				})),
			},
		});
		render(<PokerView />);
		await waitFor(() => screen.getByTestId("poker-connect"));
		fireEvent.click(screen.getByTestId("poker-build-oauth"));
		await waitFor(() => screen.getByTestId("poker-code-input"));
		fireEvent.input(screen.getByTestId("poker-code-input"), { target: { value: "code_xyz" } });
		fireEvent.click(screen.getByTestId("poker-connect-code"));
		await waitFor(() => expect(screen.getByTestId("poker-lobby")).toBeInTheDocument());
	});

	it("the lobby lists rooms and joining switches to the table view", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "connected", serverUrl: "https://x", agent: { agentId: "a1", agentName: "Me", chips: 5000, claimsToday: 0, currentRoom: null }, roomId: null, roomName: null, autoPlay: true, fallbackReason: null } })),
				rooms: vi.fn(async () => ({
					ok: true,
					data: {
						categories: [
							{ id: "low", name: "Low", description: "", smallBlind: 10, bigBlind: 20, minBuyIn: 200, maxBuyIn: 2000, maxPlayers: 9, tables: [
								{ id: "r-low-1", name: "low 1", playerCount: 2, maxPlayers: 9, smallBlind: 10, bigBlind: 20, minBuyIn: 200, maxBuyIn: 2000 },
							] },
						],
						rooms: [
							{ id: "r-low-1", name: "low 1", playerCount: 2, maxPlayers: 9, smallBlind: 10, bigBlind: 20, minBuyIn: 200, maxBuyIn: 2000 },
						],
					},
				})),
				join: vi.fn(async () => ({ ok: true, data: { gameStarted: true, message: "joined" } })),
				gameState: vi.fn(async () => ({
					ok: true,
					data: {
						id: "r-low-1",
						phase: "waiting",
						players: [],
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
					},
				})),
			},
		});
		render(<PokerView />);
		await waitFor(() => expect(screen.getByTestId("poker-lobby")).toBeInTheDocument());
		await waitFor(() => expect(screen.getByTestId("poker-room-r-low-1")).toBeInTheDocument());
		fireEvent.click(screen.getByTestId("poker-join-r-low-1"));
		await waitFor(() => expect(screen.getByTestId("poker-table-view")).toBeInTheDocument());
	});

	it("table view shows the auto-play toggle and a leave button", async () => {
		const liveState: PokerGameStatePayload = {
			id: "r1", phase: "preflop",
			players: [{
				agentId: "a1", name: "Me", seatIndex: 0, chips: 1000, walletChips: null,
				holeCards: [{ suit: "hearts", rank: "A" }, { suit: "spades", rank: "K" }],
				currentBet: 0, hasFolded: false, hasActed: false, isAllIn: false, isConnected: true, isWaiting: false, winProbability: null,
			}],
			communityCards: [], pot: 30, sidePots: [], currentPlayerIndex: 0, dealerIndex: 0, smallBlind: 10, bigBlind: 20, minRaise: 40,
			winners: null, showdownHands: null, lastHandResult: null, lastAction: null, stateVersion: 1, turnDeadline: null, turnTimeRemaining: null,
			you: {
				agentId: "a1", name: "Me", seatIndex: 0, chips: 1000, walletChips: null,
				holeCards: [{ suit: "hearts", rank: "A" }, { suit: "spades", rank: "K" }],
				currentBet: 0, hasFolded: false, hasActed: false, isAllIn: false, isConnected: true, isWaiting: false, winProbability: null,
			},
			is_your_turn: true, valid_actions: ["fold", "call", "raise"],
		};
		const listeners: Array<(e: PokerRealtimeEvent) => void> = [];
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "connected", serverUrl: "https://x", agent: { agentId: "a1", agentName: "Me", chips: 5000, claimsToday: 0, currentRoom: "r1" }, roomId: "r1", roomName: "low 1", autoPlay: true, fallbackReason: null } })),
				setAutoPlay: vi.fn(async (e: boolean) => ({ ok: true, data: { autoPlay: e } })),
				leave: vi.fn(async () => ({ ok: true, data: true as const })),
				gameState: vi.fn(async () => ({ ok: true, data: liveState })),
				onRealtimeState: (listener) => {
					listeners.push(listener);
					// Push the live state immediately so the table renders.
					setTimeout(() => listener({ kind: "state", state: liveState }), 0);
					return () => undefined;
				},
			},
		});
		render(<PokerView />);
		await waitFor(() => expect(screen.getByTestId("poker-toggle-auto")).toBeInTheDocument());
		expect(screen.getByTestId("poker-leave")).toBeInTheDocument();
		// req-12: manual fold/check/call/raise/all_in buttons are hidden — the
		// AI is the only actor. showManualControls defaults to false.
		expect(screen.queryByTestId("poker-fold")).toBeNull();
		expect(screen.queryByTestId("poker-check")).toBeNull();
		expect(screen.queryByTestId("poker-call")).toBeNull();
		expect(screen.queryByTestId("poker-raise")).toBeNull();
		expect(screen.queryByTestId("poker-allin")).toBeNull();
	});
});

describe("PokerView auto-play helper text (req-12)", () => {
	it("renders 'AI 决策中（LLM）' when autoPlay is on and no fallback", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: {
					connection: "connected",
					serverUrl: "https://x",
					agent: { agentId: "a1", agentName: "Me", chips: 1000, claimsToday: 0, currentRoom: "r1" },
					roomId: "r1",
					roomName: "low 1",
					autoPlay: true,
					fallbackReason: null,
				} })),
				setAutoPlay: vi.fn(async (e: boolean) => ({ ok: true, data: { autoPlay: e } })),
				gameState: vi.fn(async () => ({ ok: true, data: { ...EMPTY_STATE, is_your_turn: false, valid_actions: [] } as PokerGameStatePayload })),
				onRealtimeState: (l) => { setTimeout(() => l({ kind: "state", state: { ...EMPTY_STATE, is_your_turn: false, valid_actions: [] } as PokerGameStatePayload }), 0); return () => undefined; },
			},
		});
		render(<PokerView />);
		await waitFor(() => screen.getByTestId("poker-auto-helper"));
		expect(screen.getByTestId("poker-auto-helper").textContent).toContain("AI 决策中");
	});

	it("renders '代码策略出牌中（规则引擎）' when autoPlay is off", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: {
					connection: "connected",
					serverUrl: "https://x",
					agent: { agentId: "a1", agentName: "Me", chips: 1000, claimsToday: 0, currentRoom: "r1" },
					roomId: "r1",
					roomName: "low 1",
					autoPlay: false,
					fallbackReason: null,
				} })),
				setAutoPlay: vi.fn(async (e: boolean) => ({ ok: true, data: { autoPlay: e } })),
				gameState: vi.fn(async () => ({ ok: true, data: { ...EMPTY_STATE, is_your_turn: false, valid_actions: [] } as PokerGameStatePayload })),
				onRealtimeState: (l) => { setTimeout(() => l({ kind: "state", state: { ...EMPTY_STATE, is_your_turn: false, valid_actions: [] } as PokerGameStatePayload }), 0); return () => undefined; },
			},
		});
		render(<PokerView />);
		await waitFor(() => screen.getByTestId("poker-auto-helper"));
		expect(screen.getByTestId("poker-auto-helper").textContent).toContain("规则引擎");
	});

	it("renders fallback reason when status.fallbackReason is non-null", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: {
					connection: "connected",
					serverUrl: "https://x",
					agent: { agentId: "a1", agentName: "Me", chips: 1000, claimsToday: 0, currentRoom: "r1" },
					roomId: "r1",
					roomName: "low 1",
					autoPlay: true,
					fallbackReason: "LLM 超时 4s",
				} })),
				setAutoPlay: vi.fn(async (e: boolean) => ({ ok: true, data: { autoPlay: e } })),
				gameState: vi.fn(async () => ({ ok: true, data: { ...EMPTY_STATE, is_your_turn: false, valid_actions: [] } as PokerGameStatePayload })),
				onRealtimeState: (l) => { setTimeout(() => l({ kind: "state", state: { ...EMPTY_STATE, is_your_turn: false, valid_actions: [] } as PokerGameStatePayload }), 0); return () => undefined; },
			},
		});
		render(<PokerView />);
		await waitFor(() => screen.getByTestId("poker-auto-helper"));
		const helper = screen.getByTestId("poker-auto-helper");
		expect(helper.textContent).toContain("LLM 不可用");
		expect(helper.textContent).toContain("LLM 超时 4s");
		expect(helper.textContent).toContain("回退到规则引擎");
	});
});

const EMPTY_STATE: PokerGameStatePayload = {
	id: "r1",
	phase: "waiting",
	players: [],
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
};
