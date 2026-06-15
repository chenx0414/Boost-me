/**
 * Fakes for testing feishu-socket.ts without network access.
 */
import { vi } from "vitest";
import type { WebSocketLike } from "./feishu-socket.ts";

export interface FakeWs extends Omit<WebSocketLike, "readyState" | "OPEN"> {
	readyState: number;
	OPEN: number;
	emitOpen(): void;
	emitMessage(data: unknown): void;
	emitClose(code?: number, reason?: string): void;
	emitError(err: unknown): void;
	sentFrames: string[];
	pingFrames: string[];
}

const WS_OPEN = 1;

export function makeFakeWebSocket(): FakeWs {
	const ws: FakeWs = {
		readyState: 0,
		OPEN: WS_OPEN,
		sentFrames: [],
		pingFrames: [],
		onopen: null,
		onmessage: null,
		onclose: null,
		onerror: null,
		onping: null,
		send(data) {
			ws.sentFrames.push(String(data));
			try {
				const parsed = JSON.parse(String(data)) as { type?: string };
				if (parsed.type === "ping") ws.pingFrames.push(String(data));
			} catch {
				/* not JSON */
			}
		},
		close(code = 1000, reason = "test") {
			ws.readyState = 3;
			ws.onclose?.({ code, reason });
		},
		emitOpen() {
			ws.readyState = WS_OPEN;
			ws.onopen?.(undefined);
		},
		emitMessage(data) {
			ws.onmessage?.({ data });
		},
		emitClose(code = 1000, reason = "test") {
			ws.readyState = 3;
			ws.onclose?.({ code, reason });
		},
		emitError(err) {
			ws.onerror?.(err);
		},
	};
	return ws;
}

export interface FakeFetchResponse {
	ok: boolean;
	status: number;
	statusText: string;
	json(): Promise<unknown>;
}

export function makeFakeFetch(responses: FakeFetchResponse[]): typeof fetch & {
	spy: ReturnType<typeof vi.fn>;
} {
	let i = 0;
	const spy = vi.fn(async (_url: unknown, _init?: unknown) => {
		const r = responses[i] ?? responses[responses.length - 1];
		if (!r) throw new Error("fake fetch: no response configured");
		if (i < responses.length - 1) i++;
		return r as unknown as Response;
	});
	// The returned object IS the vi.fn; attaching `.spy` as an alias
	// keeps the test-side API ergonomic (both `fetchImpl.mock.calls` and
	// `fetchImpl.spy.mock.calls` work).
	const wrapped = spy as unknown as typeof fetch & { spy: ReturnType<typeof vi.fn> };
	wrapped.spy = spy;
	return wrapped;
}

export function okJson(body: unknown): FakeFetchResponse {
	return {
		ok: true,
		status: 200,
		statusText: "OK",
		json: async () => body,
	};
}

export function errorJson(status: number, body: unknown): FakeFetchResponse {
	return {
		ok: false,
		status,
		statusText: String(status),
		json: async () => body,
	};
}
