/**
 * Minimal type declarations for the `ws` package.
 *
 * We only use `new WebSocket(url, opts)` and the resulting instance
 * has the legacy assignment surface (`onopen`, `onmessage`, etc.)
 * plus an `on("unexpected-response", cb)` EventEmitter for HTTP
 * errors during upgrade. We do NOT consume the full `ws` API
 * surface — declarations here are intentionally narrow.
 *
 * If `@types/ws` becomes a dep, delete this file and the build
 * will pick up the real types.
 */
declare module "ws" {
	interface WsOptions {
		handshakeTimeout?: number;
		perMessageDeflate?: boolean;
		agent?: import("node:https").Agent;
		[key: string]: unknown;
	}

	interface IncomingMessageLike {
		statusCode?: number;
		statusMessage?: string;
		headers?: unknown;
		on(event: "data", listener: (chunk: Buffer) => void): void;
		on(event: "end", listener: () => void): void;
	}

	interface WebSocketInstance {
		readonly readyState: number;
		readonly OPEN: number;
		onopen: ((ev: unknown) => void) | null;
		onmessage: ((ev: { data: unknown }) => void) | null;
		onclose: ((this: WebSocketInstance, code: number, reason: Buffer) => void) | null;
		onerror: ((ev: unknown) => void) | null;
		onunexpectedResponse:
			| ((req: unknown, res: IncomingMessageLike) => void)
			| null;
		send(data: string): void;
		close(code?: number, reason?: string): void;
		on(event: "open", listener: () => void): this;
		on(event: "message", listener: (data: Buffer | string, isBinary: boolean) => void): this;
		on(event: "close", listener: (code: number, reason: Buffer) => void): this;
		on(event: "error", listener: (err: Error) => void): this;
		on(event: "unexpected-response", listener: (req: unknown, res: IncomingMessageLike) => void): this;
		on(event: string, listener: (...args: unknown[]) => void): this;
	}

	class WebSocket {
		constructor(url: string, opts?: WsOptions);
		constructor(url: string, protocols?: string | string[], opts?: WsOptions);
	}

	export = WebSocket;
}
