/**
 * Fakes for feishu-chat-bot mode tests. We don't connect to a real
 * Feishu WS; instead we hand the mode a fake `FeishuSocket` that
 * captures sent messages and lets us drive inbound events.
 */

import { vi } from "vitest";
import type { FeishuInboundMessage, FeishuSocket, FeishuSocketState } from "./feishu-socket.ts";

export interface FakeFeishuSocket {
	onState(cb: (state: FeishuSocketState, errorMessage?: string) => void): () => void;
	onMessage(cb: (msg: FeishuInboundMessage) => void): () => void;
	connect(): Promise<void>;
	sendText(chatId: string, text: string): Promise<{ messageId: string }>;
	disconnect(): void;
	emitMessage(msg: FeishuInboundMessage): void;
	emitState(state: FeishuSocketState, errorMessage?: string): void;
	stateListeners: Array<(state: FeishuSocketState, errorMessage?: string) => void>;
	messageListeners: Array<(msg: FeishuInboundMessage) => void>;
	sentTexts: Array<{ chatId: string; text: string }>;
	/** Configure per-call sendText failure. null = never fails.
	 *  A function returning a string throws Error(msg); returning
	 *  null/undefined lets the call succeed normally. */
	sendTextShouldFail: ((chatId: string, text: string) => string | null) | null;
}

export function makeFakeFeishuSocket(): FakeFeishuSocket {
	const stateListeners: Array<(state: FeishuSocketState, errorMessage?: string) => void> = [];
	const messageListeners: Array<(msg: FeishuInboundMessage) => void> = [];
	const sentTexts: Array<{ chatId: string; text: string }> = [];
	const fake: FakeFeishuSocket = {
		stateListeners,
		messageListeners,
		sentTexts,
		sendTextShouldFail: null,
		onState(cb) {
			stateListeners.push(cb);
			return () => {
				const i = stateListeners.indexOf(cb);
				if (i >= 0) stateListeners.splice(i, 1);
			};
		},
		onMessage(cb) {
			messageListeners.push(cb);
			return () => {
				const i = messageListeners.indexOf(cb);
				if (i >= 0) messageListeners.splice(i, 1);
			};
		},
		async connect() {
			/* immediate */
		},
		async sendText(chatId, text) {
			const fail = fake.sendTextShouldFail?.(chatId, text);
			if (fail) throw new Error(fail);
			sentTexts.push({ chatId, text });
			return { messageId: `om_${Math.random().toString(36).slice(2, 10)}` };
		},
		disconnect() {
			/* no-op */
		},
		emitMessage(msg) {
			for (const l of messageListeners) l(msg);
		},
		emitState(state, errorMessage) {
			for (const l of stateListeners) l(state, errorMessage);
		},
	};
	return fake;
}

/** Build a fake `AgentSession` that records prompt() calls and returns
 *  a script of assistant messages after each prompt. */
export function makeFakeSession(scriptedReplies: string[]) {
	const messages: Array<{ role: string; content: unknown }> = [];
	const promptSpy = vi.fn(async (text: string) => {
		const reply = scriptedReplies.shift() ?? "(no scripted reply)";
		messages.push({ role: "user", content: text });
		messages.push({ role: "assistant", content: reply });
	});
	const disposeSpy = vi.fn();
	const session = {
		state: { messages },
		subscribe: vi.fn(() => () => {}),
		prompt: promptSpy,
		dispose: disposeSpy,
	};
	const runtime = {
		session,
		dispose: vi.fn(async () => {}),
	};
	return { session, runtime, promptSpy, disposeSpy, messages };
}
