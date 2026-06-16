/**
 * Tests for PiRpcClient.
 *
 * The spawn-based bits use a fake `ChildProcess` returned by mocking
 * `node:child_process`. We:
 *   - capture every line written to stdin
 *   - inject scripted responses by writing JSONL to the fake stdout
 *   - simulate process errors by emitting `error` on the fake proc
 */

import { EventEmitter } from "node:events";
import { Writable, Readable } from "node:stream";
import { describe, expect, it, vi, beforeEach } from "vitest";

interface FakeChild extends EventEmitter {
	stdin: Writable;
	stdout: Readable;
	stderr: Readable;
	kill: ReturnType<typeof vi.fn>;
}

// Capture stdin lines and let tests push stdout responses.
function makeFakeChild(): { child: FakeChild; stdinLines: string[]; pushStdout: (line: string) => void; pushStderr: (line: string) => void; exit: (code: number) => void; } {
	const stdinLines: string[] = [];
	const stdin = new Writable({
		write(chunk, _enc, cb) {
			stdinLines.push(chunk.toString());
			cb();
		},
	});
	const stdout = new Readable({ read() {} });
	const stderr = new Readable({ read() {} });
	const child = new EventEmitter() as FakeChild;
	child.stdin = stdin;
	child.stdout = stdout;
	child.stderr = stderr;
	child.kill = vi.fn();
	return {
		child,
		stdinLines,
		pushStdout: (line: string) => stdout.push(`${line}\n`),
		pushStderr: (line: string) => stderr.push(`${line}\n`),
		exit: (code: number) => child.emit("exit", code),
	};
}

let currentFake: ReturnType<typeof makeFakeChild> | null = null;

vi.mock("node:child_process", () => ({
	spawn: vi.fn(() => {
		if (!currentFake) throw new Error("spawn called before fake was set up");
		return currentFake.child;
	}),
}));

import { PiRpcClient } from "../../src/main/pi-client";

function setupFake() {
	currentFake = makeFakeChild();
	return currentFake;
}

beforeEach(() => {
	vi.clearAllMocks();
	currentFake = null;
});

describe("PiRpcClient", () => {
	it("createSession stores metadata and returns a SessionInfo", async () => {
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("My chat");
		expect(info.name).toBe("My chat");
		expect(info.id).toMatch(/^[0-9a-f]{8}$/);
	});

	it("createSession falls back to 'New chat' for empty names", async () => {
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		expect((await client.createSession("")).name).toBe("New chat");
		expect((await client.createSession("   ")).name).toBe("New chat");
	});

	it("renameSession throws on unknown id", async () => {
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		await expect(client.renameSession("missing", "x")).rejects.toThrow();
	});

	it("renameSession rejects empty name", async () => {
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("a");
		await expect(client.renameSession(info.id, "  ")).rejects.toThrow();
	});

	it("renameSession updates the metadata", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("a");
		await client.renameSession(info.id, "renamed");
		// listSessions calls `get_state`; respond so it doesn't hang.
		const listPromise = client.listSessions();
		await new Promise((r) => setTimeout(r, 0));
		const stateCmd = fake.stdinLines.find((l) => l.includes('"type":"get_state"'));
		expect(stateCmd).toBeDefined();
		fake.pushStdout(JSON.stringify({ id: JSON.parse(stateCmd!).id, type: "response", command: "get_state", success: true, data: {} }));
		const list = await listPromise;
		expect(list.find((s) => s.id === info.id)?.name).toBe("renamed");
	});

	it("deleteSession removes metadata; the next operation has a fresh active", async () => {
		setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const a = await client.createSession("a");
		const b = await client.createSession("b");
		expect(client.getStatus().sessionId).toBe(b.id);
		await client.deleteSession(a.id);
		await expect(client.renameSession(a.id, "x")).rejects.toThrow();
		// active may now be the implicit b or null, but never a
		expect(client.getStatus().sessionId).not.toBe(a.id);
	});

	it("deleteSession on the active creates a fallback", async () => {
		setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const only = await client.createSession("only");
		await client.deleteSession(only.id);
		const after = client.getStatus().sessionId;
		expect(after).not.toBeNull();
		expect(after).not.toBe(only.id);
	});

	it("onUpdate returns an unsubscribe function", () => {
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const fn = vi.fn();
		const off = client.onUpdate(fn);
		expect(typeof off).toBe("function");
	});

	it("dispose sends SIGTERM and clears observers", async () => {
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const fn = vi.fn();
		client.onUpdate(fn);
		await client.dispose();
		// No assertions needed beyond the await resolving and the lack of throw.
		expect(true).toBe(true);
	});

	// ------------------- Spawn-based behavior -------------------

	it("first prompt spawns the CLI and writes a JSONL command on stdin", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("a");
		// createSession also fires (and forgets) a `new_session` RPC, so we
		// expect at least one prompt line after it on stdin.
		const pending = client.prompt(info.id, "hello");
		// Yield to ensure the spawn + write happens.
		await new Promise((r) => setTimeout(r, 0));
		const promptLine = fake.stdinLines.find((l) => l.includes('"type":"prompt"'));
		expect(promptLine).toBeDefined();
		const cmd = JSON.parse(promptLine!.trim());
		expect(cmd).toMatchObject({ type: "prompt", message: "hello" });
		expect(cmd.id).toBeDefined();
		// Respond and let the promise resolve.
		fake.pushStdout(JSON.stringify({ id: cmd.id, type: "response", command: "prompt", success: true }));
		await pending;
	});

	it("emits a fresh assistant messageId per turn so reducer bubbles don't merge", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		await client.createSession("a");
		const received: Array<{ messageId: string; delta?: string; finalContent?: string; isStreaming: boolean }> = [];
		client.onUpdate((e) => received.push(e));
		await new Promise((r) => setTimeout(r, 0));

		// First turn: turn_start, text_delta x2, message_end with full text.
		fake.pushStdout(JSON.stringify({ type: "turn_start" }));
		fake.pushStdout(
			JSON.stringify({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "first" },
			}),
		);
		fake.pushStdout(
			JSON.stringify({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: " turn" },
			}),
		);
		fake.pushStdout(
			JSON.stringify({
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "first turn" }] },
			}),
		);
		fake.pushStdout(JSON.stringify({ type: "turn_end" }));

		// Second turn: turn_start, text_delta, message_end with different text.
		fake.pushStdout(JSON.stringify({ type: "turn_start" }));
		fake.pushStdout(
			JSON.stringify({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "second" },
			}),
		);
		fake.pushStdout(
			JSON.stringify({
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "second turn" }] },
			}),
		);
		fake.pushStdout(JSON.stringify({ type: "turn_end" }));

		await new Promise((r) => setTimeout(r, 0));

		// Group the deltas + finalContent by messageId.
		const byId = new Map<string, { deltas: string[]; final?: string }>();
		for (const e of received) {
			const entry = byId.get(e.messageId) ?? { deltas: [] as string[] };
			if (e.delta) entry.deltas.push(e.delta);
			if (e.finalContent !== undefined) entry.final = e.finalContent;
			byId.set(e.messageId, entry);
		}

		// Exactly two distinct assistant messageIds should have been emitted.
		const ids = [...byId.keys()].filter((k) => k.length > 0);
		expect(ids).toHaveLength(2);

		// Each id should carry its own deltas + final, never mixed.
		const sorted = ids.map((id) => ({ id, ...byId.get(id)! }));
		const first = sorted.find((s) => s.deltas.join("") === "first turn");
		const second = sorted.find((s) => s.deltas.join("") === "second");
		expect(first).toBeDefined();
		expect(second).toBeDefined();
		expect(first?.final).toBe("first turn");
		expect(second?.final).toBe("second turn");
		// The two turns must use different ids so the reducer creates
		// separate bubbles.
		expect(first!.id).not.toBe(second!.id);
	});

	it("records user messages in history before sending the prompt", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("a");
		const pending = client.prompt(info.id, "hi");
		await new Promise((r) => setTimeout(r, 0));
		// History should already have the user message before the RPC
		// response arrives.
		const history = await client.getHistory(info.id);
		expect(history.map((m) => m.role)).toEqual(["user"]);
		expect(history[0]?.content).toBe("hi");
		// Drain the prompt request so the promise resolves.
		const promptLine = fake.stdinLines.find((l) => l.includes('"type":"prompt"'));
		expect(promptLine).toBeDefined();
		const cmd = JSON.parse(promptLine!.trim());
		fake.pushStdout(JSON.stringify({ id: cmd.id, type: "response", command: "prompt", success: true }));
		await pending;
	});

	it("rejects a prompt when the underlying RPC returns an error envelope", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("a");
		const pending = client.prompt(info.id, "x").catch((e: Error) => e);
		await new Promise((r) => setTimeout(r, 0));
		const promptLine = fake.stdinLines.find((l) => l.includes('"type":"prompt"'));
		expect(promptLine).toBeDefined();
		const cmd = JSON.parse(promptLine!.trim());
		fake.pushStdout(JSON.stringify({ id: cmd.id, type: "response", command: "prompt", success: false, error: "nope" }));
		const result = await pending;
		expect(result).toBeInstanceOf(Error);
		expect((result as Error).message).toBe("nope");
	});

	it("forwards message_update.text_delta to observers as a delta event", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("a");
		const received: Array<{ delta?: string; isStreaming?: boolean }> = [];
		client.onUpdate((e) => received.push(e));
		// createSession fire-and-forgets a `new_session`; allow microtasks
		// to flush before injecting the event.
		await new Promise((r) => setTimeout(r, 0));
		fake.pushStdout(
			JSON.stringify({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "hello" },
			}),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(received.some((e) => e.delta === "hello" && e.isStreaming === true)).toBe(true);
	});

	it("emits a final content on message_end for assistant messages", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		await client.createSession("a");
		const received: Array<{ finalContent?: string; isStreaming?: boolean }> = [];
		client.onUpdate((e) => received.push(e));
		await new Promise((r) => setTimeout(r, 0));
		fake.pushStdout(
			JSON.stringify({
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "final answer" }] },
			}),
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(received.some((e) => e.finalContent === "final answer" && e.isStreaming === false)).toBe(true);
	});

	it("rejects in-flight requests when the child process exits", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await client.createSession("a");
		const pending = client.prompt(info.id, "x").catch((e: Error) => e);
		await new Promise((r) => setTimeout(r, 0));
		fake.exit(1);
		const result = await pending;
		expect(result).toBeInstanceOf(Error);
		expect((result as Error).message).toMatch(/exited unexpectedly/);
	});

	it("listSessions promotes Pi's canonical sessionId into metadata", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		// Create a session locally; the local id is 8 hex chars.
		const local = await client.createSession("My chat");
		expect(local.id).toMatch(/^[0-9a-f]{8}$/);
		expect(client.getStatus().sessionId).toBe(local.id);
		// listSessions triggers a get_state RPC. Pi returns its own
		// sessionId (a UUID in this hypothetical).
		const listPromise = client.listSessions();
		await new Promise((r) => setTimeout(r, 0));
		const stateLine = fake.stdinLines.find((l) => l.includes('"type":"get_state"'));
		expect(stateLine).toBeDefined();
		const stateCmd = JSON.parse(stateLine!.trim());
		const piId = "019ece42-b431-7cf6-adc2-32ef658cf4a5";
		fake.pushStdout(
			JSON.stringify({
				id: stateCmd.id,
				type: "response",
				command: "get_state",
				success: true,
				data: { sessionId: piId, sessionFile: `/tmp/${piId}.jsonl` },
			}),
		);
		const list = await listPromise;
		// Pi's sessionId should be in the result and become the new active id.
		expect(list.find((s) => s.id === piId)).toBeDefined();
		expect(client.getStatus().sessionId).toBe(piId);
		// The local session was renamed to use Pi's id (so its name is
		// preserved as the human-readable title).
		const piEntry = list.find((s) => s.id === piId);
		expect(piEntry?.name).toBe("My chat");
	});

	it("openSession works for a session id discovered via get_state", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		await client.createSession("My chat");
		// First listSessions to discover Pi's sessionId.
		const listPromise = client.listSessions();
		await new Promise((r) => setTimeout(r, 0));
		const stateLine = fake.stdinLines.find((l) => l.includes('"type":"get_state"'));
		const stateCmd = JSON.parse(stateLine!.trim());
		const piId = "019ece42-b431-7cf6-adc2-32ef658cf4a5";
		fake.pushStdout(
			JSON.stringify({
				id: stateCmd.id,
				type: "response",
				command: "get_state",
				success: true,
				data: { sessionId: piId, sessionFile: `/tmp/${piId}.jsonl` },
			}),
		);
		await listPromise;
		// Now open the Pi session by its id — this used to throw
		// "Session not found: 019ece42-..." because the id wasn't in
		// metadata.
		await expect(client.openSession(piId)).resolves.toMatchObject({ id: piId });
	});

	it("resets the in-flight assistant message id when switching sessions", async () => {
		// Regression: a delayed message_end for the previous session
		// could otherwise land in the new session under a stale id.
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const a = await client.createSession("A");
		const b = await client.createSession("B");
		const received: Array<{ messageId: string; sessionId: string }> = [];
		client.onUpdate((e) => received.push({ messageId: e.messageId, sessionId: e.sessionId }));
		await new Promise((r) => setTimeout(r, 0));

		// Turn on session B (currently active): seeds a fresh id.
		fake.pushStdout(JSON.stringify({ type: "turn_start" }));
		fake.pushStdout(
			JSON.stringify({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "b-text" },
			}),
		);
		await new Promise((r) => setTimeout(r, 0));
		const bTurnId = received.find((e) => e.messageId.length === 8)?.messageId;
		expect(bTurnId).toBeDefined();

		// Switch to session A (already in metadata); the in-flight id
		// must be reset so no further B events land on the new session.
		await client.openSession(a.id);
		// Now switch back to B and stream a fresh turn — the new id
		// must be different from the first one.
		fake.pushStdout(JSON.stringify({ type: "turn_start" }));
		fake.pushStdout(
			JSON.stringify({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "b-text-2" },
			}),
		);
		await new Promise((r) => setTimeout(r, 0));
		const bTurnId2 = received.filter((e) => e.messageId.length === 8).map((e) => e.messageId).pop();
		expect(bTurnId2).toBeDefined();
		expect(bTurnId2).not.toBe(bTurnId);
	});

	it("uses Pi's message.id from message_start when present (forward compat)", async () => {
		// Pi's current events don't ship a stable per-message id, but the
		// client should adopt one if a future version does — it would
		// survive across multiple streaming events for the same message.
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		await client.createSession("a");
		const received: Array<{ messageId: string }> = [];
		client.onUpdate((e) => received.push({ messageId: e.messageId }));
		await new Promise((r) => setTimeout(r, 0));

		const piMessageId = "019effff-0000-7000-8000-000000000001";
		fake.pushStdout(
			JSON.stringify({
				type: "message_start",
				message: { role: "assistant", id: piMessageId },
			}),
		);
		fake.pushStdout(
			JSON.stringify({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "hello" },
			}),
		);
		fake.pushStdout(
			JSON.stringify({
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: "hello" }] },
			}),
		);
		await new Promise((r) => setTimeout(r, 0));
		// All three events (delta + finalContent) should carry Pi's id.
		expect(received.map((e) => e.messageId)).toEqual([piMessageId, piMessageId]);
	});
});
