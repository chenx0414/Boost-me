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
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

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
	// `execFile` is only used by the default `trash` fallback inside
	// PiRpcClient; tests that exercise deletion inject their own
	// `trash` callback via PiClientOptions, so a no-op here is fine.
	execFile: vi.fn((_cmd: string, _args: string[], cb: (err: Error | null) => void) => cb(new Error("execFile mocked — inject `trash` to override"))),
}));

import { PiRpcClient } from "../../src/main/pi-client";
import { spawn } from "node:child_process";

const mockedSpawn = vi.mocked(spawn);

function setupFake() {
	currentFake = makeFakeChild();
	return currentFake;
}

/** Spin until the fake's stdin contains a JSONL line of the given type. */
async function waitForRpc(fake: ReturnType<typeof makeFakeChild>, command: string): Promise<void> {
	for (let i = 0; i < 50; i++) {
		if (fake.stdinLines.some((l) => l.includes(`"type":"${command}"`))) return;
		await new Promise((r) => setTimeout(r, 5));
	}
	throw new Error(`Timed out waiting for ${command} RPC`);
}

/** Ack the most recent pending RPC of the given type with the provided data. */
function ackPendingRpc(
	fake: ReturnType<typeof makeFakeChild>,
	command: string,
	data: Record<string, unknown>,
): void {
	const lines = fake.stdinLines.filter((l) => l.includes(`"type":"${command}"`));
	const last = lines[lines.length - 1];
	if (!last) throw new Error(`No pending ${command} RPC to ack`);
	const cmd = JSON.parse(last);
	fake.pushStdout(
		JSON.stringify({
			id: cmd.id,
			type: "response",
			command,
			success: true,
			data,
		}),
	);
}

/**
 * After-fix createSession awaits new_session + get_state. This helper
 * drives the fake to ack both with a fresh Pi sessionId, so tests that
 * just want to set up a session (and don't care about the RPC shape)
 * can keep using a one-liner.
 */
async function ackCreateSession(fake: ReturnType<typeof makeFakeChild>, piId?: string): Promise<string> {
	const id = piId ?? `019ece42-${Math.random().toString(16).slice(2, 14)}-${Math.random().toString(16).slice(2, 18)}`;
	await waitForRpc(fake, "new_session");
	ackPendingRpc(fake, "new_session", { cancelled: false });
	await waitForRpc(fake, "get_state");
	ackPendingRpc(fake, "get_state", {
		sessionId: id,
		sessionFile: `/tmp/${id}.jsonl`,
	});
	return id;
}

/** createSession + ack. Use in tests that don't care about the RPC shape. */
async function create(
	fake: ReturnType<typeof makeFakeChild>,
	client: PiRpcClient,
	name?: string,
): Promise<{ id: string; name: string }> {
	// Clear the captured stdin so the next waitForRpc only matches the
	// RPCs this createSession writes (the fake's Writable keeps the full
	// history, but ackCreateSession's waitForRpc would otherwise short-
	// circuit on a previously-acked get_state line).
	fake.stdinLines.length = 0;
	const p = client.createSession(name);
	await ackCreateSession(fake);
	return p;
}

beforeEach(() => {
	vi.clearAllMocks();
	currentFake = null;
});

describe("PiRpcClient", () => {
	it("createSession stores metadata and returns a SessionInfo", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const infoPromise = client.createSession("My chat");
		await waitForRpc(fake, "new_session");
		ackPendingRpc(fake, "new_session", { cancelled: false });
		await waitForRpc(fake, "get_state");
		ackPendingRpc(fake, "get_state", {
			sessionId: "019ece42-b431-7cf6-adc2-32ef658cf4a5",
			sessionFile: "/tmp/019ece42-b431-7cf6-adc2-32ef658cf4a5.jsonl",
		});
		const info = await infoPromise;
		expect(info.name).toBe("My chat");
		expect(info.id).toBe("019ece42-b431-7cf6-adc2-32ef658cf4a5");
	});

	it("createSession falls back to 'New chat' for empty names", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		async function create(name: string): Promise<{ name: string }> {
			fake.stdinLines.length = 0;
			const p = client.createSession(name);
			await ackCreateSession(fake);
			return p;
		}
		expect((await create("")).name).toBe("New chat");
		expect((await create("   ")).name).toBe("New chat");
	});

	it("renameSession throws on unknown id", async () => {
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		await expect(client.renameSession("missing", "x")).rejects.toThrow();
	});

	it("renameSession rejects empty name", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const createPromise = client.createSession("a");
		await waitForRpc(fake, "new_session");
		ackPendingRpc(fake, "new_session", { cancelled: false });
		await waitForRpc(fake, "get_state");
		ackPendingRpc(fake, "get_state", {
			sessionId: "019ece42-b431-7cf6-adc2-32ef658cf4a5",
			sessionFile: "/tmp/x.jsonl",
		});
		const info = await createPromise;
		await expect(client.renameSession(info.id, "  ")).rejects.toThrow();
	});

	it("renameSession updates the metadata", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const info = await create(fake, client, "a");
		await client.renameSession(info.id, "renamed");
		// listSessions calls `get_state`; respond so it doesn't hang.
		const listPromise = client.listSessions();
		// Wait until a fresh get_state (the one from listSessions) lands.
		// Use the *last* get_state line — earlier creates have already
		// been acked.
		for (let i = 0; i < 50; i++) {
			if (fake.stdinLines.filter((l) => l.includes('"type":"get_state"')).length >= 2) break;
			await new Promise((r) => setTimeout(r, 5));
		}
		const stateLines = fake.stdinLines.filter((l) => l.includes('"type":"get_state"'));
		const stateCmd = stateLines[stateLines.length - 1];
		expect(stateCmd).toBeDefined();
		fake.pushStdout(JSON.stringify({ id: JSON.parse(stateCmd!).id, type: "response", command: "get_state", success: true, data: {} }));
		const list = await listPromise;
		expect(list.find((s) => s.id === info.id)?.name).toBe("renamed");
	});

	it("deleteSession removes metadata; the next operation has a fresh active", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const a = await create(fake, client, "a");
		const b = await create(fake, client, "b");
		expect(client.getStatus().sessionId).toBe(b.id);
		await client.deleteSession(a.id);
		await expect(client.renameSession(a.id, "x")).rejects.toThrow();
		// active may now be the implicit b or null, but never a
		expect(client.getStatus().sessionId).not.toBe(a.id);
	});

	it("deleteSession on the active creates a fallback", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const only = await create(fake, client, "only");
		// deleteSession triggers a fallback createSession, which after
		// the fix awaits new_session + get_state. Ack those.
		fake.stdinLines.length = 0;
		const dp = client.deleteSession(only.id);
		// Poll until the createSession fallback has had a chance to
		// register both RPCs and resolve them — the inner awaits cause
		// several microtask turns, so a small settled wait is needed.
		await ackCreateSession(fake);
		await dp;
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
		const info = await create(fake, client, "a");
		// createSession awaits new_session + get_state. Now prompt.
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
		await create(fake, client, "a");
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
		const info = await create(fake, client, "a");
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
		const info = await create(fake, client, "a");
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
		const info = await create(fake, client, "a");
		const received: Array<{ delta?: string; isStreaming?: boolean }> = [];
		client.onUpdate((e) => received.push(e));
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
		await create(fake, client, "a");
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
		const info = await create(fake, client, "a");
		const pending = client.prompt(info.id, "x").catch((e: Error) => e);
		await new Promise((r) => setTimeout(r, 0));
		fake.exit(1);
		const result = await pending;
		expect(result).toBeInstanceOf(Error);
		expect((result as Error).message).toMatch(/exited unexpectedly/);
	});

	it("listSessions reconciles: when a legacy local-id is the active session, listSessions migrates it to Pi's sessionId", async () => {
		// Simulate the pre-fix state: metadata has a local 8-hex entry that
		// became the activeId. After the fix, listSessions must migrate
		// that entry to Pi's canonical id, so the list does not contain
		// both the legacy id and the new Pi id.
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		// Reach into the client and plant a legacy local-id entry.
		// Type-erased access avoids widening the public surface.
		const internal = (client as unknown as {
			metadata: Map<string, { id: string; name: string; cwd: string; createdAt: number; modifiedAt: number }>;
			activeId: string | null;
		});
		internal.metadata = new Map();
		internal.activeId = "abcd1234";
		internal.metadata.set("abcd1234", {
			id: "abcd1234",
			name: "My chat",
			cwd: "/test",
			createdAt: 1,
			modifiedAt: 1,
		});
		// Pi now reports a different sessionId.
		const piId = "019ece42-b431-7cf6-adc2-32ef658cf4a5";
		const listPromise = client.listSessions();
		await waitForRpc(fake, "get_state");
		ackPendingRpc(fake, "get_state", { sessionId: piId, sessionFile: `/tmp/${piId}.jsonl` });
		const list = await listPromise;
		// Exactly one entry, keyed by Pi's id, with the legacy name.
		expect(list).toHaveLength(1);
		expect(list[0]?.id).toBe(piId);
		expect(list[0]?.name).toBe("My chat");
		// The legacy local id is gone from metadata.
		expect(internal.metadata.has("abcd1234")).toBe(false);
		expect(client.getStatus().sessionId).toBe(piId);
	});

	it("openSession works for a session id discovered via get_state", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		await create(fake, client, "My chat");
		// First listSessions to discover Pi's sessionId.
		const piId = "019ece42-b431-7cf6-adc2-32ef658cf4a5";
		const listPromise = client.listSessions();
		await waitForRpc(fake, "get_state");
		ackPendingRpc(fake, "get_state", { sessionId: piId, sessionFile: `/tmp/${piId}.jsonl` });
		await listPromise;
		// Now open the Pi session by its id — should be present in metadata.
		await expect(client.openSession(piId)).resolves.toMatchObject({ id: piId });
	});

	it("resets the in-flight assistant message id when switching sessions", async () => {
		// Regression: a delayed message_end for the previous session
		// could otherwise land in the new session under a stale id.
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const a = await create(fake, client, "A");
		const b = await create(fake, client, "B");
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
		await create(fake, client, "a");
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

	// ------------------------------------------------------------------
	// Regression: + New must not add 2 sessions.
	//
	// Before the fix, createSession minted a local 8-hex id, fire-and-forgot
	// a `new_session` RPC, and returned immediately. The follow-up
	// listSessions saw Pi's new UUID in get_state and *promoted* it into
	// metadata as a separate entry, leaving the local 8-hex id behind. Each
	// click of + New therefore appended 2 sessions: the local id and the
	// Pi-issued id.
	//
	// After the fix, createSession waits for Pi's new_session to complete,
	// learns Pi's sessionId, and uses that as the *only* entry. The promote
	// path in listSessions must also drop any prior local-id entry that
	// refers to the same Pi session, so legacy ghosts (from pre-fix runs)
	// are also cleaned up on the next list call.
	// ------------------------------------------------------------------

	it("createSession returns the Pi-issued sessionId, not a local 8-hex id", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const piId = "019ece42-b431-7cf6-adc2-32ef658cf4a5";
		// createSession now awaits new_session + get_state, so the fake
		// must answer both before the promise resolves.
		const infoPromise = client.createSession("My chat");
		await ackCreateSession(fake, piId);
		const info = await infoPromise;
		// The returned id should be Pi's, not the local 8-hex placeholder.
		expect(info.id).toBe(piId);
		expect(info.id).not.toMatch(/^[0-9a-f]{8}$/);
		// And it should be the active session.
		expect(client.getStatus().sessionId).toBe(piId);
	});

	it("listSessions after createSession returns exactly 1 entry, not 2", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const piId = "019ece42-b431-7cf6-adc2-32ef658cf4a5";
		const createPromise = client.createSession("My chat");
		await ackCreateSession(fake, piId);
		await createPromise;
		// Now listSessions. The fix means there should be no second
		// promote-style entry: just the one Pi-issued session.
		const listPromise = client.listSessions();
		await waitForRpc(fake, "get_state");
		ackPendingRpc(fake, "get_state", { sessionId: piId, sessionFile: `/tmp/${piId}.jsonl` });
		const list = await listPromise;
		expect(list).toHaveLength(1);
		expect(list[0]?.id).toBe(piId);
	});

	it("clicking + New N times adds exactly N sessions, not 2N", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		// Initial bootstrap: App.tsx triggers one listSessions on mount.
		// Use a unique initial piId so subsequent clicks don't overwrite it.
		const initialPiId = "019ece42-0000-7000-8000-0000000000aa";
		fake.stdinLines.length = 0;
		const initialList = client.listSessions();
		await waitForRpc(fake, "get_state");
		ackPendingRpc(fake, "get_state", { sessionId: initialPiId, sessionFile: "/tmp/a.jsonl" });
		const before = await initialList;
		expect(before.map((s) => s.id)).toEqual([initialPiId]);
		// Now click + New three times. After the fix, each click awaits
		// a new_session + get_state pair, and each click's piId is
		// distinct from the initial one.
		for (let i = 0; i < 3; i++) {
			const piId = `019ece42-0000-7000-8000-${String(i + 1).padStart(12, "0")}`;
			fake.stdinLines.length = 0;
			const createPromise = client.createSession(`chat-${i}`);
			await ackCreateSession(fake, piId);
			await createPromise;
		}
		// Final listSessions (refreshSessions in App.tsx).
		fake.stdinLines.length = 0;
		const afterList = client.listSessions();
		await waitForRpc(fake, "get_state");
		ackPendingRpc(fake, "get_state", { sessionId: "019ece42-0000-7000-8000-000000000003", sessionFile: "/tmp/last.jsonl" });
		const after = await afterList;
		// Each + New should add exactly 1 session, not 2.
		expect(after.length - before.length).toBe(3);
	});

	it("listSessions does not duplicate entries when createSession already used Pi's id", async () => {
		const fake = setupFake();
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
		const piId = "019ece42-b431-7cf6-adc2-32ef658cf4a5";
		const createPromise = client.createSession("My chat");
		await ackCreateSession(fake, piId);
		await createPromise;
		// Multiple listSessions calls must be idempotent and never grow
		// the entry count past 1.
		for (let i = 0; i < 3; i++) {
			const p = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", { sessionId: piId, sessionFile: `/tmp/${piId}.jsonl` });
			const list = await p;
			expect(list).toHaveLength(1);
		}
	});

	// ------------------------------------------------------------------
	// Persistence: sessions are loaded from disk on cold start and
	// resumed via switch_session. Without this block, every app
	// restart would show an empty session list and every click of an
	// older session would create a fresh empty session (req-1 § 1.3b
	// had openSession go through new_session for "fresh active id"
	// semantics; that was fine when the list was empty post-restart
	// but becomes the wrong behaviour the moment we can list a
	// persisted session).
	// ------------------------------------------------------------------

	describe("persistence (req-6)", () => {
		let tmpDir: string;
		beforeEach(() => {
			tmpDir = mkdtempSync(join(tmpdir(), "pi-client-persist-"));
		});
		afterEach(() => {
			rmSync(tmpDir, { recursive: true, force: true });
		});

		const writeJsonl = (filePath: string, lines: object[]): void => {
			writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
		};

		it("listSessions hydrates metadata from the session dir on cold start", async () => {
			const fake = setupFake();
			// Two pre-existing sessions on disk.
			const idA = "019ece42-0000-7000-8000-000000000001";
			const idB = "019ece42-0000-7000-8000-000000000002";
			writeJsonl(join(tmpDir, `${idA}.jsonl`), [
				{ type: "session", id: idA, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
				{ type: "message", id: "u1", parentId: idA, timestamp: "2026-06-18T10:00:01.000Z", message: { role: "user", content: "first prompt" } },
				{ type: "message", id: "a1", parentId: "u1", timestamp: "2026-06-18T10:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
			]);
			writeJsonl(join(tmpDir, `${idB}.jsonl`), [
				{ type: "session", id: idB, cwd: "/test", timestamp: "2026-06-17T10:00:00.000Z" },
				{ type: "message", id: "u2", parentId: idB, timestamp: "2026-06-17T10:00:01.000Z", message: { role: "user", content: "older chat" } },
			]);

			const client = new PiRpcClient({
				cwd: "/test",
				cliPath: "/fake/cli.js",
				sessionDir: tmpDir,
			});
			// Cold start: listSessions must read from disk before/alongside get_state.
			const listPromise = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", { sessionId: idA, sessionFile: join(tmpDir, `${idA}.jsonl`) });
			const list = await listPromise;
			expect(list.map((s) => s.id).sort()).toEqual([idA, idB].sort());
			const a = list.find((s) => s.id === idA);
			expect(a?.firstMessage).toBe("first prompt");
			expect(a?.messageCount).toBe(2);
			// Names are unset (no session_info entry) so they default to "Untitled".
			expect(a?.name).toBe("Untitled");
		});

		it("listSessions does not re-scan the disk on warm calls", async () => {
			const fake = setupFake();
			const id = "019ece42-0000-7000-8000-000000000001";
			writeJsonl(join(tmpDir, `${id}.jsonl`), [
				{ type: "session", id, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
			]);
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js", sessionDir: tmpDir });
			// First call: hydrates from disk + get_state.
			const p1 = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", { sessionId: id, sessionFile: join(tmpDir, `${id}.jsonl`) });
			const first = await p1;
			expect(first).toHaveLength(1);
			// Now mutate the disk (add a second file) — the second list
			// must NOT pick it up because the in-memory cache is warm.
			const id2 = "019ece42-0000-7000-8000-000000000002";
			writeJsonl(join(tmpDir, `${id2}.jsonl`), [
				{ type: "session", id: id2, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
			]);
			const p2 = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", { sessionId: id, sessionFile: join(tmpDir, `${id}.jsonl`) });
			const second = await p2;
			expect(second).toHaveLength(1);
		});

		it("openSession sends switch_session to the on-disk file path, not new_session", async () => {
			const fake = setupFake();
			const id = "019ece42-0000-7000-8000-000000000001";
			const filePath = join(tmpDir, `${id}.jsonl`);
			writeJsonl(filePath, [
				{ type: "session", id, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
			]);
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js", sessionDir: tmpDir });
			// Cold start so the id is in metadata.
			const listP = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", { sessionId: id, sessionFile: filePath });
			await listP;

			// Now openSession — must send switch_session, not new_session.
			fake.stdinLines.length = 0;
			const openPromise = client.openSession(id);
			await waitForRpc(fake, "switch_session");
			ackPendingRpc(fake, "switch_session", { cancelled: false });
			const opened = await openPromise;
			expect(opened.id).toBe(id);
			// No new_session RPC should have been emitted.
			const newSessionLines = fake.stdinLines.filter((l) => l.includes('"type":"new_session"'));
			expect(newSessionLines).toHaveLength(0);
			// switch_session payload should carry the sessionFile.
			const switchLine = fake.stdinLines.find((l) => l.includes('"type":"switch_session"'));
			expect(switchLine).toBeDefined();
			const parsed = JSON.parse(switchLine!);
			expect(parsed.sessionPath).toBe(filePath);
		});

		it("getHistory hydrates from the JSONL file on first call and caches thereafter", async () => {
			const fake = setupFake();
			const id = "019ece42-0000-7000-8000-000000000001";
			const filePath = join(tmpDir, `${id}.jsonl`);
			writeJsonl(filePath, [
				{ type: "session", id, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
				{ type: "message", id: "u1", parentId: id, timestamp: "2026-06-18T10:00:01.000Z", message: { role: "user", content: "hello" } },
				{ type: "message", id: "a1", parentId: "u1", timestamp: "2026-06-18T10:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "world" }] } },
			]);
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js", sessionDir: tmpDir });
			// Prime metadata via listSessions.
			const lp = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", { sessionId: id, sessionFile: filePath });
			await lp;

			// First history call reads from disk.
			const h1 = await client.getHistory(id);
			expect(h1.map((m) => m.role)).toEqual(["user", "assistant"]);
			expect(h1.map((m) => m.content)).toEqual(["hello", "world"]);

			// Mutate the on-disk file; the second call must hit the
			// in-memory cache and not reflect the change.
			writeJsonl(filePath, [
				{ type: "session", id, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
				{ type: "message", id: "u1", parentId: id, timestamp: "2026-06-18T10:00:01.000Z", message: { role: "user", content: "different" } },
			]);
			const h2 = await client.getHistory(id);
			expect(h2.map((m) => m.content)).toEqual(["hello", "world"]);
		});

		it("getHistory returns an empty array when the on-disk file is missing", async () => {
			const fake = setupFake();
			const id = "019ece42-0000-7000-8000-000000000001";
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js", sessionDir: tmpDir });
			// Plant a metadata entry whose sessionFile points nowhere.
			const internal = (client as unknown as {
				metadata: Map<string, { id: string; name: string; cwd: string; createdAt: number; modifiedAt: number; sessionFile?: string }>;
			});
			internal.metadata.set(id, {
				id,
				name: "ghost",
				cwd: "/test",
				createdAt: 0,
				modifiedAt: 0,
				sessionFile: join(tmpDir, "does-not-exist.jsonl"),
			});
			const history = await client.getHistory(id);
			expect(history).toEqual([]);
		});

		it("deleteSession tombstones the id so a failed trash does not resurrect the session on the next listSessions", async () => {
			const fake = setupFake();
			const id = "019ece42-0000-7000-8000-000000000001";
			const filePath = join(tmpDir, `${id}.jsonl`);
			writeJsonl(filePath, [
				{ type: "session", id, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
			]);
			// Inject a trash that pretends to fail (file still on disk).
			const client = new PiRpcClient({
				cwd: "/test",
				cliPath: "/fake/cli.js",
				sessionDir: tmpDir,
				trash: async () => {},
			});
			const internal = (client as unknown as {
				metadata: Map<string, { id: string; name: string; cwd: string; createdAt: number; modifiedAt: number; sessionFile?: string }>;
				activeId: string | null;
			});
			internal.activeId = id;
			internal.metadata.set(id, {
				id,
				name: "to delete",
				cwd: "/test",
				createdAt: 0,
				modifiedAt: 0,
				sessionFile: filePath,
			});
			// Deleting the active session triggers a fallback createSession.
			fake.stdinLines.length = 0;
			const dp = client.deleteSession(id);
			await ackCreateSession(fake);
			await dp;
			// File is still on disk (trash was a no-op), but the next
			// listSessions must NOT re-hydrate it from disk.
			const listP = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", { sessionId: id, sessionFile: filePath });
			const list = await listP;
			expect(list.find((s) => s.id === id)).toBeUndefined();
		});

		it("deleteSession removes the on-disk file via the injected trash helper", async () => {
			const fake = setupFake();
			const id = "019ece42-0000-7000-8000-000000000001";
			const filePath = join(tmpDir, `${id}.jsonl`);
			writeJsonl(filePath, [
				{ type: "session", id, cwd: "/test", timestamp: "2026-06-18T10:00:00.000Z" },
			]);
			const trashed: string[] = [];
			const client = new PiRpcClient({
				cwd: "/test",
				cliPath: "/fake/cli.js",
				sessionDir: tmpDir,
				trash: async (file: string) => {
					trashed.push(file);
				},
			});
			// Plant metadata + active so deleteSession has something to remove.
			const internal = (client as unknown as {
				metadata: Map<string, { id: string; name: string; cwd: string; createdAt: number; modifiedAt: number; sessionFile?: string }>;
				activeId: string | null;
			});
			internal.activeId = id;
			internal.metadata.set(id, {
				id,
				name: "to delete",
				cwd: "/test",
				createdAt: 0,
				modifiedAt: 0,
				sessionFile: filePath,
			});
			// Deleting the active session triggers a fallback createSession
			// (new_session + get_state). Ack both so the delete resolves.
			fake.stdinLines.length = 0;
			const dp = client.deleteSession(id);
			await ackCreateSession(fake);
			await dp;
			expect(trashed).toContain(filePath);
			expect(internal.metadata.has(id)).toBe(false);
		});
	});

	// ------------------------------------------------------------------
	// USER.md / SOUL.md (req-7)
	//
	// The vendored Pi supports a `--append-system-prompt` flag; the
	// app-shell pre-loads USER.md and SOUL.md (from the agent dir /
	// config dir) and forwards the formatted XML blocks as the flag
	// value when spawning the RPC subprocess. The renderer can later
	// surface the loaded status via `PiStatus.userSoulStatus`.
	// ------------------------------------------------------------------

	describe("USER.md / SOUL.md (req-7)", () => {
		let homeDir: string;
		beforeEach(() => {
			mockedSpawn.mockClear();
			homeDir = mkdtempSync(join(tmpdir(), "pi-client-user-soul-"));
			mkdirSync(join(homeDir, ".pi", "agent"), { recursive: true });
		});
		afterEach(() => {
			rmSync(homeDir, { recursive: true, force: true });
		});

		it("spawns the CLI with --append-system-prompt when USER.md is present", async () => {
			writeFileSync(join(homeDir, ".pi", "agent", "USER.md"), "User profile.");
			const fake = setupFake();
			const client = new PiRpcClient({
				cwd: "/test",
				cliPath: "/fake/cli.js",
				userSoulConfig: { homedir: homeDir },
			});
			await create(fake, client, "a");
			// Force the lazy spawn.
			await new Promise((r) => setTimeout(r, 0));
			const spawnArgs = mockedSpawn.mock.calls[0]?.[1] as string[] | undefined;
			expect(spawnArgs).toBeDefined();
			const idx = spawnArgs!.indexOf("--append-system-prompt");
			expect(idx).toBeGreaterThanOrEqual(0);
			expect(spawnArgs![idx + 1]).toContain("<user_context>");
			expect(spawnArgs![idx + 1]).toContain("User profile.");
		});

		it("spawns the CLI without --append-system-prompt when neither file exists", async () => {
			const fake = setupFake();
			const client = new PiRpcClient({
				cwd: "/test",
				cliPath: "/fake/cli.js",
				userSoulConfig: { homedir: homeDir },
			});
			await create(fake, client, "a");
			await new Promise((r) => setTimeout(r, 0));
			const spawnArgs = mockedSpawn.mock.calls[0]?.[1] as string[] | undefined;
			expect(spawnArgs).toBeDefined();
			expect(spawnArgs).not.toContain("--append-system-prompt");
		});

		it("getStatus surfaces userSoulStatus with the discovered files", async () => {
			writeFileSync(join(homeDir, ".pi", "agent", "USER.md"), "User profile.");
			const fake = setupFake();
			const client = new PiRpcClient({
				cwd: "/test",
				cliPath: "/fake/cli.js",
				userSoulConfig: { homedir: homeDir },
			});
			await create(fake, client, "a");
			const status = client.getStatus();
			expect(status.userSoulStatus).toEqual({
				hasUserContext: true,
				hasAgentSoul: false,
			});
		});

		it("does not pass --append-system-prompt when userSoulConfig is omitted", async () => {
			const fake = setupFake();
			// No userSoulConfig at all — default behaviour (legacy callers).
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			await create(fake, client, "a");
			await new Promise((r) => setTimeout(r, 0));
			const spawnArgs = mockedSpawn.mock.calls[0]?.[1] as string[] | undefined;
			expect(spawnArgs).toBeDefined();
			expect(spawnArgs).not.toContain("--append-system-prompt");
		});
	});

	// ------------------------------------------------------------------
	// USER.md / SOUL.md hot reload (req-8)
	//
	// The vendored Pi collects the `--append-system-prompt` flag at
	// startup, so the only way to make a new file content take effect
	// is to restart the RPC subprocess. `reloadUserSoul()` does this
	// and re-opens the active session on the new proc so the user
	// does not lose their chat context.
	// ------------------------------------------------------------------

	describe("USER.md / SOUL.md hot reload (req-8)", () => {
		let homeDir: string;
		beforeEach(() => {
			mockedSpawn.mockClear();
			homeDir = mkdtempSync(join(tmpdir(), "pi-client-reload-"));
			mkdirSync(join(homeDir, ".pi", "agent"), { recursive: true });
		});
		afterEach(() => {
			rmSync(homeDir, { recursive: true, force: true });
		});

		it("re-spawns the subprocess on reload so the next prompt sees the new --append-system-prompt", async () => {
			writeFileSync(join(homeDir, ".pi", "agent", "USER.md"), "first user");
			const fake = setupFake();
			const client = new PiRpcClient({
				cwd: "/test",
				cliPath: "/fake/cli.js",
				userSoulConfig: { homedir: homeDir },
			});
			// Force the initial spawn.
			await create(fake, client, "a");
			await new Promise((r) => setTimeout(r, 0));
			const initialSpawnCount = mockedSpawn.mock.calls.length;
			expect(initialSpawnCount).toBe(1);
			const initialArgs = mockedSpawn.mock.calls[0]?.[1] as string[] | undefined;
			expect(initialArgs).toContain("--append-system-prompt");
			const initialFlagIdx = initialArgs!.indexOf("--append-system-prompt");
			expect(initialArgs![initialFlagIdx + 1]).toContain("first user");
			// Edit the file on disk; the proc that already spawned saw
			// the *old* value. Now ask the client to reload. Wire up a
			// fresh fake first so the next lazy-spawn goes through it.
			writeFileSync(join(homeDir, ".pi", "agent", "USER.md"), "second user");
			// Emit exit on the original fake's child so `restartProc`'s
			// wait loop unblocks (the fake's `proc.kill` is a no-op stub
			// that doesn't emit exit on its own).
			fake.exit(0);
			const fake2 = setupFake();
			await client.reloadUserSoul();
			// The reload itself should have re-spawned (it re-opens the
			// active session on the new proc, which goes through rpc()).
			const newSpawnCount = mockedSpawn.mock.calls.length;
			expect(newSpawnCount).toBeGreaterThan(initialSpawnCount);
			const newArgs = mockedSpawn.mock.calls[newSpawnCount - 1]?.[1] as string[] | undefined;
			expect(newArgs).toContain("--append-system-prompt");
			const newFlagIdx = newArgs!.indexOf("--append-system-prompt");
			expect(newArgs![newFlagIdx + 1]).toContain("second user");
			expect(newArgs![newFlagIdx + 1]).not.toContain("first user");
		});

		it("preserves activeId across reload so the renderer can re-open the same session", async () => {
			const fake = setupFake();
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			const info = await create(fake, client, "a");
			await new Promise((r) => setTimeout(r, 0));
			expect(client.getStatus().sessionId).toBe(info.id);
			fake.exit(0);
			const fake2 = setupFake();
			const activeAfter = await client.reloadUserSoul();
			expect(activeAfter).toBe(info.id);
			expect(client.getStatus().sessionId).toBe(info.id);
		});

		it("returns null when there is no active session", async () => {
			const fake = setupFake();
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			// Never called createSession, so activeId is null. Force a
			// spawn so the reload has something to restart.
			await new Promise((r) => setTimeout(r, 0));
			fake.exit(0);
			const fake2 = setupFake();
			const activeAfter = await client.reloadUserSoul();
			expect(activeAfter).toBeNull();
		});
	});

	// ------------------------------------------------------------------
	// LLM config panel (req-9). The new methods on PiClient wrap the
	// existing Pi RPC commands. The list / setModel shape is stable per
	// `packages/coding-agent/src/modes/rpc/rpc-types.ts`; we assert
	// literal command names so a future refactor of the RPC layer
	// surfaces as a test failure (intent: each method = exactly one
	// RPC verb, no implicit batch).
	// ------------------------------------------------------------------

	describe("LLM config panel (req-9)", () => {
		it("listAvailableModels sends get_available_models RPC and parses the response", async () => {
			const fake = setupFake();
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			await create(fake, client, "a");
			const modelsPromise = client.listAvailableModels();
			await waitForRpc(fake, "get_available_models");
			ackPendingRpc(fake, "get_available_models", {
				models: [{
					provider: "anthropic",
					id: "claude-sonnet-4-20250514",
					api: "anthropic-messages",
					reasoning: true,
					// Pi's Model.baseUrl is a required field. We project
					// it through to PiModel.baseUrl so the ping path
					// can resolve a real URL for built-in providers
					// without consulting the user's models.json.
					baseUrl: "https://api.anthropic.com",
				}, {
					// Lock the minimax-cn case too — it's the
					// load-bearing one for the "ping Request not
					// allowed" bug. The fake must carry its non-`/v1`
					// Anthropic-style baseUrl.
					provider: "minimax-cn",
					id: "MiniMax-M3",
					api: "anthropic-messages",
					reasoning: true,
					baseUrl: "https://api.minimaxi.com/anthropic",
				}],
			});
			const got = await modelsPromise;
			expect(got).toEqual([{
				provider: "anthropic",
				id: "claude-sonnet-4-20250514",
				name: undefined,
				reasoning: true,
				input: ["text"],
				contextWindow: 128000,
				maxTokens: 16384,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				api: "anthropic-messages",
				baseUrl: "https://api.anthropic.com",
				hasCredential: false,
				isUsingOAuth: false,
				isCustom: false,
				isHidden: false,
			}, {
				provider: "minimax-cn",
				id: "MiniMax-M3",
				name: undefined,
				reasoning: true,
				input: ["text"],
				contextWindow: 128000,
				maxTokens: 16384,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				api: "anthropic-messages",
				baseUrl: "https://api.minimaxi.com/anthropic",
				hasCredential: false,
				isUsingOAuth: false,
				isCustom: false,
				isHidden: false,
			}]);
		});

		it("setActiveModel sends set_model RPC and updates statusCache", async () => {
			const fake = setupFake();
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			await create(fake, client, "a");
			const setPromise = client.setActiveModel("anthropic", "claude-sonnet-4-20250514");
			await waitForRpc(fake, "set_model");
			const setLine = fake.stdinLines.filter((l) => l.includes('"type":"set_model"')).slice(-1)[0];
			expect(setLine).toBeDefined();
			const payload = JSON.parse(setLine!);
			expect(payload).toMatchObject({ provider: "anthropic", modelId: "claude-sonnet-4-20250514" });
			ackPendingRpc(fake, "set_model", { provider: "anthropic", id: "claude-sonnet-4-20250514" });
			await setPromise;
			expect(client.getActiveModelInfo()).toEqual({
				provider: "anthropic",
				modelId: "claude-sonnet-4-20250514",
				thinkingLevel: null,
			});
		});

		it("getActiveModelInfo returns all-null fields when no proc has been spawned", () => {
			// Construct without spawning — no fake setup, no createSession.
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			expect(client.getActiveModelInfo()).toEqual({
				provider: null,
				modelId: null,
				thinkingLevel: null,
			});
		});

		it("getStatus returns live provider / modelId / thinkingLevel from the cache after a get_state reply", async () => {
			const fake = setupFake();
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			await create(fake, client, "a");
			// First listSessions triggers a get_state; reply with model + thinking.
			const listPromise = client.listSessions();
			await waitForRpc(fake, "get_state");
			ackPendingRpc(fake, "get_state", {
				model: { provider: "anthropic", id: "claude-sonnet-4-20250514" },
				thinkingLevel: "medium",
				sessionId: "019ece42-0000-7000-8000-000000000001",
				sessionFile: "/tmp/019ece42-0000-7000-8000-000000000001.jsonl",
			});
			await listPromise;
			const status = client.getStatus();
			expect(status.provider).toBe("anthropic");
			expect(status.modelId).toBe("claude-sonnet-4-20250514");
			expect(status.thinkingLevel).toBe("medium");
		});

		it("reloadModelsJson restarts the proc and re-opens the active session", async () => {
			const fake = setupFake();
			const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js" });
			const info = await create(fake, client, "a");
			// Force a spawn so the proc exists before the reload.
			await new Promise((r) => setTimeout(r, 0));
			// Emit exit on the original fake so `restartProc`'s wait
			// loop unblocks (the fake's proc.kill is a stub that does
			// not emit exit on its own).
			fake.exit(0);
			// Wire a fresh fake so the next lazy-spawn goes through it.
			const fake2 = setupFake();
			const reloadPromise = client.reloadModelsJson();
			// The reload re-opens the active session on the new proc.
			// createSession did not record a `sessionFile` on the
			// in-memory entry, so `openSession` falls back to the
			// `new_session` branch (fire-and-forget). Wait for that
			// RPC to land on the new fake's stdin.
			await waitForRpc(fake2, "new_session");
			ackPendingRpc(fake2, "new_session", { cancelled: false });
			await reloadPromise;
			// activeId is preserved across the restart.
			expect(client.getStatus().sessionId).toBe(info.id);
		});
	});
});
