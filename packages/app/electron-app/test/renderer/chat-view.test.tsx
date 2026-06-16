// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { render, screen, fireEvent, createEvent, act } from "@testing-library/react";
import { ChatView, type ChatViewHandle } from "../../src/renderer/components/ChatView";
import { createRef } from "react";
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
	it("renders the empty state hero (中文) when no messages", () => {
		render(<ChatView messages={[]} isStreaming={false} session={session} onSend={() => {}} onAbort={() => {}} />);
		expect(screen.getByTestId("chat-empty")).toBeInTheDocument();
		expect(screen.getByText("今天我能帮你什么？")).toBeInTheDocument();
	});

	it("renders 6 suggestion pills in the empty state", () => {
		render(<ChatView messages={[]} isStreaming={false} session={session} onSend={() => {}} onAbort={() => {}} />);
		const labels = ["搜索网络", "设置提醒", "总结邮件", "写脚本", "定时任务", "分析数据"];
		for (const label of labels) {
			expect(screen.getByText(label)).toBeInTheDocument();
		}
	});

	it("writes the suggestion prompt into the composer when a pill is clicked", () => {
		render(<ChatView messages={[]} isStreaming={false} session={session} onSend={() => {}} onAbort={() => {}} />);
		fireEvent.click(screen.getByTestId("chat-suggestion-search"));
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		expect(composer.value).toMatch(/搜索/);
	});

	it("supports setText via the imperative handle", () => {
		const ref = createRef<ChatViewHandle>();
		render(<ChatView ref={ref} messages={[]} isStreaming={false} session={session} onSend={() => {}} onAbort={() => {}} />);
		act(() => {
			ref.current?.setText("hello from handle");
		});
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		expect(composer.value).toBe("hello from handle");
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
		// Use createEvent to attach shiftKey: true to the keyboard event
		// (fireEvent.keyDown's second arg spreads to the event, but
		// shiftKey has special handling on KeyboardEvent).
		const ev = createEvent.keyDown(composer, { key: "Enter", shiftKey: true });
		fireEvent(composer, ev);
		expect(sent).toBeNull();
	});

	it("disables the composer while streaming and shows the stop button", () => {
		render(<ChatView messages={[]} isStreaming={true} session={session} onSend={() => {}} onAbort={() => {}} />);
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		expect(composer).toBeDisabled();
		expect(screen.getByTestId("stop-button")).toBeInTheDocument();
		expect(screen.queryByTestId("send-button")).toBeNull();
	});

	it("does not double-send when the user clicks the send button twice", () => {
		// The first click sets draft="" via setState; by the time the second
		// click fires React has re-rendered, the button is disabled by the
		// `canSend` derived state, and fireEvent.click on a disabled button
		// is a no-op. So the assertion is meaningful even without any extra
		// ref-based debounce.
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

	it("uses 中文 placeholder when idle and 正在生成… when streaming", () => {
		const { rerender } = render(
			<ChatView messages={[]} isStreaming={false} session={session} onSend={() => {}} onAbort={() => {}} />,
		);
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		expect(composer.placeholder).toMatch(/输入消息/);

		rerender(<ChatView messages={[]} isStreaming={true} session={session} onSend={() => {}} onAbort={() => {}} />);
		expect(composer.placeholder).toMatch(/正在生成/);
	});
});
