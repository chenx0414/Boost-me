import { describe, expect, it } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ChatView } from "../../src/renderer/components/ChatView";
import type { ChatMessage, SessionInfo } from "../../src/shared/api";

const session: SessionInfo = {
	id: "s1",
	name: "Test session",
	cwd: "/test",
	createdAt: 0,
	modifiedAt: 0,
	messageCount: 0,
	firstMessage: "",
};

const messages: ChatMessage[] = [
	{ id: "u1", role: "user", content: "hi there", createdAt: 0 },
	{ id: "a1", role: "assistant", content: "hello!", createdAt: 1 },
];

describe("ChatView", () => {
	it("renders the empty state when no messages", () => {
		render(<ChatView messages={[]} isStreaming={false} session={session} onSend={() => {}} onAbort={() => {}} />);
		expect(screen.getByText(/Start a conversation/i)).toBeInTheDocument();
	});

	it("renders user and assistant messages", () => {
		render(<ChatView messages={messages} isStreaming={false} session={session} onSend={() => {}} onAbort={() => {}} />);
		const list = screen.getAllByTestId("message");
		expect(list).toHaveLength(2);
		expect(list[0]).toHaveClass("message-user");
		expect(list[1]).toHaveClass("message-assistant");
	});

	it("sends a message when the send button is clicked", () => {
		let sent: string | null = null;
		render(
			<ChatView
				messages={[]}
				isStreaming={false}
				session={session}
				onSend={(content) => {
					sent = content;
				}}
				onAbort={() => {}}
			/>,
		);
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		fireEvent.change(composer, { target: { value: "hello" } });
		fireEvent.click(screen.getByTestId("send-button"));
		expect(sent).toBe("hello");
	});

	it("sends on Enter without shift", () => {
		let sent: string | null = null;
		render(
			<ChatView
				messages={[]}
				isStreaming={false}
				session={session}
				onSend={(content) => {
					sent = content;
				}}
				onAbort={() => {}}
			/>,
		);
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		fireEvent.change(composer, { target: { value: "world" } });
		fireEvent.keyDown(composer, { key: "Enter" });
		expect(sent).toBe("world");
	});

	it("does not send on Shift+Enter", () => {
		let sent: string | null = null;
		render(
			<ChatView
				messages={[]}
				isStreaming={false}
				session={session}
				onSend={(content) => {
					sent = content;
				}}
				onAbort={() => {}}
			/>,
		);
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		fireEvent.change(composer, { target: { value: "line" } });
		fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
		expect(sent).toBeNull();
	});

	it("disables the composer while streaming", () => {
		render(<ChatView messages={[]} isStreaming={true} session={session} onSend={() => {}} onAbort={() => {}} />);
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		expect(composer).toBeDisabled();
	});

	it("does not double-send within a single batch", () => {
		let calls = 0;
		render(
			<ChatView
				messages={[]}
				isStreaming={false}
				session={session}
				onSend={() => {
					calls += 1;
				}}
				onAbort={() => {}}
			/>,
		);
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		fireEvent.change(composer, { target: { value: "go" } });
		// Two rapid clicks before React re-renders.
		fireEvent.click(screen.getByTestId("send-button"));
		fireEvent.click(screen.getByTestId("send-button"));
		expect(calls).toBe(1);
	});
});
