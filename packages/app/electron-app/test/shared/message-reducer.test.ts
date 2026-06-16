import { describe, expect, it } from "vitest";
import {
	chatReducer,
	initialChatState,
	isChatRole,
	type ChatAction,
} from "../../src/shared/message-reducer";
import { assistantIdFor } from "../../src/shared/messages";
import type { ChatMessage, ChatUpdateEvent } from "../../src/shared/api";

function sendUpdate(overrides: Partial<ChatUpdateEvent> = {}): ChatUpdateEvent {
	return {
		sessionId: "sess-1",
		messageId: "sess-1-assistant",
		isStreaming: true,
		delta: "hello",
		...overrides,
	};
}

describe("chatReducer", () => {
	it("starts empty", () => {
		expect(initialChatState.messages).toEqual([]);
		expect(initialChatState.isStreaming).toBe(false);
	});

	it("appends a user message on send and marks streaming", () => {
		const next = chatReducer(initialChatState, { type: "send", content: "hi" });
		expect(next.messages).toHaveLength(1);
		expect(next.messages[0]?.role).toBe("user");
		expect(next.messages[0]?.content).toBe("hi");
		expect(next.isStreaming).toBe(true);
	});

	it("creates a stub assistant message on first update and accumulates deltas", () => {
		const afterSend = chatReducer(initialChatState, { type: "send", content: "hi" });
		const afterFirst = chatReducer(afterSend, { type: "update", event: sendUpdate({ delta: "Hel" }) });
		const afterSecond = chatReducer(afterFirst, { type: "update", event: sendUpdate({ delta: "lo!" }) });

		expect(afterSecond.messages).toHaveLength(2);
		const assistant = afterSecond.messages[1];
		expect(assistant?.role).toBe("assistant");
		expect(assistant?.content).toBe("Hello!");
		expect(afterSecond.streamingMessageId).toBe("sess-1-assistant");
	});

	it("appends tool calls to the assistant message", () => {
		let state = chatReducer(initialChatState, { type: "send", content: "go" });
		state = chatReducer(state, { type: "update", event: sendUpdate({ delta: "" }) });
		state = chatReducer(state, {
			type: "update",
			event: sendUpdate({ toolCall: { id: "t1", name: "read", arguments: { path: "/a" } } }),
		});
		const assistant = state.messages[1];
		expect(assistant?.toolCalls).toEqual([{ id: "t1", name: "read", arguments: { path: "/a" } }]);
	});

	it("replaces content with finalContent on stream end", () => {
		let state = chatReducer(initialChatState, { type: "send", content: "go" });
		state = chatReducer(state, { type: "update", event: sendUpdate({ delta: "draft" }) });
		state = chatReducer(state, {
			type: "update",
			event: sendUpdate({ finalContent: "final", isStreaming: false }),
		});
		const assistant = state.messages[1];
		expect(assistant?.content).toBe("final");
		expect(state.isStreaming).toBe(false);
		expect(state.streamingMessageId).toBeNull();
	});

	it("reset clears state", () => {
		let state = chatReducer(initialChatState, { type: "send", content: "x" });
		state = chatReducer(state, { type: "update", event: sendUpdate({ delta: "y" }) });
		const after = chatReducer(state, { type: "reset" });
		expect(after).toEqual(initialChatState);
	});

	it("hydrate replaces messages", () => {
		const msgs: ChatMessage[] = [
			{ id: "u1", role: "user", content: "hello", createdAt: 1 },
			{ id: "a1", role: "assistant", content: "hi", createdAt: 2 },
		];
		const after = chatReducer(initialChatState, { type: "hydrate", messages: msgs });
		expect(after.messages).toEqual(msgs);
		expect(after.isStreaming).toBe(false);
	});

	it("ignores updates for unknown assistant ids without crashing", () => {
		const after = chatReducer(initialChatState, {
			type: "update",
			event: { sessionId: "s", messageId: "unknown", delta: "x", isStreaming: true },
		});
		expect(after.messages).toHaveLength(1);
	});

	it("accumulates two consecutive turns into two separate assistant bubbles", () => {
		// Turn 1: user "hi" -> assistant "hello"
		let state = chatReducer(initialChatState, { type: "send", content: "hi" });
		state = chatReducer(state, { type: "update", event: sendUpdate({ messageId: "t1-a", delta: "hello" }) });
		state = chatReducer(state, {
			type: "update",
			event: sendUpdate({ messageId: "t1-a", finalContent: "hello", isStreaming: false }),
		});

		// Turn 2: user "how are u" -> assistant "great"
		state = chatReducer(state, { type: "send", content: "how are u" });
		state = chatReducer(state, { type: "update", event: sendUpdate({ messageId: "t2-a", delta: "great" }) });
		state = chatReducer(state, {
			type: "update",
			event: sendUpdate({ messageId: "t2-a", finalContent: "great", isStreaming: false }),
		});

		// 4 bubbles, in order, with the right content.
		expect(state.messages).toHaveLength(4);
		expect(state.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
		expect(state.messages.map((m) => m.content)).toEqual(["hi", "hello", "how are u", "great"]);
		expect(state.messages.map((m) => m.id)).toEqual([
			state.messages[0]!.id,
			"t1-a",
			state.messages[2]!.id,
			"t2-a",
		]);
		expect(state.isStreaming).toBe(false);
		expect(state.streamingMessageId).toBeNull();
	});
});

describe("isChatRole", () => {
	it("accepts user, assistant, system", () => {
		expect(isChatRole("user")).toBe(true);
		expect(isChatRole("assistant")).toBe(true);
		expect(isChatRole("system")).toBe(true);
	});
	it("rejects unknown roles", () => {
		expect(isChatRole("tool")).toBe(false);
		expect(isChatRole("")).toBe(false);
	});
});

describe("assistantIdFor", () => {
	it("composes id deterministically", () => {
		expect(assistantIdFor("abc")).toBe("abc-assistant");
	});
});

describe("action exhaustiveness", () => {
	it("returns the original state for unknown actions at runtime", () => {
		// Force a non-matching action via `as unknown as ChatAction`.
		const fake = { type: "bogus" } as unknown as ChatAction;
		const after = chatReducer(initialChatState, fake);
		expect(after).toBe(initialChatState);
	});
});
