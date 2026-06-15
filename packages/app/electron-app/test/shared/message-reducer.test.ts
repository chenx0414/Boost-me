import { describe, expect, it } from "vitest";
import {
	assistantIdFor,
	chatReducer,
	initialChatState,
	isChatRole,
	type ChatAction,
} from "../../src/shared/message-reducer";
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
