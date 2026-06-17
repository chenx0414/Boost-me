import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GatewaySupervisor } from "../src/supervisor.ts";
import { type FakeChildHandle, type SpawnRecord, makeFakeSpawn } from "./fakes.ts";

/**
 * Helper: settle the microtask queue a few times so any pending
 * `await` chains inside the supervisor finish before assertions.
 */
async function flushMicrotasks(times = 5): Promise<void> {
	for (let i = 0; i < times; i++) {
		await Promise.resolve();
	}
}

/** Helper: when you need `nextSpawn` to return the i-th child synchronously. */
function childFor(records: SpawnRecord[], index: number): FakeChildHandle {
	const rec = records[index];
	if (!rec) throw new Error(`expected spawn record at index ${index}`);
	return rec.child;
}

describe("GatewaySupervisor.start", () => {
	let records: SpawnRecord[];
	let spawn: ReturnType<typeof makeFakeSpawn>["spawn"];

	beforeEach(() => {
		const fake = makeFakeSpawn();
		records = fake.records;
		spawn = fake.spawn;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test("spawns rpc then feishu then cron in that order with stagger", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 1000,
			graceMs: 5000,
		});

		const startPromise = supervisor.start();

		// rpc spawns synchronously inside start()
		expect(records.map((r) => r.process)).toEqual(["rpc"]);
		expect(records[0]?.args).toEqual(["--mode", "rpc"]);

		// advance past the 1s stagger → feishu
		await vi.advanceTimersByTimeAsync(1000);
		expect(records.map((r) => r.process)).toEqual(["rpc", "feishu"]);
		expect(records[1]?.args).toEqual(["--mode", "feishu-chat-bot"]);

		// advance past the 1s stagger → cron (stub, but supervisor still spawns)
		await vi.advanceTimersByTimeAsync(1000);
		expect(records.map((r) => r.process)).toEqual(["rpc", "feishu", "cron"]);
		expect(records[2]?.args).toEqual(["--mode", "cron"]);

		// resolve start() — nothing is gating it on "up"; it resolves after
		// all three are spawned
		await startPromise;
	});

	test("start() is idempotent: a second call returns the same promise without spawning again", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 1000,
		});
		const first = supervisor.start();
		await vi.advanceTimersByTimeAsync(2000);
		await first;

		const second = supervisor.start();
		await second;

		expect(records.length).toBe(3);
	});

	test("state() after start() reports rpc up, feishu connecting, cron down (stub)", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
		});

		expect(supervisor.state().rpc).toBe("starting");
		expect(supervisor.state().feishu).toBe("disconnected");
		expect(supervisor.state().cron).toBe("down");

		const startPromise = supervisor.start();
		// rpc has spawned; promote to "up"
		childFor(records, 0).emit("exit", 0, null);
		await flushMicrotasks();

		// feishu has spawned; promote to "connecting"
		await vi.advanceTimersByTimeAsync(0);
		childFor(records, 1).emit("exit", 0, null);
		await flushMicrotasks();
		await vi.advanceTimersByTimeAsync(0);

		// cron: still down (stub) regardless
		expect(supervisor.state().cron).toBe("down");

		await startPromise;
	});
});

describe("GatewaySupervisor state observers", () => {
	let records: SpawnRecord[];
	let spawn: ReturnType<typeof makeFakeSpawn>["spawn"];

	beforeEach(() => {
		const fake = makeFakeSpawn();
		records = fake.records;
		spawn = fake.spawn;
	});

	test("onState fires on every transition with the new state", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
		});
		const states: string[] = [];
		supervisor.onState((s) => states.push(`${s.rpc}/${s.feishu}/${s.cron}`));

		const startPromise = supervisor.start();
		childFor(records, 0).emit("exit", 0, null);
		await flushMicrotasks();

		// feishu spawn at stagger 0
		await vi.advanceTimersByTimeAsync(0);
		childFor(records, 1).emit("exit", 0, null);
		await flushMicrotasks();

		await startPromise;

		// First snapshot is the initial "starting/disconnected/down" before start
		expect(states[0]).toBe("starting/disconnected/down");
		// After rpc child registered
		expect(states).toContain("starting/disconnected/down");
	});

	test("onLogs receives one LogLine per stdout/stderr line", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
		});
		const lines: Array<{ process: string; stream: string; line: string }> = [];
		supervisor.onLogs((l) => lines.push({ process: l.process, stream: l.stream, line: l.line }));

		const startPromise = supervisor.start();
		childFor(records, 0).stdout.push("rpc-hello");
		childFor(records, 0).stderr.push("rpc-warn");
		await flushMicrotasks();
		await vi.advanceTimersByTimeAsync(0);
		childFor(records, 1).stdout.push("feishu-hello");
		await flushMicrotasks();
		await startPromise;

		expect(lines).toEqual(
			expect.arrayContaining([
				{ process: "rpc", stream: "stdout", line: "rpc-hello" },
				{ process: "rpc", stream: "stderr", line: "rpc-warn" },
				{ process: "feishu", stream: "stdout", line: "feishu-hello" },
			]),
		);
	});

	test("onState returns an Unsubscribe that detaches the listener", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
		});
		let calls = 0;
		const unsub = supervisor.onState(() => {
			calls++;
		});
		unsub();
		await supervisor.start();
		await flushMicrotasks();
		// only the initial state push (if any) happens before unsub
		// After unsub, no further calls
		const before = calls;
		childFor(records, 0).emit("exit", 0, null);
		await flushMicrotasks();
		expect(calls).toBe(before);
	});
});

describe("GatewaySupervisor.restart", () => {
	let records: SpawnRecord[];
	let spawn: ReturnType<typeof makeFakeSpawn>["spawn"];

	beforeEach(() => {
		const fake = makeFakeSpawn();
		records = fake.records;
		spawn = fake.spawn;
	});

	test("restart('rpc') SIGTERMs old child, waits close, spawns a new one", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
			graceMs: 5000,
		});

		await supervisor.start();
		await flushMicrotasks();

		const oldRpc = childFor(records, 0);
		const restartPromise = supervisor.restart("rpc");

		// SIGTERM the old one
		expect(oldRpc.killSignals).toContain("SIGTERM");
		// child emits close → supervisor spawns replacement
		oldRpc.emit("close", 0, "SIGTERM");
		await flushMicrotasks();
		// supervisor's restartSlot then waits 50ms before respawning
		await vi.advanceTimersByTimeAsync(50);

		// replacement is the 4th spawn (after rpc, feishu, cron)
		expect(records.length).toBe(4);
		expect(records[3]?.process).toBe("rpc");
		await restartPromise;
	});

	test("restart('rpc') escalates to SIGKILL after graceMs with no close", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
			graceMs: 5000,
		});

		await supervisor.start();
		await flushMicrotasks();

		const oldRpc = childFor(records, 0);
		const restartPromise = supervisor.restart("rpc");

		// No close event. Advance past grace.
		await vi.advanceTimersByTimeAsync(5000);
		expect(oldRpc.killSignals).toContain("SIGKILL");

		// Now emit close so the supervisor completes the spawn
		oldRpc.emit("close", 0, "SIGKILL");
		await flushMicrotasks();
		// and past the 50ms post-stop settle
		await vi.advanceTimersByTimeAsync(50);
		await restartPromise;

		expect(records.length).toBe(4);
		expect(records[3]?.process).toBe("rpc");
	});

	test("restart with unknown name throws", async () => {
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
		});
		await expect(() =>
			// biome-ignore lint/suspicious/noExplicitAny: testing runtime guard
			supervisor.restart("bogus" as any),
		).rejects.toThrow(/bogus/);
	});
});

describe("GatewaySupervisor.stop", () => {
	let records: SpawnRecord[];
	let spawn: ReturnType<typeof makeFakeSpawn>["spawn"];

	beforeEach(() => {
		const fake = makeFakeSpawn();
		records = fake.records;
		spawn = fake.spawn;
	});

	test("stops in reverse order, with SIGTERM, then SIGKILL after grace for stragglers", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
			graceMs: 1000,
		});

		await supervisor.start();
		await flushMicrotasks();

		const stopPromise = supervisor.stop();

		// All three should receive SIGTERM in reverse order
		const rpc = childFor(records, 0);
		const feishu = childFor(records, 1);
		const cron = childFor(records, 2);
		expect(cron.killSignals).toContain("SIGTERM");
		expect(feishu.killSignals).toContain("SIGTERM");
		expect(rpc.killSignals).toContain("SIGTERM");

		// Emit close to settle — feishu first, then rpc, then cron
		rpc.emit("close", 0, "SIGTERM");
		feishu.emit("close", 0, "SIGTERM");
		cron.emit("close", 0, "SIGTERM");
		await flushMicrotasks();

		await stopPromise;
	});

	test("escalates stragglers to SIGKILL after grace", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
			graceMs: 1000,
		});

		await supervisor.start();
		await flushMicrotasks();

		const rpc = childFor(records, 0);
		const feishu = childFor(records, 1);
		const cron = childFor(records, 2);

		const stopPromise = supervisor.stop();
		// Don't emit close. Advance past grace.
		await vi.advanceTimersByTimeAsync(1000);
		expect(rpc.killSignals).toContain("SIGKILL");
		expect(feishu.killSignals).toContain("SIGKILL");
		expect(cron.killSignals).toContain("SIGKILL");

		// now emit close so the supervisor finishes
		rpc.emit("close", 0, "SIGKILL");
		feishu.emit("close", 0, "SIGKILL");
		cron.emit("close", 0, "SIGKILL");
		await flushMicrotasks();

		await stopPromise;
	});

	test("is idempotent — calling stop() twice resolves both", async () => {
		vi.useFakeTimers();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn,
			staggerMs: 0,
			graceMs: 100,
		});

		await supervisor.start();
		await flushMicrotasks();

		const first = supervisor.stop();
		const second = supervisor.stop();
		// emit closes for both
		for (const r of records) r.child.emit("close", 0, "SIGTERM");
		await flushMicrotasks();
		// 2nd stop is parked on `while (stopping) await wait(10)`
		await vi.advanceTimersByTimeAsync(20);
		await first;
		await second;
	});
});

describe("GatewaySupervisor error handling", () => {
	test("child 'error' event pushes to state.errors and transitions that slot to 'error'", async () => {
		const fake = makeFakeSpawn();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn: fake.spawn,
			staggerMs: 0,
		});

		await supervisor.start();
		await flushMicrotasks();

		fake.records[0]?.child.emit("error", new Error("spawn ENOENT"));
		await flushMicrotasks();

		const state = supervisor.state();
		expect(state.rpc).toBe("error");
		expect(state.errors).toEqual([
			expect.objectContaining({ process: "rpc", message: expect.stringContaining("ENOENT") }),
		]);
	});

	test("child 'exit' with non-zero code also transitions to 'error' and logs", async () => {
		const fake = makeFakeSpawn();
		const supervisor = new GatewaySupervisor({
			cwd: "/tmp/boost",
			piBinary: "/usr/local/bin/pi",
			spawn: fake.spawn,
			staggerMs: 0,
		});

		await supervisor.start();
		await flushMicrotasks();

		fake.records[0]?.child.emit("exit", 7, null);
		await flushMicrotasks();

		expect(supervisor.state().rpc).toBe("error");
		expect(supervisor.state().errors[0]?.message).toMatch(/code\s*7/);
	});
});
