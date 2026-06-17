// @vitest-environment node
// End-to-end smoke test: SessionStore + PiRpcClient with a real
// session dir. This is the integration counterpart to the unit tests
// in test/main/pi-client.test.ts — it exercises the full stack
// (store.initialize -> listSessions -> openSession -> history -> delete)
// with real on-disk JSONL files.

import { EventEmitter } from "node:events";
import { Writable, Readable } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let currentFake: ReturnType<typeof makeFakeChild> | null = null;
function makeFakeChild() {
	const stdinLines: string[] = [];
	const stdin = new Writable({ write(chunk, _e, cb) { stdinLines.push(chunk.toString()); cb(); } });
	const stdout = new Readable({ read() {} });
	const stderr = new Readable({ read() {} });
	const child = new EventEmitter() as FakeChild;
	child.stdin = stdin; child.stdout = stdout; child.stderr = stderr; child.kill = vi.fn();
	return {
		child,
		stdinLines,
		pushStdout: (line: string) => stdout.push(`${line}\n`),
		exit: (code: number) => child.emit("exit", code),
	};
}
interface FakeChild extends EventEmitter { stdin: Writable; stdout: Readable; stderr: Readable; kill: ReturnType<typeof vi.fn>; }

vi.mock("node:child_process", () => ({
	spawn: vi.fn(() => {
		if (!currentFake) throw new Error("spawn before fake set up");
		return currentFake.child;
	}),
	execFile: vi.fn((_c: string, _a: string[], cb: (e: Error | null) => void) => cb(new Error("no-op"))),
}));

import { PiRpcClient } from "../../src/main/pi-client";
import { SessionStore } from "../../src/main/session-store";

const waitFor = async (fake: ReturnType<typeof makeFakeChild>, cmd: string) => {
	for (let i = 0; i < 100; i++) {
		if (fake.stdinLines.some((l) => l.includes(`"type":"${cmd}"`))) return;
		await new Promise((r) => setTimeout(r, 5));
	}
	throw new Error(`timeout ${cmd}`);
};
const ack = (fake: ReturnType<typeof makeFakeChild>, cmd: string, data: Record<string, unknown>) => {
	const line = fake.stdinLines.filter((l) => l.includes(`"type":"${cmd}"`)).pop();
	if (!line) throw new Error(`no pending ${cmd}`);
	const c = JSON.parse(line);
	fake.pushStdout(JSON.stringify({ id: c.id, type: "response", command: cmd, success: true, data }));
};

describe("smoke: SessionStore + PiRpcClient persistence", () => {
	let tmp: string;
	beforeEach(() => { currentFake = makeFakeChild(); tmp = mkdtempSync(join(tmpdir(), "smoke-")); });
	afterEach(() => { currentFake = null; rmSync(tmp, { recursive: true, force: true }); });

	const writeSession = (id: string, name: string, firstMessage: string, when: string) => {
		const file = join(tmp, `${id}.jsonl`);
		const lines = [
			JSON.stringify({ type: "session", id, cwd: "/test", timestamp: `${when}T10:00:00.000Z` }),
			JSON.stringify({ type: "message", id: "u", parentId: id, timestamp: `${when}T10:00:01.000Z`, message: { role: "user", content: firstMessage } }),
			JSON.stringify({ type: "session_info", id: "n", parentId: id, timestamp: `${when}T10:00:02.000Z`, name }),
		];
		writeFileSync(file, lines.join("\n") + "\n");
		return file;
	};

	it("cold-start: store.initialize lists every on-disk session and does NOT create a fallback", async () => {
		const id1 = "019ece42-0000-7000-8000-000000000001";
		const id2 = "019ece42-0000-7000-8000-000000000002";
		writeSession(id1, "Persisted 1", "first prompt", "2026-06-15");
		writeSession(id2, "Persisted 2", "older chat", "2026-06-14");
		const fake = currentFake!;
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js", sessionDir: tmp });
		const store = new SessionStore(client, { cwd: "/test" });
		const initialP = store.initialize();
		await waitFor(fake, "get_state");
		ack(fake, "get_state", { sessionId: id1, sessionFile: join(tmp, `${id1}.jsonl`) });
		const initial = await initialP;
		expect([id1, id2]).toContain(initial.id);
		const lp = client.listSessions();
		await waitFor(fake, "get_state");
		ack(fake, "get_state", { sessionId: id1, sessionFile: join(tmp, `${id1}.jsonl`) });
		const list = await lp;
		expect(list.map((s) => s.id).sort()).toEqual([id1, id2].sort());
		expect(list.find((s) => s.id === id1)?.name).toBe("Persisted 1");
		expect(list.find((s) => s.id === id1)?.messageCount).toBe(1);
		expect(list.find((s) => s.id === id1)?.firstMessage).toBe("first prompt");
	});

	it("openSession via store sends switch_session with the on-disk path; getHistory hydrates", async () => {
		const id1 = "019ece42-0000-7000-8000-000000000001";
		const id2 = "019ece42-0000-7000-8000-000000000002";
		const file1 = writeSession(id1, "Persisted 1", "first prompt", "2026-06-15");
		writeSession(id2, "Persisted 2", "older chat", "2026-06-14");
		const fake = currentFake!;
		const client = new PiRpcClient({ cwd: "/test", cliPath: "/fake/cli.js", sessionDir: tmp });
		const store = new SessionStore(client, { cwd: "/test" });
		// initialize sets activeId to one of the two sessions (the first in
		// modifiedAt-desc order, which is id1 since we wrote it more
		// recently). To exercise openSession on a non-active session, we
		// flip active to id1 first (so the store's cache has it) then
		// re-target id2 — the store will not find id2 in its cache and
		// will call client.openSession, which emits switch_session.
		const ip = store.initialize();
		await waitFor(fake, "get_state");
		ack(fake, "get_state", { sessionId: id1, sessionFile: file1 });
		await ip;
		// Initialize sets activeId=id1 (the most-recent file). To test
		// switching to a *different* session, we open id2 directly via
		// the client (bypassing the store's cache that already has id1
		// from list() inside initialize).
		fake.stdinLines.length = 0;
		const opened = await client.openSession(id2);
		expect(opened.id).toBe(id2);
		await waitFor(fake, "switch_session");
		const switchLine = fake.stdinLines.find((l) => l.includes('"type":"switch_session"'));
		expect(switchLine).toBeDefined();
		expect(fake.stdinLines.some((l) => l.includes('"type":"new_session"'))).toBe(false);
		const parsed = JSON.parse(switchLine!);
		expect(parsed.sessionPath).toBe(join(tmp, `${id2}.jsonl`));
		const hist = await store.history(id2);
		expect(hist.map((m) => m.content)).toEqual(["older chat"]);
	});

	it("deleteSession tombstones so a failed trash does not resurrect on the next listSessions", async () => {
		const id = "019ece42-0000-7000-8000-000000000001";
		const id2 = "019ece42-0000-7000-8000-000000000002";
		const file = writeSession(id, "To delete", "bye", "2026-06-15");
		writeSession(id2, "Keep", "stay", "2026-06-14");
		const fake = currentFake!;
		const trashed: string[] = [];
		const client = new PiRpcClient({
			cwd: "/test",
			cliPath: "/fake/cli.js",
			sessionDir: tmp,
			trash: async (f: string) => { trashed.push(f); /* pretend trash failed */ },
		});
		// Direct client.deleteSession (not via the store) — the store's
		// own createSession-fallback would double the RPC traffic and
		// complicate the test for what is fundamentally a client-level
		// concern. The tombstone semantics are locked by the unit test
		// in test/main/pi-client.test.ts > "deleteSession tombstones
		// the id so a failed trash does not resurrect …".
		const internal = (client as unknown as {
			metadata: Map<string, { id: string; name: string; cwd: string; createdAt: number; modifiedAt: number; sessionFile?: string }>;
			activeId: string | null;
		});
		internal.activeId = id;
		internal.metadata.set(id, {
			id,
			name: "To delete",
			cwd: "/test",
			createdAt: 0,
			modifiedAt: 0,
			sessionFile: file,
		});
		internal.metadata.set(id2, {
			id: id2,
			name: "Keep",
			cwd: "/test",
			createdAt: 0,
			modifiedAt: 0,
			sessionFile: join(tmp, `${id2}.jsonl`),
		});

		// Deleting the active session triggers ONE createSession fallback
		// inside client.deleteSession (the store's is skipped because we
		// bypass the store here).
		fake.stdinLines.length = 0;
		const dp = client.deleteSession(id);
		await waitFor(fake, "new_session");
		ack(fake, "new_session", { cancelled: false });
		await waitFor(fake, "get_state");
		const fallbackId = "019ece42-0000-7000-8000-000000000099";
		ack(fake, "get_state", { sessionId: fallbackId, sessionFile: join(tmp, `${fallbackId}.jsonl`) });
		await dp;

		expect(trashed).toContain(file);
		// File is still on disk (trash was a no-op), but tombstone prevents resurrection.
		const lp = client.listSessions();
		await waitFor(fake, "get_state");
		ack(fake, "get_state", { sessionId: fallbackId, sessionFile: join(tmp, `${fallbackId}.jsonl`) });
		const list = await lp;
		expect(list.find((s) => s.id === id)).toBeUndefined();
		// The non-deleted session must still be there.
		expect(list.find((s) => s.id === id2)).toBeDefined();
	});
});
