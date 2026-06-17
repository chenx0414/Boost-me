// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { AgentService, type SpawnFn } from "../../src/main/agent-service";

class FakeChild extends EventEmitter {
	killed = false;
	exitCode: number | null = null;
	constructor(public readonly command: string, public readonly args: readonly string[], public readonly options: SpawnOptions) {
		super();
	}
	kill(): boolean {
		// Real ChildProcess sets `killed: true` AND emits "exit" with
		// `signal: "SIGTERM"`; we mirror that so tests catch the same
		// code paths. But we do NOT set `exitCode` — a killed-by-signal
		// process has `exitCode: null` in real Node, distinguishing a
		// deliberate shutdown from a crash.
		this.killed = true;
		this.emit("exit", null, "SIGTERM");
		return true;
	}
}

function makeFakeSpawn(returned: ChildProcess): SpawnFn {
	return (_command, _args, _options) => {
		return returned;
	};
}

describe("AgentService (req-10)", () => {
	const realFetch = globalThis.fetch;

	beforeEach(() => {
		// No real fetch in tests.
	});

	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	it("launchPoker returns ready with the configured URL once the dev server responds 200", async () => {
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: "/x" });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		// Probe resolves ok on the first try.
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
		});

		const result = await svc.launchPoker();
		expect(result.status).toEqual({ state: "ready", url: "http://localhost:3000/" });
		expect(spawn).toHaveBeenCalledWith("npm", ["run", "dev"], expect.objectContaining({ cwd: expect.stringContaining("agentpoker") }));
		expect(svc.getStatus("agentpoker")).toEqual({ state: "ready", url: "http://localhost:3000/" });
		// Idempotent: a second launch reuses the running proc.
		const again = await svc.launchPoker();
		expect(again.status).toEqual({ state: "ready", url: "http://localhost:3000/" });
		expect(spawn).toHaveBeenCalledTimes(1);
	});

	it("launchPoker marks failed when the dev server never comes up within the timeout", async () => {
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: "/x" });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		// Probe always rejects.
		const fetchImpl = vi.fn(async () => {
			throw new Error("ECONNREFUSED");
		});
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 200,
			readinessPollMs: 50,
		});

		const result = await svc.launchPoker();
		expect(result.status.state).toBe("failed");
		if (result.status.state === "failed") {
			expect(result.status.reason).toMatch(/200ms|ECONNREFUSED/);
		}
		expect(svc.getStatus("agentpoker").state).toBe("failed");
		expect(fakeChild.killed).toBe(true);
	});

	it("launchPoker marks failed when the child exits during boot", async () => {
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: "/x" });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		// Probe rejects immediately; the readiness loop's `proc.exitCode`
		// short-circuit catches the exit shortly after we emit "exit"
		// and throws a clear failure reason.
		const fetchImpl = vi.fn(async () => {
			throw new Error("ECONNREFUSED");
		});
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 3000,
			readinessPollMs: 20,
		});

		// Simulate the child dying 30ms after launch.
		setTimeout(() => {
			// Setting exitCode to a non-null value mirrors the real
			// "process actually exited" contract — happy-dom +
			// EventEmitter don't auto-set it like the real ChildProcess.
			(fakeChild as unknown as { exitCode: number | null }).exitCode = 1;
			fakeChild.emit("exit", 1, null);
		}, 30);
		const result = await svc.launchPoker();
		expect(result.status.state).toBe("failed");
		if (result.status.state === "failed") {
			expect(result.status.reason).toMatch(/code=1/);
		}
	});

	it("stopAll kills the running child and clears the status", async () => {
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: "/x" });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
		});

		await svc.launchPoker();
		expect(svc.getStatus("agentpoker").state).toBe("ready");
		svc.stopAll();
		expect(fakeChild.killed).toBe(true);
		expect(svc.getStatus("agentpoker").state).toBe("idle");
	});

	it("concurrent launchPoker calls share the same child (no duplicate spawn)", async () => {
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: "/x" });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		// Probe resolves on the first attempt (after one poll delay).
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
		});

		// Fire two launches concurrently. The second should await the
		// first's in-flight promise and observe "ready" without
		// spawning a second child.
		const [a, b] = await Promise.all([svc.launchPoker(), svc.launchPoker()]);
		expect(a.status.state).toBe("ready");
		expect(b.status.state).toBe("ready");
		expect(spawn).toHaveBeenCalledTimes(1);
	});
});
