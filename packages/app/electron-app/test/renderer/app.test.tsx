// @vitest-environment happy-dom
import { describe, expect, it, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { App } from "../../src/renderer/App";
import { installFakeApi, type FakeApiOptions } from "./fake-api";

function bootApp(options: FakeApiOptions = {}): void {
	const api = installFakeApi(options);
	void api.session.list();
	render(<App />);
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("App integration", () => {
	it("renders the chat view by default with the Boost-me brand", async () => {
		bootApp();
		await waitFor(() => expect(screen.getByLabelText("Boost-me")).toBeInTheDocument());
		expect(screen.getByTestId("chat-view")).toBeInTheDocument();
		expect(screen.getByTestId("sidebar")).toBeInTheDocument();
		expect(screen.getByLabelText("聊天")).toBeInTheDocument();
	});

	it("switches to the settings view when the 设置 nav is clicked", async () => {
		bootApp();
		await waitFor(() => screen.getByLabelText("设置"));
		fireEvent.click(screen.getByLabelText("设置"));
		await waitFor(() => expect(screen.getByTestId("settings-view")).toBeInTheDocument());
	});

	it("switches to the sessions view when the 会话 nav is clicked", async () => {
		bootApp();
		await waitFor(() => screen.getByLabelText("会话"));
		fireEvent.click(screen.getByLabelText("会话"));
		await waitFor(() => expect(screen.getByTestId("sessions-view")).toBeInTheDocument());
	});

	it("switches to the agent view when the AGENT nav is clicked", async () => {
		bootApp();
		await waitFor(() => screen.getByLabelText("AGENT"));
		fireEvent.click(screen.getByLabelText("AGENT"));
		await waitFor(() => expect(screen.getByTestId("agent-view")).toBeInTheDocument());
	});

	it("switches back to chat when the 聊天 nav is clicked", async () => {
		bootApp();
		await waitFor(() => screen.getByLabelText("设置"));
		fireEvent.click(screen.getByLabelText("设置"));
		await waitFor(() => screen.getByLabelText("聊天"));
		fireEvent.click(screen.getByLabelText("聊天"));
		await waitFor(() => expect(screen.getByTestId("chat-view")).toBeInTheDocument());
	});

	it("creates a new session when '+ 新对话' is clicked in the sessions view", async () => {
		bootApp();
		await waitFor(() => screen.getByLabelText("会话"));
		fireEvent.click(screen.getByLabelText("会话"));
		await waitFor(() => screen.getByTestId("sessions-view"));
		await waitFor(() => screen.getByTestId("sessions-new"));
		fireEvent.click(screen.getByTestId("sessions-new"));
		// After creation, switch back to the chat view and check that the
		// composer is enabled (it requires an active session).
		await waitFor(() => screen.getByLabelText("聊天"));
		fireEvent.click(screen.getByLabelText("聊天"));
		await waitFor(() => {
			const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
			expect(composer).not.toBeDisabled();
		});
	});

	it("sends a message through the chat composer", async () => {
		bootApp({
			sessions: [{
				id: "s1",
				name: "First",
				cwd: "/t",
				createdAt: 0,
				modifiedAt: 0,
				messageCount: 0,
				firstMessage: "",
			}],
		});
		// Wait for App to hydrate and pick the session.
		await waitFor(() => {
			const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
			expect(composer).not.toBeDisabled();
		});
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;
		fireEvent.change(composer, { target: { value: "hello world" } });
		fireEvent.click(screen.getByTestId("send-button"));
		await waitFor(() => {
			const api = (globalThis as unknown as { window: { api: { _fired: { send: Array<{ id: string; content: string }> } } } }).window.api;
			expect(api._fired.send).toEqual([{ id: "s1", content: "hello world" }]);
		});
	});

	it("surfaces an error pill when an API call fails", async () => {
		const api = installFakeApi({});
		// Force list() to return an error envelope.
		api.session.list = async () => ({ ok: false, error: "Server gone" });
		render(<App />);
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Server gone"));
	});

	it("aborts the current session when the 停止 button is clicked", async () => {
		const api = installFakeApi({
			sessions: [{
				id: "s1",
				name: "First",
				cwd: "/t",
				createdAt: 0,
				modifiedAt: 0,
				messageCount: 0,
				firstMessage: "",
			}],
		});
		let abortCalled = false;
		api.chat.abort = async () => {
			abortCalled = true;
			api._emit({ sessionId: "s1", messageId: "s1-assistant", isStreaming: false });
			return { ok: true, data: true as const };
		};
		render(<App />);
		await waitFor(() => screen.getByTestId("composer"));
		// Mark session as streaming by emitting an event.
		api._emit({ sessionId: "s1", messageId: "s1-assistant", delta: "thinking", isStreaming: true });
		await waitFor(() => screen.getByTestId("stop-button"));
		fireEvent.click(screen.getByTestId("stop-button"));
		await waitFor(() => expect(abortCalled).toBe(true));
	});

	it("toggles the sidebar collapsed state and persists it", async () => {
		bootApp();
		await waitFor(() => screen.getByTestId("sidebar"));
		const toggle = await screen.findByTestId("sidebar-collapse-toggle");
		const sidebar = screen.getByTestId("sidebar");
		expect(sidebar).not.toHaveClass("collapsed");
		fireEvent.click(toggle);
		await waitFor(() => expect(screen.getByTestId("sidebar")).toHaveClass("collapsed"));
		expect(localStorage.getItem("boost-me.sidebar.collapsed")).toBe("true");
		fireEvent.click(toggle);
		await waitFor(() => expect(screen.getByTestId("sidebar")).not.toHaveClass("collapsed"));
		expect(localStorage.getItem("boost-me.sidebar.collapsed")).toBe("false");
	});

	it("deletes a session and falls back to another", async () => {
		const api = installFakeApi({
			sessions: [
				{ id: "s1", name: "A", cwd: "/t", createdAt: 0, modifiedAt: 0, messageCount: 0, firstMessage: "" },
				{ id: "s2", name: "B", cwd: "/t", createdAt: 0, modifiedAt: 1, messageCount: 0, firstMessage: "" },
			],
		});
		render(<App />);
		await waitFor(() => screen.getByTestId("composer"));
		// Switch to the sessions view to access the delete button (chat view
		// composer is unrelated — sessions render in the Sessions tab).
		fireEvent.click(screen.getByLabelText("会话"));
		await waitFor(() => screen.getByTestId("sessions-view"));
		// Click delete on the active session.
		fireEvent.click(screen.getByLabelText("删除 A"));
		await waitFor(() => expect(api._fired.delete).toEqual(["s1"]));
	});

	it("renames a session", async () => {
		const api = installFakeApi({
			sessions: [
				{ id: "s1", name: "Old", cwd: "/t", createdAt: 0, modifiedAt: 0, messageCount: 0, firstMessage: "" },
			],
		});
		render(<App />);
		await waitFor(() => expect(screen.getAllByText("Old").length).toBeGreaterThan(0));
		// Switch to the sessions view to access the rename button.
		fireEvent.click(screen.getByLabelText("会话"));
		await waitFor(() => screen.getByTestId("sessions-view"));
		// Click the rename button.
		fireEvent.click(screen.getByLabelText("重命名 Old"));
		const input = document.querySelector(".rename-input") as HTMLInputElement;
		fireEvent.change(input, { target: { value: "Renamed" } });
		fireEvent.keyDown(input, { key: "Enter" });
		await waitFor(() => expect(screen.getAllByText("Renamed").length).toBeGreaterThan(0));
	});

	it("renders two separate assistant bubbles for two consecutive turns", async () => {
		const api = installFakeApi({
			sessions: [{
				id: "s1",
				name: "Two turns",
				cwd: "/t",
				createdAt: 0,
				modifiedAt: 0,
				messageCount: 0,
				firstMessage: "",
			}],
		});
		render(<App />);
		await waitFor(() => screen.getByTestId("composer"));
		const composer = screen.getByTestId("composer") as HTMLTextAreaElement;

		// Turn 1: user "hi" -> assistant "first reply"
		fireEvent.change(composer, { target: { value: "hi" } });
		fireEvent.click(screen.getByTestId("send-button"));
		await waitFor(() => expect(api._fired.send.length).toBe(1));
		api._emit({ sessionId: "s1", messageId: "turn-1", delta: "first reply", isStreaming: true });
		api._emit({ sessionId: "s1", messageId: "turn-1", finalContent: "first reply", isStreaming: false });
		await waitFor(() => expect(screen.getByText("first reply")).toBeInTheDocument());

		// Turn 2: user "how are u" -> assistant "second reply" with a
		// DIFFERENT messageId (this is what the pi-client fix guarantees).
		fireEvent.change(composer, { target: { value: "how are u" } });
		fireEvent.click(screen.getByTestId("send-button"));
		await waitFor(() => expect(api._fired.send.length).toBe(2));
		api._emit({ sessionId: "s1", messageId: "turn-2", delta: "second reply", isStreaming: true });
		api._emit({ sessionId: "s1", messageId: "turn-2", finalContent: "second reply", isStreaming: false });
		await waitFor(() => expect(screen.getByText("second reply")).toBeInTheDocument());

		// Both bubbles must be present in the DOM, each in its own <li>.
		const bubbles = screen.getAllByTestId("message");
		expect(bubbles).toHaveLength(4);
		expect(bubbles.map((b) => b.textContent)).toEqual([
			"userhi",
			"assistantfirst reply",
			"userhow are u",
			"assistantsecond reply",
		]);
		// The two assistant bubbles should be distinct DOM nodes (keyed by
		// message id).
		const assistantBubbles = bubbles.filter((b) => b.classList.contains("message-assistant"));
		expect(assistantBubbles).toHaveLength(2);
		expect(assistantBubbles[0]).not.toBe(assistantBubbles[1]);
	});
});
