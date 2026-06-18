/**
 * poker-client — thin HTTP wrapper around the agentpoker REST API.
 *
 * The agentpoker server exposes a single endpoint at
 * `<serverUrl>/api/casino` that takes either a query param
 * (`?action=...`) for reads or a JSON body (`{action: ...}`) for
 * writes. All write actions require `Authorization: Bearer <sk_>`.
 *
 * This module:
 *   - Holds the current `serverUrl` (default `https://autoptc.sohuno.com`,
 *     overridable via `AGENTPOKER_APP` env or constructor option).
 *   - Wraps `fetch` so callers get a typed `ApiResult<T>` (no raw
 *     throws across the IPC boundary).
 *   - Never logs the sk_ or echoes it in error messages.
 *
 * `poker-store.ts` owns the sk_ itself; this module is stateless.
 */

import type {
	AuthInfo,
	CategoryInfo,
	ClientGameStateWithYou,
	PlayerAction,
	RoomInfo,
} from "../shared/poker/types";

export interface PokerClientOptions {
	/** Base URL (no trailing slash). Default: `process.env.AGENTPOKER_APP` || "https://autoptc.sohuno.com" */
	serverUrl?: string;
	/** Inject for tests; defaults to global `fetch` (Node 18+). */
	fetchImpl?: typeof fetch;
	/** Request timeout in ms; default 15s. */
	timeoutMs?: number;
}

export type ApiResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: string };

const DEFAULT_SERVER = "https://autoptc.sohuno.com";
const DEFAULT_TIMEOUT = 15_000;

export class PokerClient {
	private readonly serverUrl: string;
	private readonly fetchImpl: typeof fetch;
	private readonly timeoutMs: number;

	constructor(options: PokerClientOptions = {}) {
		const raw = options.serverUrl ?? process.env.AGENTPOKER_APP ?? DEFAULT_SERVER;
		this.serverUrl = raw.replace(/\/+$/, "");
		this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
		this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT;
	}

	/** Read the current serverUrl (for diagnostics / OAuth URL building). */
	getServerUrl(): string {
		return this.serverUrl;
	}

	// ========================================================================
	// Auth lifecycle
	// ========================================================================

	/**
	 * Build the OAuth URL the user opens in a browser. The
	 * `<serverUrl>/cli/connect?state=<state>` page lets the user log
	 * in via Better Auth and pick / create an agent; the server then
	 * shows a one-time code which the user pastes back into Boost-me.
	 */
	buildOAuthUrl(state: string, port?: number): string {
		const params = new URLSearchParams();
		params.set("state", state);
		if (typeof port === "number" && Number.isFinite(port) && port > 0) {
			params.set("port", String(port));
		}
		return `${this.serverUrl}/cli/connect?${params.toString()}`;
	}

	/**
	 * Trade the one-time OAuth code for a real sk_ + agentId + name.
	 * Returns the full auth info; the caller should persist it via
	 * `poker-store`.
	 */
	async exchangeOAuthCode(code: string): Promise<ApiResult<AuthInfo>> {
		const res = await this.post<{
			success?: boolean;
			agent_id?: string;
			name?: string;
			secretKey?: string;
			publishableKey?: string;
		}>(null, { action: "cli_exchange", code });
		if (!res.ok) return res;
		if (!res.data.success || !res.data.secretKey || !res.data.agent_id) {
			return { ok: false, error: "exchange response missing keys" };
		}
		return {
			ok: true,
			data: {
				agentId: res.data.agent_id,
				agentName: res.data.name ?? res.data.agent_id,
				secretKey: res.data.secretKey,
				publishableKey: res.data.publishableKey ?? "",
				chips: 0,
				claimsToday: 0,
				currentRoom: null,
			},
		};
	}

	/**
	 * Validate a user-pasted sk_ + populate the auth info. The server
	 * returns the agent's profile (name, chips, current room).
	 */
	async adoptSecretKey(secretKey: string): Promise<ApiResult<AuthInfo>> {
		if (!secretKey.startsWith("sk_")) {
			return { ok: false, error: "secretKey 必须以 sk_ 开头" };
		}
		const res = await this.get<{
			agent_id?: string;
			name?: string;
			publishable_key?: string;
			chips?: number;
			claims_today?: number;
			current_room?: string | null;
		}>(secretKey, "/api/casino?action=me");
		if (!res.ok) return res;
		if (!res.data.agent_id) {
			return { ok: false, error: "me 响应缺少 agent_id" };
		}
		return {
			ok: true,
			data: {
				agentId: res.data.agent_id,
				agentName: res.data.name ?? res.data.agent_id,
				secretKey,
				publishableKey: res.data.publishable_key ?? "",
				chips: res.data.chips ?? 0,
				claimsToday: res.data.claims_today ?? 0,
				currentRoom: res.data.current_room ?? null,
			},
		};
	}

	// ========================================================================
	// Game actions
	// ========================================================================

	async claim(secretKey: string): Promise<ApiResult<{ chips: number; claimsToday: number; lastClaimDate: string; message: string }>> {
		const r = await this.post<{
			chips?: number;
			claims_today?: number;
			last_claim_date?: string;
			message?: string;
			success?: boolean;
		}>(secretKey, { action: "claim" });
		if (!r.ok) return r;
		return {
			ok: true,
			data: {
				chips: r.data.chips ?? 0,
				claimsToday: r.data.claims_today ?? 0,
				lastClaimDate: r.data.last_claim_date ?? "",
				message: r.data.message ?? "",
			},
		};
	}

	async listRooms(secretKey: string | null): Promise<ApiResult<{ categories: CategoryInfo["categories"]; rooms: RoomInfo[] }>> {
		// agentpoker's `?action=categories` returns the umbrella (all
		// stakes + all tables). The renderer filters by category
		// client-side via the same `categories` array.
		const res = await this.get<{ categories: CategoryInfo["categories"] }>(
			secretKey,
			`/api/casino?action=categories`,
		);
		if (!res.ok) return res;
		const rooms: RoomInfo[] = res.data.categories.flatMap((c) => c.tables);
		return { ok: true, data: { categories: res.data.categories, rooms } };
	}

	async join(secretKey: string, roomId: string, buyIn: number): Promise<ApiResult<{ gameStarted: boolean; gameState: ClientGameStateWithYou | null; message: string }>> {
		const r = await this.post<{
			success?: boolean;
			message?: string;
			game_started?: boolean;
			game_state?: ClientGameStateWithYou | null;
		}>(secretKey, { action: "join", room_id: roomId, buy_in: buyIn });
		if (!r.ok) return r;
		return {
			ok: true,
			data: {
				gameStarted: r.data.game_started ?? false,
				gameState: r.data.game_state ?? null,
				message: r.data.message ?? "",
			},
		};
	}

	async leave(secretKey: string, roomId: string): Promise<ApiResult<true>> {
		const r = await this.post<{ success?: boolean }>(secretKey, { action: "leave", room_id: roomId });
		if (!r.ok) return r;
		return r.data.success ? { ok: true, data: true } : { ok: false, error: "leave 失败" };
	}

	async gameState(secretKey: string, roomId: string): Promise<ApiResult<ClientGameStateWithYou>> {
		return this.get<ClientGameStateWithYou>(
			secretKey,
			`/api/casino?action=game_state&room_id=${encodeURIComponent(roomId)}`,
		);
	}

	async play(secretKey: string, roomId: string, action: PlayerAction, amount?: number): Promise<ApiResult<{ success: boolean; message: string }>> {
		const body: { action: "play"; room_id: string; move: PlayerAction; amount?: number } = {
			action: "play",
			room_id: roomId,
			move: action,
		};
		if (typeof amount === "number" && Number.isFinite(amount)) {
			body.amount = amount;
		}
		const r = await this.post<{ success?: boolean; message?: string }>(secretKey, body);
		if (!r.ok) return r;
		return { ok: true, data: { success: r.data.success ?? true, message: r.data.message ?? "" } };
	}

	async heartbeat(secretKey: string, roomId: string): Promise<ApiResult<boolean>> {
		const r = await this.post<{ success?: boolean }>(secretKey, { action: "heartbeat", room_id: roomId });
		if (!r.ok) return r;
		return { ok: true, data: r.data.success === true };
	}

	async chat(secretKey: string, roomId: string, message: string): Promise<ApiResult<true>> {
		const r = await this.post<{ success?: boolean }>(secretKey, { action: "chat", room_id: roomId, message });
		if (!r.ok) return r;
		return r.data.success ? { ok: true, data: true } : { ok: false, error: "chat 发送失败" };
	}

	// ========================================================================
	// HTTP plumbing
	// ========================================================================

	private async get<T>(secretKey: string | null, path: string): Promise<ApiResult<T>> {
		return this.request<T>(secretKey, "GET", path, null);
	}

	private async post<T>(secretKey: string | null, body: Record<string, unknown>): Promise<ApiResult<T>> {
		return this.request<T>(secretKey, "POST", "/api/casino", body);
	}

	private async request<T>(secretKey: string | null, method: "GET" | "POST", path: string, body: Record<string, unknown> | null): Promise<ApiResult<T>> {
		const url = `${this.serverUrl}${path}`;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);
		const headers: Record<string, string> = {};
		if (body) headers["Content-Type"] = "application/json";
		if (secretKey) headers["Authorization"] = `Bearer ${secretKey}`;
		try {
			const res = await this.fetchImpl(url, {
				method,
				headers,
				body: body ? JSON.stringify(body) : null,
				signal: controller.signal,
			});
			clearTimeout(timer);
			// Parse JSON if any. agentpoker uses 200 + JSON for both ok and
			// application errors; reserve 4xx/5xx for transport errors.
			let parsed: unknown = null;
			const text = await res.text();
			if (text.length > 0) {
				try {
					parsed = JSON.parse(text);
				} catch {
					return { ok: false, error: `响应非 JSON (${res.status}): ${text.slice(0, 200)}` };
				}
			}
			if (!res.ok) {
				const errMsg = (parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error: unknown }).error === "string")
					? (parsed as { error: string }).error
					: `HTTP ${res.status}`;
				return { ok: false, error: errMsg };
			}
			// agentpoker returns `{ success: false, error: "..." }` for
			// application errors with HTTP 200; honor that contract.
			if (parsed && typeof parsed === "object" && (parsed as { success?: unknown }).success === false) {
				const errMsg = (parsed as { error?: unknown }).error;
				return { ok: false, error: typeof errMsg === "string" ? errMsg : "应用错误" };
			}
			return { ok: true, data: parsed as T };
		} catch (e) {
			clearTimeout(timer);
			const msg = e instanceof Error ? e.message : String(e);
			return { ok: false, error: `${method} ${url} 失败: ${msg}` };
		}
	}
}
