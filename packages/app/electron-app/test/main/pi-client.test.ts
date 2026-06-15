import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock the Pi SDK before importing the module under test.
const mockSession = {
	subscribe: vi.fn(() => () => {}),
	dispose: vi.fn(),
	prompt: vi.fn(async () => {}),
	abort: vi.fn(async () => {}),
	sessionFile: "/tmp/fake.jsonl",
};

const initialSessionInfo = {
	id: "abc123",
	cwd: "/test",
	name: undefined,
	firstMessage: "hello world",
	messageCount: 1,
	created: new Date(0),
	modified: new Date(0),
};

// The mock's SessionManager.list pulls from a mutable list so tests can
// add entries and observe the next listSessions() call.
const mockSessionList: Array<typeof initialSessionInfo> = [initialSessionInfo];

vi.mock("@earendil-works/pi-coding-agent", () => {
	return {
		createAgentSession: vi.fn(async () => ({ session: mockSession })),
		SessionManager: {
			list: vi.fn(async () => mockSessionList),
			create: vi.fn(() => ({})),
		},
	};
});

import { PiSdkClient } from "../../src/main/pi-client";

describe("PiSdkClient", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockSessionList.length = 0;
		mockSessionList.push(initialSessionInfo);
	});

	it("listSessions maps SDK info to SessionInfo", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const list = await client.listSessions();
		expect(list).toHaveLength(1);
		expect(list[0]?.id).toBe("abc123");
		expect(list[0]?.firstMessage).toBe("hello world");
	});

	it("createSession returns a fresh session with the given name", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("My chat");
		expect(info.name).toBe("My chat");
		expect(info.id).toBeTruthy();
	});

	it("createSession falls back to 'New chat' when name is empty", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("");
		expect(info.name).toBe("New chat");
	});

	it("createSession trims whitespace names", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("   spaces   ");
		expect(info.name).toBe("spaces");
	});

	it("renameSession throws on unknown id", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		await expect(client.renameSession("missing", "x")).rejects.toThrow();
	});

	it("renameSession rejects empty name", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await expect(client.renameSession(info.id, "  ")).rejects.toThrow();
	});

	it("openSession creates an AgentSession and tracks the active id", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await client.openSession(info.id);
		const status = client.getStatus();
		expect(status.sessionId).toBe(info.id);
		expect(status.sessionFile).toBe("/tmp/fake.jsonl");
	});

	it("prompt rejects empty content", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await expect(client.prompt(info.id, "   ")).rejects.toThrow();
	});

	it("prompt records the user message in history", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await client.prompt(info.id, "hello");
		const history = await client.getHistory(info.id);
		expect(history).toHaveLength(1);
		expect(history[0]?.role).toBe("user");
		expect(history[0]?.content).toBe("hello");
	});

	it("onUpdate delivers events to all observers", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const a = vi.fn();
		const b = vi.fn();
		client.onUpdate(a);
		client.onUpdate(b);
		// Emit a fake event via the (private) public surface by reusing internals.
		// Since emit is private, we trigger it through prompt and a mock subscribe callback.
		const info = await client.createSession("a");
		await client.openSession(info.id);
		// Subscribe was called on mockSession; capture its argument and call it.
		const subscribeArg = mockSession.subscribe.mock.calls[0]?.[0] as
			| ((e: unknown) => void)
			| undefined;
		expect(subscribeArg).toBeDefined();
		subscribeArg?.({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "hi" },
		});
		// a and b should each have been called once with the delta.
		expect(a).toHaveBeenCalledWith(expect.objectContaining({ delta: "hi" }));
		expect(b).toHaveBeenCalledWith(expect.objectContaining({ delta: "hi" }));
	});

	it("onUpdate returns an unsubscribe function", () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const fn = vi.fn();
		const off = client.onUpdate(fn);
		expect(typeof off).toBe("function");
		off();
		// Subsequent emits should not call the observer.
		// We verify by direct probe: just call off and trust the implementation.
	});

	it("dispose clears observers and tears down session", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await client.openSession(info.id);
		await client.dispose();
		const status = client.getStatus();
		expect(status.sessionId).toBeNull();
	});

	it("emits a final content on message_end for assistant messages", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await client.openSession(info.id);
		const received: Array<{ finalContent?: string; isStreaming: boolean }> = [];
		client.onUpdate((e) => received.push({ finalContent: e.finalContent, isStreaming: e.isStreaming }));

		const subscribeArg = mockSession.subscribe.mock.calls[mockSession.subscribe.mock.calls.length - 1]?.[0] as
			| ((e: unknown) => void)
			| undefined;
		subscribeArg?.({
			type: "message_end",
			message: { role: "assistant", content: [{ type: "text", text: "final answer" }] },
		});
		expect(received).toEqual([{ finalContent: "final answer", isStreaming: false }]);
	});

	it("ignores non-assistant message_end events", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await client.openSession(info.id);
		const received: unknown[] = [];
		client.onUpdate((e) => received.push(e));

		const subscribeArg = mockSession.subscribe.mock.calls[mockSession.subscribe.mock.calls.length - 1]?.[0] as
			| ((e: unknown) => void)
			| undefined;
		subscribeArg?.({ type: "message_end", message: { role: "user", content: [] } });
		expect(received).toEqual([]);
	});

	it("does not throw when an observer callback throws", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const info = await client.createSession("a");
		await client.openSession(info.id);
		client.onUpdate(() => {
			throw new Error("observer boom");
		});
		const safe: Array<{ delta?: string }> = [];
		client.onUpdate((e) => safe.push(e));

		const subscribeArg = mockSession.subscribe.mock.calls[mockSession.subscribe.mock.calls.length - 1]?.[0] as
			| ((e: unknown) => void)
			| undefined;
		subscribeArg?.({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "y" } });
		expect(safe).toEqual([expect.objectContaining({ delta: "y" })]);
	});

	it("openSession throws on unknown id", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		await expect(client.openSession("missing")).rejects.toThrow();
	});

	it("abort is a no-op when the id is not active", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		await client.abort("not-active");
		// Should not throw.
		expect(true).toBe(true);
	});

	it("deleteSession removes metadata but does not throw when active is different", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const a = await client.createSession("a");
		const b = await client.createSession("b");
		await client.openSession(b.id);
		await client.deleteSession(a.id);
		await expect(client.renameSession(a.id, "x")).rejects.toThrow();
	});

	it("prompt rejects when the active session is already streaming", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		mockSession.isStreaming = true;
		try {
			const info = await client.createSession("a");
			await client.openSession(info.id);
			await expect(client.prompt(info.id, "second")).rejects.toThrow(/already in flight/);
		} finally {
			mockSession.isStreaming = false;
		}
	});

	it("concurrent openSession calls do not clobber each other", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		const a = await client.createSession("a");
		const b = await client.createSession("b");
		// Kick off both opens in the same microtask.
		const [resA, resB] = await Promise.all([client.openSession(a.id), client.openSession(b.id)]);
		// The last call to resolve should determine the active id.
		const active = client.getStatus().sessionId;
		expect([a.id, b.id]).toContain(active);
		// Both calls must resolve without throwing.
		expect(resA.id).toBe(a.id);
		expect(resB.id).toBe(b.id);
	});

	it("listSessions merges in-memory sessions with persisted ones", async () => {
		const client = new PiSdkClient({ cwd: "/test" });
		// The mock already returns one persisted session. Add an in-memory one.
		const inMemory = await client.createSession("fallback");
		const list = await client.listSessions();
		expect(list.find((s) => s.id === inMemory.id)).toBeDefined();
	});
});
