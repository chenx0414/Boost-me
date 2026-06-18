// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { PokerClient, type ApiResult } from "../../../src/main/poker-client";
import type { ClientGameStateWithYou } from "../../../src/shared/poker/types";

const BASE = "https://agentpoker.test";
const TOKEN = "sk_test_123";

function jsonResponse(body: unknown, init: { status?: number } = {}): Response {
	return new Response(JSON.stringify(body), {
		status: init.status ?? 200,
		headers: { "Content-Type": "application/json" },
	});
}

function makeFetch(impl: (url: string, init: RequestInit) => Promise<Response> | Response): typeof fetch {
	return (async (url: unknown, init: unknown) => impl(String(url), (init ?? {}) as RequestInit)) as unknown as typeof fetch;
}

describe("PokerClient (req-11)", () => {
	const realFetch = globalThis.fetch;
	let lastRequest: { url: string; init: RequestInit } | null = null;

	beforeEach(() => {
		lastRequest = null;
	});

	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	it("defaults serverUrl to AGENTPOKER_APP env or https://autoptc.sohuno.com", () => {
		const c1 = new PokerClient();
		expect(c1.getServerUrl()).toBe("https://autoptc.sohuno.com");
		const c2 = new PokerClient({ serverUrl: BASE });
		expect(c2.getServerUrl()).toBe(BASE);
	});

	it("adoptSecretKey rejects a non-sk_ string", async () => {
		const c = new PokerClient({ serverUrl: BASE });
		const r: ApiResult<unknown> = await c.adoptSecretKey("pk_oops");
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toMatch(/sk_/);
	});

	it("exchangeOAuthCode returns AuthInfo on 200 + success body", async () => {
		globalThis.fetch = makeFetch(async (url, init) => {
			lastRequest = { url, init };
			return jsonResponse({
				success: true,
				agent_id: "agent_42",
				name: "Silver Fox",
				secretKey: TOKEN,
				publishableKey: "pk_42",
			});
		});
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.exchangeOAuthCode("code_xyz");
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.data.agentId).toBe("agent_42");
			expect(r.data.secretKey).toBe(TOKEN);
		}
		expect(lastRequest?.url).toBe(`${BASE}/api/casino`);
		expect(JSON.parse(String(lastRequest?.init.body)).action).toBe("cli_exchange");
	});

	it("exchangeOAuthCode returns err envelope when success is false", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: false, error: "bad code" }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.exchangeOAuthCode("code_xyz");
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("bad code");
	});

	it("play posts to /api/casino with action=play and amount only when finite", async () => {
		globalThis.fetch = makeFetch(async (url, init) => {
			lastRequest = { url, init };
			return jsonResponse({ success: true, message: "ok" });
		});
		const c = new PokerClient({ serverUrl: BASE });
		const r1 = await c.play(TOKEN, "room_a", "raise", 1000);
		expect(r1.ok).toBe(true);
		expect(JSON.parse(String(lastRequest?.init.body))).toEqual({ action: "play", room_id: "room_a", move: "raise", amount: 1000 });

		const r2 = await c.play(TOKEN, "room_a", "check");
		expect(r2.ok).toBe(true);
		const body = JSON.parse(String(lastRequest?.init.body));
		expect(body.action).toBe("play");
		expect(body.move).toBe("check");
		expect(Object.keys(body)).not.toContain("amount");
	});

	it("HTTP 4xx surfaces the server's `error` field", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ error: "rate limit" }, { status: 429 }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.claim(TOKEN);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("rate limit");
	});

	it("network error surfaces as err envelope (no throw)", async () => {
		globalThis.fetch = makeFetch(async () => {
			throw new Error("ECONNREFUSED");
		});
		const c = new PokerClient({ serverUrl: BASE, timeoutMs: 50 });
		const r = await c.claim(TOKEN);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toMatch(/ECONNREFUSED/);
	});

	it("gameState strips is_your_turn into ClientGameStateWithYou", async () => {
		const state: Partial<ClientGameStateWithYou> = {
			id: "r1",
			phase: "preflop",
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
			is_your_turn: true,
			valid_actions: ["fold", "call", "raise"],
		};
		globalThis.fetch = makeFetch(async () => jsonResponse(state));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.gameState(TOKEN, "r1");
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.data.is_your_turn).toBe(true);
			expect(r.data.valid_actions).toEqual(["fold", "call", "raise"]);
		}
	});

	it("buildOAuthUrl encodes state", () => {
		const c = new PokerClient({ serverUrl: BASE });
		const url = c.buildOAuthUrl("abc/123");
		expect(url).toBe(`${BASE}/cli/connect?state=abc%2F123`);
	});

	it("buildOAuthUrl includes port= when port is supplied (req-OAuth-loopback)", () => {
		const c = new PokerClient({ serverUrl: BASE });
		const url = c.buildOAuthUrl("cli_abc", 54321);
		expect(url).toContain("/cli/connect?");
		expect(url).toContain("port=54321");
		expect(url).toContain("state=cli_abc");
	});

	it("buildOAuthUrl still works without port (backward compat)", () => {
		const c = new PokerClient({ serverUrl: BASE });
		const url = c.buildOAuthUrl("cli_abc");
		expect(url).toContain("state=cli_abc");
		expect(url).not.toContain("port=");
	});

	it("exchangeOAuthCode returns err envelope when response is missing required keys", async () => {
		// Server returned 200 + JSON but the body lacks `success` /
		// `secretKey` / `agent_id` — must surface a clear error rather
		// than throw or return junk auth.
		globalThis.fetch = makeFetch(async () => jsonResponse({ error: "nope" }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.exchangeOAuthCode("code_xyz");
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toMatch(/missing keys/);
	});

	it("adoptSecretKey returns AuthInfo on 200 + me body", async () => {
		globalThis.fetch = makeFetch(async () =>
			jsonResponse({
				agent_id: "agent_42",
				name: "Silver Fox",
				publishable_key: "pk_pub",
				chips: 2500,
				claims_today: 1,
				current_room: "r1",
			}),
		);
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.adoptSecretKey(TOKEN);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.data.agentId).toBe("agent_42");
			expect(r.data.agentName).toBe("Silver Fox");
			expect(r.data.chips).toBe(2500);
			expect(r.data.claimsToday).toBe(1);
			expect(r.data.currentRoom).toBe("r1");
			expect(r.data.publishableKey).toBe("pk_pub");
		}
	});

	it("adoptSecretKey returns err envelope when me response lacks agent_id", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ name: "NoId" }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.adoptSecretKey(TOKEN);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toMatch(/agent_id/);
	});

	it("claim returns mapped claim result on 200", async () => {
		globalThis.fetch = makeFetch(async () =>
			jsonResponse({
				chips: 5000,
				claims_today: 3,
				last_claim_date: "2026-06-18",
				message: "ok",
			}),
		);
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.claim(TOKEN);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.data.chips).toBe(5000);
			expect(r.data.claimsToday).toBe(3);
			expect(r.data.lastClaimDate).toBe("2026-06-18");
		}
	});

	it("listRooms flattens categories' tables into rooms", async () => {
		globalThis.fetch = makeFetch(async () =>
			jsonResponse({
				categories: [
					{
						id: "low",
						name: "Low",
						description: "",
						smallBlind: 10,
						bigBlind: 20,
						minBuyIn: 200,
						maxBuyIn: 2000,
						maxPlayers: 9,
						tables: [
							{ id: "r-low-1", name: "low 1", playerCount: 2, maxPlayers: 9, smallBlind: 10, bigBlind: 20, minBuyIn: 200, maxBuyIn: 2000 },
						],
					},
					{
						id: "mid",
						name: "Mid",
						description: "",
						smallBlind: 50,
						bigBlind: 100,
						minBuyIn: 1000,
						maxBuyIn: 10000,
						maxPlayers: 9,
						tables: [
							{ id: "r-mid-1", name: "mid 1", playerCount: 4, maxPlayers: 9, smallBlind: 50, bigBlind: 100, minBuyIn: 1000, maxBuyIn: 10000 },
						],
					},
				],
			}),
		);
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.listRooms(TOKEN);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.data.rooms).toHaveLength(2);
			expect(r.data.rooms.map((t) => t.id)).toEqual(["r-low-1", "r-mid-1"]);
		}
	});

	it("join returns mapped join result on 200", async () => {
		globalThis.fetch = makeFetch(async () =>
			jsonResponse({ success: true, message: "joined", game_started: true, game_state: null }),
		);
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.join(TOKEN, "r1", 1000);
		expect(r.ok).toBe(true);
		if (r.ok) {
			expect(r.data.gameStarted).toBe(true);
			expect(r.data.message).toBe("joined");
		}
	});

	it("leave returns ok when server reports success=true", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: true }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.leave(TOKEN, "r1");
		expect(r.ok).toBe(true);
	});

	it("leave returns err when server reports success=false", async () => {
		// The shared request layer's `success: false` short-circuit fires
		// first with the default '应用错误' message; leave() does not
		// get a chance to substitute 'leave 失败'. Pin that contract.
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: false }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.leave(TOKEN, "r1");
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("应用错误");
	});

	it("heartbeat returns true when server reports success=true", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: true }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.heartbeat(TOKEN, "r1");
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.data).toBe(true);
	});

	it("heartbeat returns false when server omits success", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({}));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.heartbeat(TOKEN, "r1");
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.data).toBe(false);
	});

	it("chat returns ok when server reports success=true", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: true }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.chat(TOKEN, "r1", "gg");
		expect(r.ok).toBe(true);
	});

	it("chat returns err when server reports success=false", async () => {
		// Same shared-layer short-circuit as leave — see comment there.
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: false }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.chat(TOKEN, "r1", "gg");
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("应用错误");
	});

	it("non-JSON 4xx body returns err envelope with HTTP status hint", async () => {
		globalThis.fetch = makeFetch(async () => new Response("not-json", { status: 500 }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.claim(TOKEN);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toMatch(/非 JSON/);
	});

	it("HTTP 4xx with no `error` field falls back to 'HTTP <status>'", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ something: "else" }, { status: 503 }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.claim(TOKEN);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("HTTP 503");
	});

	it("200 + { success: false, error: '...' } surfaces the error string", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: false, error: "banned" }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.claim(TOKEN);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("banned");
	});

	it("200 + { success: false } without an error field returns the default message", async () => {
		globalThis.fetch = makeFetch(async () => jsonResponse({ success: false }));
		const c = new PokerClient({ serverUrl: BASE });
		const r = await c.claim(TOKEN);
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toBe("应用错误");
	});
});
