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
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true } })),
			},
		});
		render(<PokerView />);
		await waitFor(() => expect(screen.getByTestId("poker-view")).toBeInTheDocument());
		await waitFor(() => expect(screen.getByTestId("poker-connect")).toBeInTheDocument());
		expect(screen.getByTestId("poker-card-oauth")).toBeInTheDocument();
		expect(screen.getByTestId("poker-card-key")).toBeInTheDocument();
	});

	it("clicking the OAuth button opens the startOAuth URL in a new tab", async () => {
		const startOAuth = vi.fn(async () => ({
			ok: true,
			data: { url: "https://agentpoker.test/cli/connect?port=54321&state=xyz", state: "xyz" },
		}));
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true } })),
				startOAuth,
			},
		});
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		render(<PokerView />);
		await waitFor(() => screen.getByTestId("poker-connect"));
		fireEvent.click(screen.getByTestId("poker-start-oauth"));
		await waitFor(() => expect(startOAuth).toHaveBeenCalled());
		await waitFor(() =>
			expect(openSpy).toHaveBeenCalledWith(
				"https://agentpoker.test/cli/connect?port=54321&state=xyz",
				"_blank",
				"noopener",
			),
		);
		openSpy.mockRestore();
	});

	it("OAuth callback success (status event with connection=connected) switches to the lobby view", async () => {
		const listeners: Array<(e: PokerRealtimeEvent) => void> = [];
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true } })),
				startOAuth: vi.fn(async () => ({ ok: true, data: { url: "https://x/?state=abc", state: "abc" } })),
				onRealtimeState: (listener) => {
					listeners.push(listener);
					return () => undefined;
				},
			},
		});
		render(<PokerView />);
		await waitFor(() => screen.getByTestId("poker-connect"));
		fireEvent.click(screen.getByTestId("poker-start-oauth"));
		// Simulate the main process receiving the OAuth callback and
		// pushing a status event with connection="connected".
		const [listener] = listeners;
		expect(listener).toBeDefined();
		listener({
			kind: "status",
			status: { connection: "connected", serverUrl: "https://x", agent: { agentId: "a1", agentName: "Silver Fox", chips: 100, claimsToday: 0, currentRoom: null }, roomId: null, roomName: null, autoPlay: true },
		});
		await waitFor(() => expect(screen.getByTestId("poker-lobby")).toBeInTheDocument());
	});

	it("the lobby lists rooms and joining switches to the table view", async () => {
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "connected", serverUrl: "https://x", agent: { agentId: "a1", agentName: "Me", chips: 5000, claimsToday: 0, currentRoom: null }, roomId: null, roomName: null, autoPlay: true } })),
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
				status: vi.fn(async () => ({ ok: true, data: { connection: "connected", serverUrl: "https://x", agent: { agentId: "a1", agentName: "Me", chips: 5000, claimsToday: 0, currentRoom: "r1" }, roomId: "r1", roomName: "low 1", autoPlay: true } })),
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

describe("PokerView ConnectionCard OAuth", () => {
	it("startOAuth button calls startOAuth and opens the returned URL in a new tab", async () => {
		const startOAuth = vi.fn(async () => ({
			ok: true,
			data: { url: "https://api.example.com/cli/connect?port=54321&state=cli_abc", state: "cli_abc" },
		}));
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true } })),
				startOAuth,
			},
		});
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		render(<PokerView />);
		const btn = await screen.findByTestId("poker-start-oauth");
		fireEvent.click(btn);
		await waitFor(() => expect(startOAuth).toHaveBeenCalled());
		await waitFor(() =>
			expect(openSpy).toHaveBeenCalledWith(
				"https://api.example.com/cli/connect?port=54321&state=cli_abc",
				"_blank",
				"noopener",
			),
		);
		openSpy.mockRestore();
	});

	it("oauth_error event with reason=timeout shows error banner and resets the button", async () => {
		const listeners: Array<(e: PokerRealtimeEvent) => void> = [];
		mutateWindowApi({
			poker: {
				status: vi.fn(async () => ({ ok: true, data: { connection: "disconnected", serverUrl: "https://x", agent: null, roomId: null, roomName: null, autoPlay: true } })),
				startOAuth: vi.fn(async () => ({ ok: true, data: { url: "https://x/cli/connect?state=cli_wait", state: "cli_wait" } })),
				onRealtimeState: (listener) => {
					listeners.push(listener);
					return () => undefined;
				},
			},
		});
		render(<PokerView />);
		const btn = await screen.findByTestId("poker-start-oauth");
		// Click the button so the view enters the "waiting" UI. The
		// waiting UI shows the cancel button; we then fire an oauth_error
		// to verify the button is reset to the initial label.
		fireEvent.click(btn);
		await waitFor(() => expect(screen.getByTestId("poker-oauth-waiting")).toBeInTheDocument());
		// Now fire the error from main.
		const [listener] = listeners;
		expect(listener).toBeDefined();
		listener({ kind: "oauth_error", reason: "timeout", message: "OAuth 登录超时（180s）" });
		const banner = await screen.findByTestId("poker-error");
		expect(banner.textContent).toContain("超时");
		// button is back to initial label
		const reset = screen.getByTestId("poker-start-oauth");
		expect(reset.textContent).toMatch(/用浏览器登录/);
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
