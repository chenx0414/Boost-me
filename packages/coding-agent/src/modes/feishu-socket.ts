/**
 * Feishu WebSocket long-connection client.
 *
 * Hand-rolled — we deliberately do NOT depend on `@larksuiteoapi/node-sdk`
 * (not in node_modules for this repo and the goal forbids new deps).
 *
 * Protocol summary (Feishu open platform, "socket" transport):
 *   1. POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal
 *      with {app_id, app_secret} → {code, msg, tenant_access_token, expire}
 *   2. Open WebSocket to
 *      wss://open.feishu.cn/open-apis/socket/v1/connect?access_token=<token>
 *   3. Server sends JSON frames {type, message_id, ...}; client pings every
 *      ~30s and pongs to keep the connection alive.
 *   4. Inbound events of type "event" with header.event_type
 *      "im.message.receive_v1" carry the user message.
 *   5. Outbound messages use the REST API
 *      POST /open-apis/im/v1/messages?receive_id_type=chat_id
 *      with {receive_id, msg_type:"text", content:"{\"text\":\"...\"}"} and
 *      an Authorization: Bearer <tenant_access_token> header.
 *
 * The WebSocket class is injected (default = globalThis.WebSocket, which
 * is available in Node 22) and the fetch function is injected (default =
 * globalThis.fetch). Tests pass in fakes to drive state without network.
 */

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

/** Minimal WebSocket-like interface — covers Node 22's globalThis.WebSocket. */
export interface WebSocketLike {
	readonly readyState: number;
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev: { code: number; reason?: string }) => void) | null;
	onerror: ((ev: unknown) => void) | null;
	onping?: ((ev: unknown) => void) | null;
	send(data: string): void;
	close(code?: number, reason?: string): void;
	readonly OPEN: number;
}

export const TENANT_TOKEN_URL =
	"https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
export const SOCKET_URL = "wss://open.feishu.cn/open-apis/socket/v1/connect";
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
	private opts: Required<Omit<FeishuSocketOptions, "onState" | "onMessage" | "creds">> & {
		creds: FeishuCredentials;
	};
	/** Tracked in-flight token requests to dedupe concurrent calls. */
	private tokenRequest: Promise<string> | undefined;

	constructor(opts: FeishuSocketOptions) {
		this.opts = {
			creds: opts.creds,
			WebSocketImpl:
				opts.WebSocketImpl ??
				((url: string) => {
					// Default: Node 22's globalThis.WebSocket. We cast the
					// result to WebSocketLike because the standard `WebSocket`
					// type's event types (Event vs unknown) differ from our
					// local interface; at runtime the shape matches.
					return new globalThis.WebSocket(url) as unknown as WebSocketLike;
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
		// Cache until the server-stated expiry passes. We deliberately
		// do NOT refresh at 80% of lifetime: the token is only sent on
		// the WS connect URL and on the REST Authorization header, both
		// short-lived calls; if the server revokes early, the next
		// REST call returns 99991663 and we surface that error to the
		// caller (it should re-trigger connect or surface to the user).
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
			this.tokenExpiresAt = Date.now() + (json.expire ?? 7200) * 1000;
			return this.token;
		})();

		try {
			return await this.tokenRequest;
		} finally {
			this.tokenRequest = undefined;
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
			ws.onerror = (ev) => {
				const msg = ev instanceof Error ? ev.message : "websocket error";
				this.setState("error", msg);
			};
			ws.onclose = () => {
				this.stopPing();
				if (this.state !== "error") this.setState("disconnected");
			};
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
		let parsed: { type?: string; header?: unknown; event?: unknown };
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
