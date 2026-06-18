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
});
