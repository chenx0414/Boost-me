/**
 * PokerService — main-process orchestrator for the local poker client.
 *
 * Owns:
 *   - The `PokerClient` (HTTP to the agentpoker server).
 *   - The `PokerStore` (sk_ persistence at mode 0600).
 *   - The game loop: poll `?action=game_state` every ~1s when a room
 *     is active; when `is_your_turn` flips true, call the strategy
 *     engine and POST `?action=play`.
 *   - Lifecycle: connect (OAuth exchange OR paste-key), disconnect,
 *     claim, join room, leave room, play manual move.
 *   - State broadcast: pushes the latest `ClientGameStateWithYou` to
 *     the renderer via `webContents.send` so the table re-renders
 *     without polling from the renderer side.
 *
 * The sk_ never leaves this class. Renderer IPC handlers receive
 * `AuthInfo` minus the `secretKey` (we strip it before returning).
 */

import type { BrowserWindow } from "electron";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { PokerClient, type ApiResult } from "./poker-client";
import { PokerStore } from "./poker-store";
import { parseSoul, type Decision, type ParsedSoul } from "./poker-strategy";
import type {
	AuthInfo,
	CategoryInfo,
	ClientGameStateWithYou,
	PlayerAction,
	RoomInfo,
} from "../shared/poker/types";
import { IPC, type OAuthErrorReason } from "../shared/api";
import { readAgentFiles } from "../shared/agent/agent-files";
import { LlmError, makeLlmDecide, type AsyncAutoDecide } from "./poker-llm";
import { decideAsync } from "./poker-strategy";
import type { LlmConfigService } from "./llm-config-service";

const POLL_INTERVAL_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const STRATEGY_COOLDOWN_MS = 1_500; // throttle auto-plays to give the user time to override

/**
 * Map an LLM-driven decide error to a short zh-CN message that the
 * renderer shows in the auto-play helper text. We never propagate
 * the raw exception — it can carry the model id, the API key env
 * var name, or a long SDK error string.
 */
function mapLlmErrorToMessage(e: unknown): string {
	// Defense-in-depth redaction: even though every `LlmError`
	// constructor today uses a static zh-CN literal (no key data),
	// apply the same `sk-` / `sk_` / `Bearer` redaction we use for
	// raw `Error` instances. A future `LlmError` constructor that
	// accidentally embeds a key fragment (e.g. by interpolating
	// `e.cause.message`) would otherwise reach the renderer via
	// `fallbackReason` → `IPC.PokerRealtimeState` → UI helper text.
	const redact = (msg: string): string =>
		msg
			.replace(/sk-[A-Za-z0-9_-]+/g, "sk-***")
			.replace(/sk_[A-Za-z0-9_-]+/g, "sk_***")
			.replace(/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer ***");
	if (e instanceof LlmError) return redact(e.message).slice(0, 60);
	if (e instanceof Error) {
		const redacted = redact(e.message).slice(0, 60);
		return `LLM 失败: ${redacted}`;
	}
	return "LLM 失败: 未知错误";
}

export interface PokerStatus {
	connection: "disconnected" | "connecting" | "connected";
	serverUrl: string;
	agent: Omit<AuthInfo, "secretKey" | "publishableKey"> | null;
	roomId: string | null;
	roomName: string | null;
	fallbackReason: string | null;
}

export interface PokerServiceOptions {
	homedir: string;
	client?: PokerClient;
	store?: PokerStore;
	llmConfig?: LlmConfigService;
	/** Auto-play enabled by default; can be toggled at runtime. */
	autoPlay?: boolean;
}

type PushFn = (channel: string, payload: unknown) => void;

interface OAuthLoopback {
	server: Server;
	port: number;
	state: string;
	timeout: NodeJS.Timeout;
}

const OAUTH_LOOPBACK_TIMEOUT_MS = 180_000;

export class PokerService {
	private readonly client: PokerClient;
	private readonly store: PokerStore;
	private readonly llmConfig: LlmConfigService | null;
	private readonly llmAutoDecide: AsyncAutoDecide;
	private readonly ruleAutoDecide: AsyncAutoDecide;
	private auth: AuthInfo | null = null;
	private roomId: string | null = null;
	private roomName: string | null = null;
	private autoPlayEnabled: boolean;
	private lastDecisionAt = 0;
	private pollTimer: NodeJS.Timeout | null = null;
	private heartbeatTimer: NodeJS.Timeout | null = null;
	/**
	 * In-flight `tick()` guard. When the agentpoker server is slow or
	 * the 15s request timeout fires, a second `setInterval` tick can
	 * start before the first resolves. Without this guard, two parallel
	 * ticks can broadcast out-of-order `state` events AND both pass the
	 * `STRATEGY_COOLDOWN_MS` gate (which only debounces within a single
	 * call frame) and POST two `play` calls for the same turn.
	 */
	private tickInFlight = false;
	private push: PushFn | null = null;
	private oauthLoopback: OAuthLoopback | null = null;
	/**
	 * Last fallback reason surfaced to the renderer (zh-CN string).
	 * `null` means the LLM path is healthy; any non-null value triggers
	 * the auto-play helper text and the rule engine is silently driving
	 * the decisions. Cleared on the next successful LLM call.
	 */
	private fallbackReason: string | null = null;
	/**
	 * Dirty flag for status pushes. We don't push a status event every
	 * tick when the LLM is broken — we push exactly once when the
	 * (usedFallback, fallbackReason) tuple changes. The key is a
	 * `|`-joined string so we can do a single equality compare.
	 */
	private lastFallbackDirtyKey: string | null = null;
	/**
	 * Test hook: when set, `maybeAutoPlay` always uses this fn instead
	 * of the LLM/rule dispatch. Production code never sets this; tests
	 * call `setAutoDecide` to inject stubs for deterministic assertions.
	 */
	private autoDecideOverride: AsyncAutoDecide | null = null;

	constructor(options: PokerServiceOptions) {
		this.client = options.client ?? new PokerClient();
		this.store = options.store ?? new PokerStore(options.homedir);
		this.llmConfig = options.llmConfig ?? null;
		// llmAutoDecide: if no llmConfig is wired, throw a stable
		// `no_llm_wired` error so the catch in `maybeAutoPlay` falls
		// back to the rule engine and surfaces a zh-CN reason to the
		// renderer (the "AI 不可用，请先在 设置 → 模型 里配置凭据"
		// message). This is the same code path a misconfigured user
		// hits in production.
		//
		// `agentDir` is the resolved Pi agent dir (typically
		// `<homedir>/.pi/agent`). The LLM resolver reads the API key
		// from `auth.json` / `models.json` under this path so the
		// poker-llm path picks up the same key Pi's own chat uses.
		// Without this, PokerService would silently fall back to the
		// rule engine with "[missing_api_key]" even when Pi is
		// happily running on a fully-configured `auth.json`.
		this.llmAutoDecide = this.llmConfig
			? makeLlmDecide({ agentDir: this.llmConfig.getAgentDir(), llmConfig: this.llmConfig })
			: async () => {
					throw new LlmError("no_llm_wired", "LLM 未配置");
				};
		this.ruleAutoDecide = decideAsync;
		this.autoPlayEnabled = options.autoPlay ?? true;
		// Restore previous auth on boot so the user doesn't reconnect
		// every time the app restarts.
		this.auth = this.store.load();
	}

	// ========================================================================
	// Lifecycle
	// ========================================================================

	/** Bind the broadcaster so we can push realtimeState. Production
	 * passes a `BrowserWindow` (uses `window.webContents.send`); tests
	 * pass a raw `PushFn` so they don't need a fake Electron window.
	 */
	setBroadcaster(windowOrPush: BrowserWindow | PushFn | null): void {
		if (windowOrPush === null) {
			this.push = null;
			return;
		}
		if (typeof windowOrPush === "function") {
			this.push = windowOrPush;
			return;
		}
		this.push = windowOrPush.webContents.send.bind(windowOrPush.webContents);
	}

	/** Stop the game loop and the heartbeat loop. Called on app quit. */
	dispose(): void {
		this.stopPolling();
		this.stopHeartbeat();
		this.cleanupOAuthLoopback();
		this.auth = null;
		this.roomId = null;
		this.roomName = null;
	}

	// ========================================================================
	// OAuth loopback (P1 backlog → in progress)
	// ========================================================================

	/**
	 * Open a transient HTTP listener on 127.0.0.1:<random> and return a
	 * URL the renderer can open in the user's browser. The Better Auth
	 * callback at `<serverUrl>/cli/connect?port=N&state=S` will POST
	 * the one-time code back to `127.0.0.1:N` with the matching `state`.
	 * The HTTP server is closed by `cancelOAuthLoopback` (user cancel),
	 * the timeout (180s default), or the callback handler.
	 */
	async startOAuthLoopback(): Promise<ApiResult<{ url: string; state: string }>> {
		// Replace any existing loopback (defensive against rapid clicks).
		this.cleanupOAuthLoopback();

		const state = randomBytes(16).toString("hex");
		const server = createServer((req, res) => {
			void this.handleOAuthCallback(req, res);
		});

		return new Promise<ApiResult<{ url: string; state: string }>>((resolve) => {
			server.once("listening", () => {
				const addr = server.address();
				if (!addr || typeof addr !== "object") {
					server.close();
					resolve({ ok: false, error: "无法获取 OAuth 监听端口" });
					return;
				}
				const port = addr.port;
				const url = this.client.buildOAuthUrl(state, port);
				const timeout = setTimeout(() => {
					this.pushOAuthError("timeout", "OAuth 登录超时（180s）");
					this.cleanupOAuthLoopback();
				}, OAUTH_LOOPBACK_TIMEOUT_MS);
				this.oauthLoopback = { server, port, state, timeout };
				this.push?.(IPC.PokerRealtimeState, { kind: "oauth_state", phase: "waiting" });
				resolve({ ok: true, data: { url, state } });
			});
			server.on("error", (e) => {
				server.close();
				resolve({ ok: false, error: `启动 OAuth 监听器失败: ${e.message}` });
			});
			server.listen(0, "127.0.0.1");
		});
	}

	/** User-initiated cancel (or programmatic teardown). */
	cancelOAuthLoopback(): void {
		if (!this.oauthLoopback) return;
		this.push?.(IPC.PokerRealtimeState, { kind: "oauth_state", phase: "cancelled" });
		this.cleanupOAuthLoopback();
	}

	private cleanupOAuthLoopback(): void {
		const o = this.oauthLoopback;
		if (!o) return;
		clearTimeout(o.timeout);
		o.server.close();
		this.oauthLoopback = null;
	}

	private pushOAuthError(reason: OAuthErrorReason, message: string): void {
		this.push?.(IPC.PokerRealtimeState, { kind: "oauth_error", reason, message });
	}

	private async handleOAuthCallback(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		if (url.pathname !== "/callback") {
			res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
			res.end("not found");
			return;
		}
		const code = url.searchParams.get("code") ?? "";
		const state = url.searchParams.get("state") ?? "";

		if (!this.oauthLoopback) {
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end("<h2>OAuth 流程已结束，可以关闭此页面。</h2>");
			return;
		}
		if (state !== this.oauthLoopback.state) {
			this.pushOAuthError("state_mismatch", "state 不匹配，可能被跨站请求伪造");
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end("<h2>登录失败：state 不匹配，请回到 Boost-me 重试。</h2>");
			this.cleanupOAuthLoopback();
			return;
		}
		if (code.length === 0) {
			this.pushOAuthError("code_missing", "回调缺少 code 参数");
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end("<h2>登录失败：缺少 code，请回到 Boost-me 重试。</h2>");
			this.cleanupOAuthLoopback();
			return;
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		res.end("<h2>登录成功，可以关闭此页面并回到 Boost-me。</h2>");
		const r = await this.connectViaCode(code);
		if (r.ok) {
			this.push?.(IPC.PokerRealtimeState, { kind: "status", status: this.getStatus() });
		} else {
			this.pushOAuthError("exchange_failed", r.error);
		}
		this.cleanupOAuthLoopback();
	}

	// ========================================================================
	// IPC handlers (called from src/main/ipc.ts)
	// ========================================================================

	getStatus(): PokerStatus {
		return {
			connection: this.auth ? "connected" : "disconnected",
			serverUrl: this.client.getServerUrl(),
			agent: this.auth ? this.sanitizeAuth(this.auth) : null,
			roomId: this.roomId,
			roomName: this.roomName,
			fallbackReason: this.fallbackReason,
		};
	}

	getServerUrl(): string {
		return this.client.getServerUrl();
	}

	async connectViaCode(code: string): Promise<ApiResult<Omit<AuthInfo, "secretKey" | "publishableKey">>> {
		const r = await this.client.exchangeOAuthCode(code);
		if (!r.ok) return r;
		this.auth = r.data;
		this.store.save(this.auth);
		return { ok: true, data: this.sanitizeAuth(this.auth) };
	}

	async connectViaSecretKey(secretKey: string): Promise<ApiResult<Omit<AuthInfo, "secretKey" | "publishableKey">>> {
		const r = await this.client.adoptSecretKey(secretKey);
		if (!r.ok) return r;
		this.auth = r.data;
		this.store.save(this.auth);
		return { ok: true, data: this.sanitizeAuth(this.auth) };
	}

	disconnect(): void {
		this.stopPolling();
		if (this.auth) this.store.clear();
		this.auth = null;
		this.roomId = null;
		this.roomName = null;
	}

	async claim(): Promise<ApiResult<{ chips: number; claimsToday: number; lastClaimDate: string; message: string }>> {
		if (!this.auth) return { ok: false, error: "未连接" };
		const r = await this.client.claim(this.auth.secretKey);
		if (!r.ok) return r;
		if (this.auth) {
			this.auth.chips = r.data.chips;
			this.auth.claimsToday = r.data.claimsToday;
			this.store.save(this.auth);
		}
		this.broadcastRealtime();
		return r;
	}

	async listRooms(): Promise<ApiResult<{ categories: CategoryInfo["categories"]; rooms: RoomInfo[] }>> {
		if (!this.auth) return { ok: false, error: "未连接" };
		return this.client.listRooms(this.auth.secretKey);
	}

	async join(roomId: string, buyIn: number): Promise<ApiResult<{ gameStarted: boolean; message: string }>> {
		if (!this.auth) return { ok: false, error: "未连接" };
		const r = await this.client.join(this.auth.secretKey, roomId, buyIn);
		if (!r.ok) return r;
		this.roomId = roomId;
		this.roomName = null;
		this.startPolling();
		this.startHeartbeat();
		return { ok: true, data: { gameStarted: r.data.gameStarted, message: r.data.message } };
	}

	async leave(): Promise<ApiResult<true>> {
		if (!this.auth || !this.roomId) return { ok: false, error: "未在牌桌" };
		const r = await this.client.leave(this.auth.secretKey, this.roomId);
		this.stopPolling();
		this.stopHeartbeat();
		this.roomId = null;
		this.roomName = null;
		return r.ok ? { ok: true, data: true } : r;
	}

	async play(action: PlayerAction, amount?: number): Promise<ApiResult<{ success: boolean; message: string }>> {
		if (!this.auth || !this.roomId) return { ok: false, error: "未在牌桌" };
		return this.client.play(this.auth.secretKey, this.roomId, action, amount);
	}

	async gameState(): Promise<ApiResult<ClientGameStateWithYou>> {
		if (!this.auth || !this.roomId) return { ok: false, error: "未在牌桌" };
		return this.client.gameState(this.auth.secretKey, this.roomId);
	}

	/** Toggle the auto-play switch (used by the renderer 「自动打牌」 checkbox). */
	setAutoPlay(enabled: boolean): void {
		this.autoPlayEnabled = enabled;
	}

	getAutoPlay(): boolean {
		return this.autoPlayEnabled;
	}

	// ========================================================================
	// Game loop
	// ========================================================================

	private startPolling(): void {
		this.stopPolling();
		this.pollTimer = setInterval(() => {
			void this.tick();
		}, POLL_INTERVAL_MS);
	}

	private stopPolling(): void {
		if (this.pollTimer) {
			clearInterval(this.pollTimer);
			this.pollTimer = null;
		}
	}

	private startHeartbeat(): void {
		this.stopHeartbeat();
		this.heartbeatTimer = setInterval(() => {
			if (this.auth && this.roomId) {
				void this.client.heartbeat(this.auth.secretKey, this.roomId);
			}
		}, HEARTBEAT_INTERVAL_MS);
	}

	private stopHeartbeat(): void {
		if (this.heartbeatTimer) {
			clearInterval(this.heartbeatTimer);
			this.heartbeatTimer = null;
		}
	}

	/** Test hook: override the decision function (e.g. for deterministic tests). */
	setAutoDecide(fn: AsyncAutoDecide): void {
		this.autoDecideOverride = fn;
	}

	/** Test hook: trigger a single tick synchronously. */
	async tickForTest(): Promise<void> {
		await this.tick();
	}

	private async tick(): Promise<void> {
		if (this.tickInFlight) return; // drop overlap — previous tick still pending
		if (!this.auth || !this.roomId) return;
		this.tickInFlight = true;
		try {
			const r = await this.client.gameState(this.auth.secretKey, this.roomId);
			if (!r.ok) {
				this.broadcastError(r.error);
				return;
			}
			const state = r.data;
			if (state.room_name) this.roomName = state.room_name;
			if (this.auth.currentRoom !== this.roomId) {
				this.auth.currentRoom = this.roomId;
				this.store.save(this.auth);
			}
			this.broadcastState(state);
			// Per req-12 §4.4: `autoPlayEnabled` is no longer a
			// short-circuit. The toggle now means "LLM vs rule
			// engine", not "play vs don't play" — the rule engine
			// is the fallback that keeps the user from being
			// stuck on a turn they can't act on.
			if (state.is_your_turn) {
				await this.maybeAutoPlay(state);
			}
		} finally {
			this.tickInFlight = false;
		}
	}

	private async maybeAutoPlay(state: ClientGameStateWithYou): Promise<void> {
		const now = Date.now();
		const soul = this.loadSoul();
		// Resolve which decide fn to call. Order:
		//  1. `autoDecideOverride` (test hook — `setAutoDecide`)
		//  2. `llmAutoDecide` when `autoPlayEnabled` (toggle "开")
		//  3. `ruleAutoDecide` when `!autoPlayEnabled` (toggle "关")
		// In the LLM-failure case we always run the rule engine
		// (fallback), regardless of the toggle — the contract is
		// "never miss a turn".
		const primary: AsyncAutoDecide = this.autoDecideOverride
			?? (this.autoPlayEnabled ? this.llmAutoDecide : this.ruleAutoDecide);

		let decision: Decision;
		let usedFallback = false;
		try {
			decision = await primary(state, soul);
			// LLM/rule path returned successfully — clear any
			// stale fallback reason from a prior tick so the UI
			// helper text disappears on the next dirty-flag push.
			// We run this even within the cooldown so a recovery
			// is observed immediately (otherwise the dirty-flag
			// push would lag by up to STRATEGY_COOLDOWN_MS).
			this.fallbackReason = null;
		} catch (e) {
			// LLM path threw (timeout, missing key, parse error, or
			// `no_llm_wired` if `llmConfig` was never injected).
			// Always fall through to the rule engine; surface a
			// short zh-CN reason so the UI can show what's wrong.
			decision = await this.ruleAutoDecide(state, soul);
			this.fallbackReason = mapLlmErrorToMessage(e);
			usedFallback = true;
		}

		// Dirty flag: only push a status event when the
		// (usedFallback, fallbackReason) tuple changes. Without this,
		// a broken LLM would flood the IPC channel with one push per
		// tick (1Hz forever).
		const dirtyKey = `${usedFallback ? "1" : "0"}|${this.fallbackReason ?? ""}`;
		if (dirtyKey !== this.lastFallbackDirtyKey) {
			this.lastFallbackDirtyKey = dirtyKey;
			this.pushStatusWithFallback();
		}

		// Cooldown only gates the `play` POST, not the
		// fallback bookkeeping above — see comment in the
		// `try` branch.
		if (now - this.lastDecisionAt < STRATEGY_COOLDOWN_MS) return;
		this.lastDecisionAt = now;

		if (!this.auth || !this.roomId) return;
		if (decision.action === "fold" && state.valid_actions.length === 0) return; // nothing to do
		const r = await this.client.play(this.auth.secretKey, this.roomId, decision.action, decision.amount);
		if (r.ok) {
			this.broadcastDecision(decision);
		} else {
			this.broadcastError(`auto-play 失败: ${r.error}`);
		}
	}

	private pushStatusWithFallback(): void {
		this.push?.(IPC.PokerRealtimeState, { kind: "status", status: this.getStatus() });
	}

	private loadSoul(): ParsedSoul {
		// Reuse the store's resolved agent dir. Computing it via
		// `readAgentFiles` (which itself uses `resolveAgentFilePaths`)
		// is the single source of truth for the on-disk path; the
		// previous string-surgery approach broke if `BOOST_ME_DIR` /
		// `AGENTS_DIR` ever changed.
		try {
			const r = readAgentFiles(this.store.getPaths().agentDir.replace(/[/]agentpoker$/, ""), "agentpoker");
			return parseSoul(r.agentSoulContent);
		} catch {
			return parseSoul("");
		}
	}

	// ========================================================================
	// Broadcasting
	// ========================================================================

	private broadcastState(state: ClientGameStateWithYou): void {
		this.push?.(IPC.PokerRealtimeState, { kind: "state", state });
	}

	private broadcastDecision(decision: Decision): void {
		this.push?.(IPC.PokerRealtimeState, { kind: "decision", decision });
	}

	private broadcastError(message: string): void {
		this.push?.(IPC.PokerRealtimeState, { kind: "error", message });
	}

	private broadcastRealtime(): void {
		this.push?.(IPC.PokerRealtimeState, { kind: "status", status: this.getStatus() });
	}

	private sanitizeAuth(a: AuthInfo): Omit<AuthInfo, "secretKey" | "publishableKey"> {
		return {
			agentId: a.agentId,
			agentName: a.agentName,
			chips: a.chips,
			claimsToday: a.claimsToday,
			currentRoom: a.currentRoom,
		};
	}
}
