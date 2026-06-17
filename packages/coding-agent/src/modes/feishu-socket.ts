/**
 * Feishu WebSocket long-connection client.
 *
 * Uses the `ws` npm package (declared in this package's `dependencies`)
 * for the WebSocket transport. Rationale:
 *   - Node 22's built-in `globalThis.WebSocket` does not surface HTTP
 *     errors during the WebSocket upgrade (no `unexpected-response`
 *     equivalent), which makes diagnosis in TLS-inspection networks
 *     very hard. The `ws` package reports 4xx/5xx cleanly so we can
 *     log the real failure mode.
 *   - `ws` supports a custom `https.Agent` which lets us opt out of
 *     certificate verification (via `FEISHU_INSECURE_TLS=1`) when
 *     the deployment is behind a corporate TLS-inspection proxy.
 *
 * We deliberately do NOT depend on `@larksuiteoapi/node-sdk` —
 * that SDK isn't in this repo's node_modules and adding it would
 * require network access. The hand-rolled protocol below covers
 * everything the MVP needs.
 *
 * Protocol summary (Feishu open platform, "socket" transport):
 *   1. POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal
 *      with {app_id, app_secret} → {code, msg, tenant_access_token, expire}
 *   2. Open WebSocket to
 *      wss://open.feishu.cn/connection/ws?access_token=<token>
 *      (Feishu retired /open-apis/socket/v1/connect in 2024; the new
 *      endpoint is /connection/ws.)
 *   3. Server sends JSON frames {type, message_id, ...}; client pings
 *      every ~30s and pongs to keep the connection alive.
 *   4. Inbound events of type "event" with header.event_type
 *      "im.message.receive_v1" carry the user message.
 *   5. Outbound messages use the REST API
 *      POST /open-apis/im/v1/messages?receive_id_type=chat_id
 *      with {receive_id, msg_type:"text", content:"{\"text\":\"...\"}"}
 *      and an Authorization: Bearer <tenant_access_token> header.
 *
 * The WebSocket factory is injected (default = the `ws` package via
 * its node-style ctor API). Tests pass in fakes to drive state
 * without network.
 */

import { Agent as HttpsAgent } from "node:https";
import WsCtor from "ws";

export interface FeishuCredentials {
	appId: string;
	appSecret: string;
}

export type FeishuSocketState =
	| "disconnected"
	| "connecting"
	| "connected"
	| "error";

export interface FeishuInboundMessage {
	chatId: string;
	chatType: string;
	senderId: string;
	messageId: string;
	text: string;
	rootId?: string;
}

export interface FeishuSocketOptions {
	creds: FeishuCredentials;
	/** Override the WebSocket factory (test seam). Receives the URL. */
	WebSocketImpl?: (url: string) => WebSocketLike;
	/** Override fetch (test seam). */
	fetchImpl?: typeof fetch;
	/** Override ping interval in ms; default 30s per spec. */
	pingIntervalMs?: number;
	/** Hostname. Hard-coded to the public Feishu endpoint for MVP. */
	endpoint?: string;
	/** Listener for state transitions (for the parent). */
	onState?: (state: FeishuSocketState, errorMessage?: string) => void;
	/** Listener for inbound messages. */
	onMessage?: (msg: FeishuInboundMessage) => void;
}

interface PendingRequest<T> {
	resolve: (value: T) => void;
	reject: (err: unknown) => void;
}

/**
 * Minimal WebSocket-like interface. We support BOTH the
 * `globalThis.WebSocket` legacy assignment style AND the `ws`
 * EventEmitter `.on()` style, so tests can pass either kind of
 * fake. The default constructor uses `ws` for the reasons documented
 * at the top of this file.
 */
export interface WebSocketLike {
	readonly readyState: number;
	/** Legacy assignment (globalThis.WebSocket / ws v7) */
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev: { code: number; reason?: string }) => void) | null;
	onerror: ((ev: unknown) => void) | null;
	/** ws-specific: fires on HTTP error during upgrade */
	onunexpectedResponse?:
		| ((req: unknown, res: { statusCode?: number; statusMessage?: string; headers?: unknown }) => void)
		| null;
	/** EventEmitter-style access for `ws` instances. Optional because
	 *  globalThis.WebSocket doesn't expose `.on()`. */
	on?: (event: string, listener: (...args: unknown[]) => void) => void;
	off?: (event: string, listener: (...args: unknown[]) => void) => void;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	readonly OPEN: number;
}

export const TENANT_TOKEN_URL =
	"https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
export const SOCKET_URL = "wss://open.feishu.cn/connection/ws";
export const SEND_MESSAGE_URL =
	"https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id";

export interface FeishuSocket {
	getState(): FeishuSocketState;
	connect(): Promise<void>;
	sendText(chatId: string, text: string): Promise<{ messageId: string }>;
	disconnect(): void;
	onState(cb: (state: FeishuSocketState, errorMessage?: string) => void): () => void;
	onMessage(cb: (msg: FeishuInboundMessage) => void): () => void;
}

export class FeishuSocket implements FeishuSocket {
	private state: FeishuSocketState = "disconnected";
	private stateListeners = new Set<(state: FeishuSocketState, errorMessage?: string) => void>();
	private messageListeners = new Set<(msg: FeishuInboundMessage) => void>();
	private ws: WebSocketLike | null = null;
	private token: string | undefined;
	private tokenExpiresAt = 0;
	private pingTimer: ReturnType<typeof setInterval> | undefined;
	private tokenRefreshTimer: ReturnType<typeof setTimeout> | undefined;
	private opts: Required<Omit<FeishuSocketOptions, "onState" | "onMessage" | "creds">> & {
		creds: FeishuCredentials;
	};
	/** Tracked in-flight token requests to dedupe concurrent calls. */
	private tokenRequest: Promise<string> | undefined;

	constructor(opts: FeishuSocketOptions) {
		const insecure = process.env.FEISHU_INSECURE_TLS === "1";
		const httpsAgent = insecure ? new HttpsAgent({ rejectUnauthorized: false }) : undefined;
		this.opts = {
			creds: opts.creds,
			WebSocketImpl:
				opts.WebSocketImpl ??
				((url: string) => {
					// Default: `ws` package. We pass an `agent` option when
					// FEISHU_INSECURE_TLS=1 so TLS-inspection deployments
					// (corporate proxies that re-sign certs) can connect.
					// The cast to WebSocketLike is safe at runtime — `ws`
					// implements all the methods we depend on.
					const wsOpts: Record<string, unknown> = { handshakeTimeout: 10_000 };
					if (httpsAgent) wsOpts.agent = httpsAgent;
					return new WsCtor(url, wsOpts) as unknown as WebSocketLike;
				}),
			fetchImpl: opts.fetchImpl ?? globalThis.fetch.bind(globalThis),
			pingIntervalMs: opts.pingIntervalMs ?? 30_000,
			endpoint: opts.endpoint ?? "open.feishu.cn",
		};
	}

	getState(): FeishuSocketState {
		return this.state;
	}

	/** Add a state-change listener. Returns an unsubscribe function. */
	onState(cb: (state: FeishuSocketState, errorMessage?: string) => void): () => void {
		this.stateListeners.add(cb);
		return () => this.stateListeners.delete(cb);
	}

	/** Add an inbound-message listener. Returns an unsubscribe function. */
	onMessage(cb: (msg: FeishuInboundMessage) => void): () => void {
		this.messageListeners.add(cb);
		return () => this.messageListeners.delete(cb);
	}

	private setState(next: FeishuSocketState, errorMessage?: string): void {
		if (this.state === next) return;
		this.state = next;
		if (errorMessage !== undefined) {
			for (const l of this.stateListeners) l(next, errorMessage);
		} else {
			for (const l of this.stateListeners) l(next);
		}
	}

	/** Connect: fetch tenant_access_token, open WS, wire handlers. */
	async connect(): Promise<void> {
		if (this.state === "connected" || this.state === "connecting") return;
		this.setState("connecting");
		try {
			this.token = await this.getTenantAccessToken();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.setState("error", `tenant_access_token fetch failed: ${msg}`);
			throw err;
		}
		await this.openSocket();
	}

	private async getTenantAccessToken(): Promise<string> {
		// Cache until the server-stated expiry passes. We proactively
		// refresh at 80% of lifetime (see scheduleTokenRefresh) so a
		// long-running connection doesn't get caught out by a freshly
		// expired token mid-session. The 80% threshold absorbs clock
		// drift between client and server; the leftover 20% is the
		// safety margin during which the previous token is still valid.
		if (this.token && this.tokenExpiresAt - Date.now() > 0) {
			return this.token;
		}
		if (this.tokenRequest) return this.tokenRequest;

		this.tokenRequest = (async () => {
			const res = await this.opts.fetchImpl(TENANT_TOKEN_URL, {
				method: "POST",
				headers: { "Content-Type": "application/json; charset=utf-8" },
				body: JSON.stringify({
					app_id: this.opts.creds.appId,
					app_secret: this.opts.creds.appSecret,
				}),
			});
			if (!res.ok) {
				throw new Error(`HTTP ${res.status} ${res.statusText}`);
			}
			const json = (await res.json()) as {
				code: number;
				msg: string;
				tenant_access_token?: string;
				expire?: number;
			};
			if (json.code !== 0 || !json.tenant_access_token) {
				throw new Error(`feishu token error code=${json.code} msg=${json.msg}`);
			}
			this.token = json.tenant_access_token;
			const expireSeconds = json.expire ?? 7200;
			this.tokenExpiresAt = Date.now() + expireSeconds * 1000;
			// Schedule a refresh at 80% of lifetime. Any failure here
			// is logged via setState("error", ...) but does NOT throw
			// back to the caller — the original token is still valid
			// for another `expireSeconds * 0.2` seconds, and the next
			// REST call will surface the real error to the consumer.
			this.scheduleTokenRefresh(expireSeconds);
			return this.token;
		})();

		try {
			return await this.tokenRequest;
		} finally {
			this.tokenRequest = undefined;
		}
	}

	/** Schedule a refresh of the tenant_access_token at 80% of the
	 *  current token's lifetime. Cancels any previously scheduled
	 *  refresh. */
	private scheduleTokenRefresh(expireSeconds: number): void {
		this.cancelTokenRefresh();
		const delayMs = Math.max(0, Math.floor(expireSeconds * 1000 * 0.8));
		this.tokenRefreshTimer = setTimeout(() => {
			this.tokenRefreshTimer = undefined;
			// Skip refresh if we've already torn down (disconnect).
			if (this.state === "disconnected") return;
			// Fire-and-forget: refresh the cache in place. The existing
			// token is still valid for the remaining 20% lifetime, so
			// any in-flight REST call that races us won't fail. We do
			// NOT await — the next REST call after the cache updates
			// picks up the new token transparently.
			this.refreshTenantAccessToken().catch((err: unknown) => {
				const msg = err instanceof Error ? err.message : String(err);
				// Don't flip to "error" state — keep the connection
				// alive; the next REST call will surface 99991663 to
				// the consumer, which can re-trigger connect().
				for (const l of this.stateListeners) l(this.state, `token refresh failed: ${msg}`);
			});
		}, delayMs);
	}

	/** Force-refresh the tenant_access_token cache. Bypasses the
	 *  `if (cached && valid) return cache` shortcut in
	 *  getTenantAccessToken. Used by the proactive refresh timer. */
	private async refreshTenantAccessToken(): Promise<void> {
		const res = await this.opts.fetchImpl(TENANT_TOKEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json; charset=utf-8" },
			body: JSON.stringify({
				app_id: this.opts.creds.appId,
				app_secret: this.opts.creds.appSecret,
			}),
		});
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} ${res.statusText}`);
		}
		const json = (await res.json()) as {
			code: number;
			msg: string;
			tenant_access_token?: string;
			expire?: number;
		};
		if (json.code !== 0 || !json.tenant_access_token) {
			throw new Error(`feishu token error code=${json.code} msg=${json.msg}`);
		}
		this.token = json.tenant_access_token;
		const expireSeconds = json.expire ?? 7200;
		this.tokenExpiresAt = Date.now() + expireSeconds * 1000;
		// Re-arm the timer for the next 80%-of-lifetime mark.
		this.scheduleTokenRefresh(expireSeconds);
	}

	/** Cancel a pending token refresh. Safe to call multiple times. */
	private cancelTokenRefresh(): void {
		if (this.tokenRefreshTimer) {
			clearTimeout(this.tokenRefreshTimer);
			this.tokenRefreshTimer = undefined;
		}
	}

	private openSocket(): Promise<void> {
		return new Promise((resolve, reject) => {
			const url = `${SOCKET_URL}?access_token=${encodeURIComponent(this.token ?? "")}`;
			let ws: WebSocketLike;
			try {
				ws = this.opts.WebSocketImpl(url);
			} catch (err) {
				this.setState("error", err instanceof Error ? err.message : String(err));
				reject(err);
				return;
			}
			this.ws = ws;

			ws.onopen = () => {
				this.setState("connected");
				this.startPing();
				resolve();
			};
			ws.onmessage = (ev) => {
				this.handleFrame(ev.data);
			};
			ws.onerror = (ev: unknown) => {
				// `ws` puts the actual error on `ev.error` for the event
				// variant. Fall back to ev.message / String(ev).
				const err = (ev as { error?: unknown })?.error ?? ev;
				const msg = err instanceof Error ? err.message : String(err);
				this.setState("error", msg);
			};
			// `ws` exposes HTTP-level responses (e.g. 4xx / 5xx) on
			// `unexpected-response` before the WS handshake completes.
			// Node 22's globalThis.WebSocket does NOT do this — the whole
			// reason we use `ws` for the default impl. Surface the status
			// in the error state so operators don't have to dig in Wireshark.
			if (ws.onunexpectedResponse !== undefined) {
				ws.onunexpectedResponse = (
					_req: unknown,
					res: { statusCode?: number; statusMessage?: string; headers?: unknown },
				) => {
					this.setState(
						"error",
						`unexpected HTTP ${res.statusCode ?? "?"} ${res.statusMessage ?? ""} during WS upgrade`,
					);
				};
			}
			// `ws` and `globalThis.WebSocket`/`FakeWs` differ in onclose
			// arg shape: `ws` passes `(code, reason)` positional; the
			// others pass `({code, reason})`. Normalize via a wrapper.
			ws.onclose = ((arg1: unknown, arg2: unknown) => {
				let code = 1000;
				let reason: string | undefined;
				if (typeof arg1 === "number") {
					code = arg1;
					reason = typeof arg2 === "string" ? arg2 : undefined;
				} else if (arg1 && typeof arg1 === "object") {
					const o = arg1 as { code?: number; reason?: string };
					code = typeof o.code === "number" ? o.code : code;
					reason = o.reason;
				}
				void reason; // reason is currently unused; reserved for future logging
				this.stopPing();
				if (this.state !== "error") this.setState("disconnected");
				void code;
			}) as WebSocketLike["onclose"];
		});
	}

	private startPing(): void {
		this.stopPing();
		this.pingTimer = setInterval(() => {
			if (!this.ws) return;
			try {
				this.ws.send(JSON.stringify({ type: "ping" }));
			} catch {
				/* socket may be down; onclose will fire */
			}
		}, this.opts.pingIntervalMs);
	}

	private stopPing(): void {
		if (this.pingTimer) {
			clearInterval(this.pingTimer);
			this.pingTimer = undefined;
		}
	}

	private handleFrame(data: unknown): void {
		// Server frames are JSON: {type, message_id, payload, ...}
		let parsed: { type?: string; message_id?: string; header?: unknown; event?: unknown };
		try {
			parsed = JSON.parse(String(data)) as typeof parsed;
		} catch {
			return;
		}
		if (parsed.type === "pong") return; // server responding to our ping
		if (parsed.type !== "event") return;

		// The actual event payload is nested. Shape (per Feishu docs):
		// {header: {event_type: "im.message.receive_v1", ...}, event: {message: {...}, sender: {...}}}
		const header = (parsed as { header?: { event_type?: string } }).header;
		const event = (parsed as { event?: Record<string, unknown> }).event;
		if (!header || header.event_type !== "im.message.receive_v1" || !event) return;

		const message = event.message as
			| {
					message_id?: string;
					chat_id?: string;
					chat_type?: string;
					root_id?: string;
					content?: string;
			  }
			| undefined;
		const sender = event.sender as { sender_id?: { open_id?: string } } | undefined;
		if (!message?.message_id || !message.chat_id) return;

		// Ack the inbound frame BEFORE notifying listeners. The Feishu
		// server uses ack frames to suppress its 3s redelivery retry; if
		// the ack send throws (socket already gone), onclose will fire
		// shortly and the consumer's messageId dedup handles the duplicate.
		// The frame-level message_id is what ack requires (per the Feishu
		// socket protocol), distinct from message.message_id which is the
		// event payload id.
		this.sendAck(parsed.message_id);

		let text = "";
		try {
			const content = message.content ? JSON.parse(message.content) : {};
			text = (content as { text?: string }).text ?? "";
		} catch {
			text = "";
		}

		for (const l of this.messageListeners) {
			l({
				chatId: message.chat_id,
				chatType: message.chat_type ?? "p2p",
				senderId: sender?.sender_id?.open_id ?? "",
				messageId: message.message_id,
				text,
				...(message.root_id ? { rootId: message.root_id } : {}),
			});
		}
	}

	/** Send an ack frame for an inbound event. Best-effort: a failed send
	 *  here just means the server will redeliver, and the consumer's
	 *  messageId dedup is responsible for that. */
	private sendAck(frameMessageId: string | undefined): void {
		if (!frameMessageId) return;
		const ws = this.ws;
		if (!ws || ws.readyState !== ws.OPEN) return;
		try {
			ws.send(JSON.stringify({ type: "ack", message_id: frameMessageId }));
		} catch {
			/* socket may be down; onclose will fire */
		}
	}

	/** Send a plain-text message back to a chat. Returns the new messageId. */
	async sendText(chatId: string, text: string): Promise<{ messageId: string }> {
		const token = await this.getTenantAccessToken();
		const res = await this.opts.fetchImpl(SEND_MESSAGE_URL, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json; charset=utf-8",
			},
			body: JSON.stringify({
				receive_id: chatId,
				msg_type: "text",
				content: JSON.stringify({ text }),
			}),
		});
		if (!res.ok) {
			throw new Error(`sendMessage HTTP ${res.status} ${res.statusText}`);
		}
		const json = (await res.json()) as {
			code: number;
			msg: string;
			data?: { message_id?: string };
		};
		if (json.code !== 0 || !json.data?.message_id) {
			throw new Error(`sendMessage feishu error code=${json.code} msg=${json.msg}`);
		}
		return { messageId: json.data.message_id };
	}

	/** Graceful close. */
	disconnect(): void {
		this.stopPing();
		this.cancelTokenRefresh();
		try {
			this.ws?.close(1000, "client-disconnect");
		} catch {
			/* socket already gone */
		}
		this.ws = null;
		this.setState("disconnected");
	}
}

/** Factory for the default (production) socket. Kept tiny so the
 *  mode layer can override it in tests. */
export function createFeishuSocket(creds: FeishuCredentials): FeishuSocket {
	return new FeishuSocket({ creds });
}
