import type { ChatMessage, ChatUpdateEvent, MessageRole } from "./api";
import { newId } from "./messages";

/**
 * Pure reducer that turns a stream of ChatUpdateEvents + user sends
 * into a stable list of messages suitable for rendering.
 *
 * The renderer dispatches:
 *   - { type: "send", content }    when the user submits text
 *   - { type: "update", event }    when the main process streams an update
 *   - { type: "reset" }            when the active session is switched
 *   - { type: "hydrate", messages } when chat history is loaded
 */
export type ChatAction =
	| { type: "send"; content: string; now?: number }
	| { type: "update"; event: ChatUpdateEvent }
	| { type: "reset" }
	| { type: "hydrate"; messages: ChatMessage[] };

export interface ChatState {
	messages: ChatMessage[];
	/** Id of the assistant message currently receiving streaming updates. */
	streamingMessageId: string | null;
	/** True while the model is producing tokens. */
	isStreaming: boolean;
}

export const initialChatState: ChatState = {
	messages: [],
	streamingMessageId: null,
	isStreaming: false,
};

function findAssistantIndex(messages: ChatMessage[], id: string): number {
	return messages.findIndex((m) => m.role === "assistant" && m.id === id);
}

function appendToolCall(message: ChatMessage, toolCall: import("./api").ToolCall): ChatMessage {
	const toolCalls: import("./api").ToolCall[] = [...(message.toolCalls ?? []), toolCall];
	return { ...message, toolCalls };
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
	switch (action.type) {
		case "hydrate": {
			return { messages: [...action.messages], streamingMessageId: null, isStreaming: false };
		}
		case "reset": {
			return initialChatState;
		}
		case "send": {
			const userMessage: ChatMessage = {
				id: newId(),
				role: "user",
				content: action.content,
				createdAt: action.now ?? Date.now(),
			};
			return { ...state, messages: [...state.messages, userMessage], isStreaming: true };
		}
		case "update": {
			const { event } = action;
			const idx = findAssistantIndex(state.messages, event.messageId);
			// First event for this message: append a stub. We do this for
			// every event type (text delta, tool call) — not just text
			// deltas — so a turn whose first event is a tool call still
			// gets an assistant row.
			if (idx === -1) {
				const stub: ChatMessage = {
					id: event.messageId,
					role: "assistant",
					content: event.delta ?? "",
					toolCalls: event.toolCall ? [event.toolCall] : undefined,
					createdAt: Date.now(),
				};
				return {
					messages: [...state.messages, stub],
					streamingMessageId: event.messageId,
					isStreaming: event.isStreaming,
				};
			}
			const existing = state.messages[idx];
			if (!existing) {
				return state;
			}
			let next: ChatMessage = existing;
			if (typeof event.delta === "string" && event.delta.length > 0) {
				next = { ...next, content: next.content + event.delta };
			}
			if (event.toolCall) {
				next = appendToolCall(next, event.toolCall);
			}
			if (typeof event.finalContent === "string") {
				next = { ...next, content: event.finalContent };
			}
			const messages = state.messages.slice();
			messages[idx] = next;
			return {
				messages,
				streamingMessageId: event.isStreaming ? event.messageId : null,
				isStreaming: event.isStreaming,
			};
		}
		default: {
			// Unknown action: return the current state unchanged so callers
			// passing a wrong shape don't crash the UI.
			return state;
		}
	}
}

/** Helper used by tests to derive a stable assistant id for a session. */
export function assistantIdFor(sessionId: string): string {
	return `${sessionId}-assistant`;
}

/** True if the role is "user" or "assistant" - used for input validation. */
export function isChatRole(role: string): role is MessageRole {
	return role === "user" || role === "assistant" || role === "system";
}
