import type { ChatMessage, MessageRole, ToolCall } from "./api";

/** Helper to mint a short id without external deps. */
export function newId(): string {
	// 8 hex chars of randomness is enough for a single session message id.
	return Math.random().toString(16).slice(2, 10);
}

export function makeUserMessage(content: string, now = Date.now()): ChatMessage {
	return { id: newId(), role: "user", content, createdAt: now };
}

export function makeAssistantMessage(
	content: string,
	options: { id?: string; toolCalls?: ToolCall[]; now?: number } = {},
): ChatMessage {
	return {
		id: options.id ?? newId(),
		role: "assistant",
		content,
		toolCalls: options.toolCalls,
		createdAt: options.now ?? Date.now(),
	};
}

export function isAssistant(role: MessageRole): boolean {
	return role === "assistant";
}
