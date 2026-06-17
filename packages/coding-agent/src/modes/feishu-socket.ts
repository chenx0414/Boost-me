/**
 * Feishu WebSocket long-connection client — thin wrapper over
 * `@larksuiteoapi/node-sdk`'s `LarkChannel`.
 *
 * The SDK owns the protocol details (the two-step handshake that
 * POSTs `/callback/ws/endpoint` to fetch a per-session URL, the WS
 * reconnection backoff, the ping/pong cadence, the JSON frame
 * parsing, the message-id dedup, the dispatch normalization to
 * `NormalizedMessage`). We only translate between the SDK's
 * `LarkChannel` event surface and the small shape this package's
 * other code (`feishu-chat-bot.ts` and its tests) expects.
 *
 * Rationale (2026-06-17): the original hand-rolled client used
 * `wss://open.feishu.cn/connection/ws` as a static endpoint, which
 * the Feishu server returns "The page does not exist." HTML for
 * (HTTP 200 + text/html). The legacy boost-me implementation uses
 * the official SDK and is verified to work; the SDK performs the
 * correct two-step connection via `/callback/ws/endpoint`. See
 * docs/implementation-notes.html §5.11 and §5.12 for the e2e
 * diagnosis.
 */

import { LarkChannel, LoggerLevel } from "@larksuiteoapi/node-sdk";
import type { NormalizedMessage } from "@larksuiteoapi/node-sdk";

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

/** Public options. Kept narrow on purpose: the SDK owns everything
 *  transport-related (reconnect, ping, ack). We just expose the
 *  knobs the caller actually needs (creds + logger). */
export interface FeishuSocketOptions {
	creds: FeishuCredentials;
	/** Optional logger; defaults to a stderr writer tagged `[feishu]`. */
	log?: (message: string) => void;
}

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
	private channel: LarkChannel | null = null;
	private readonly log: (m: string) => void;
	private readonly creds: FeishuCredentials;

	constructor(opts: FeishuSocketOptions) {
		this.log = opts.log ?? ((m: string) => process.stderr.write(`[feishu] ${m}\n`));
		this.creds = opts.creds;
	}

	getState(): FeishuSocketState {
		return this.state;
	}

	onState(cb: (state: FeishuSocketState, errorMessage?: string) => void): () => void {
		this.stateListeners.add(cb);
		return () => this.stateListeners.delete(cb);
	}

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

	async connect(): Promise<void> {
		if (this.state === "connected" || this.state === "connecting") return;
		this.setState("connecting");

		const channel = new LarkChannel({
			appId: this.creds.appId,
			appSecret: this.creds.appSecret,
			transport: "websocket",
			loggerLevel: LoggerLevel.error,
			handshakeTimeoutMs: 10_000,
		});
		this.channel = channel;

		// Bridge SDK events → our state machine. Subscribe BEFORE
		// connect() so we never miss the ready/error transition.
		channel.on("error", (err) => {
			const msg = err instanceof Error ? err.message : String(err);
			this.log(`socket state=error (${msg})`);
			this.setState("error", msg);
		});
		channel.on("reconnecting", () => {
			this.log("socket state=connecting (reconnecting)");
			this.setState("connecting");
		});
		channel.on("reconnected", () => {
			this.log("socket state=connected (reconnected)");
			this.setState("connected");
		});
		channel.on("message", (msg: NormalizedMessage) => {
			for (const l of this.messageListeners) l(toInbound(msg));
		});

		try {
			await channel.connect();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.setState("error", `connect failed: ${msg}`);
			throw err;
		}
		this.setState("connected");
	}

	async sendText(chatId: string, text: string): Promise<{ messageId: string }> {
		if (!this.channel) throw new Error("FeishuSocket: not connected");
		const result = await this.channel.send(chatId, { text });
		return { messageId: result.messageId };
	}

	/** Fire-and-forget: the SDK's `disconnect()` is async but
	 *  `feishu-chat-bot.ts` (and the fake in fakes.ts) treat this
	 *  as sync, so swallow the promise here. */
	disconnect(): void {
		if (!this.channel) {
			this.setState("disconnected");
			return;
		}
		const channel = this.channel;
		this.channel = null;
		void channel.disconnect().catch((err: unknown) => {
			const msg = err instanceof Error ? err.message : String(err);
			this.log(`disconnect error: ${msg}`);
		});
		this.setState("disconnected");
	}
}

/** Factory for the default (production) socket. Kept tiny so the
 *  mode layer can override it in tests. */
export function createFeishuSocket(creds: FeishuCredentials): FeishuSocket {
	return new FeishuSocket({ creds });
}

/** Translate an SDK `NormalizedMessage` to our `FeishuInboundMessage`.
 *  Exported for test re-use. */
function toInbound(msg: NormalizedMessage): FeishuInboundMessage {
	const chatType = typeof msg.chatType === "string" ? msg.chatType : "p2p";
	return {
		chatId: msg.chatId,
		chatType,
		senderId: msg.senderId,
		messageId: msg.messageId,
		text: msg.content,
		...(msg.rootId ? { rootId: msg.rootId } : {}),
	};
}
