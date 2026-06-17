// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { AgentService, type SpawnFn } from "../../src/main/agent-service";
import type { PresetAgent } from "../../src/shared/agent/registry";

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

/** Build a tmp dir that satisfies the pre-flight check (package.json + node_modules + .env.local). */
function makeFakeProject(homedir: string): string {
	const dir = join(homedir, "agentpoker");
	mkdirSync(join(dir, "node_modules"), { recursive: true });
	writeFileSync(join(dir, "package.json"), '{"name":"agentpoker","scripts":{"dev":"vite dev"}}');
	writeFileSync(join(dir, ".env.local"), "DATABASE_URL=postgres://test\n");
	return dir;
}

function makeAgent(projectDir: string): PresetAgent {
	return {
		id: "agentpoker",
		kind: "agentpoker",
		name: "德州扑克选手",
		eyebrow: "AGENT 01 / Poker Player",
		description: "test",
		projectDir,
		devPort: 3000,
		requiredEnvVars: ["DATABASE_URL"],
	};
}

describe("AgentService (req-10)", () => {
	const realFetch = globalThis.fetch;
	let homedir: string;
	let agent: PresetAgent;

	beforeEach(() => {
		homedir = mkdtempSync(join(tmpdir(), "boost-me-agent-svc-"));
		agent = makeAgent(makeFakeProject(homedir));
	});

	afterEach(() => {
		globalThis.fetch = realFetch;
		rmSync(homedir, { recursive: true, force: true });
	});

	it("launchPoker returns ready with the configured URL once the dev server responds 200", async () => {
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: agent.projectDir });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		// Probe resolves ok on the first try.
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
			overrideAgents: [agent],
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
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: agent.projectDir });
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
			overrideAgents: [agent],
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
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: agent.projectDir });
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
			overrideAgents: [agent],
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
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: agent.projectDir });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
			overrideAgents: [agent],
		});

		await svc.launchPoker();
		expect(svc.getStatus("agentpoker").state).toBe("ready");
		svc.stopAll();
		expect(fakeChild.killed).toBe(true);
		expect(svc.getStatus("agentpoker").state).toBe("idle");
	});

	it("concurrent launchPoker calls share the same child (no duplicate spawn)", async () => {
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: agent.projectDir });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		// Probe resolves on the first attempt (after one poll delay).
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
			overrideAgents: [agent],
		});

		// Fire two launches concurrently. The second should await the
		// first's in-flight promise and observe "ready" without
		// spawning a second child.
		const [a, b] = await Promise.all([svc.launchPoker(), svc.launchPoker()]);
		expect(a.status.state).toBe("ready");
		expect(b.status.state).toBe("ready");
		expect(spawn).toHaveBeenCalledTimes(1);
	});

	// ----- req-10 cold-start fix: pre-flight check -----

	it("launchPoker fails with a structured 'missing-node_modules' reason when deps are not installed (the original 127 cold-start bug)", async () => {
		// Build a project that has package.json but NO node_modules
		// (and no .env) — this is the user's actual state right now.
		const dir = join(homedir, "broken-agentpoker");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"agentpoker"}');
		const brokenAgent = makeAgent(dir);

		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: dir });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
			overrideAgents: [brokenAgent],
		});

		const result = await svc.launchPoker();
		expect(result.status.state).toBe("failed");
		if (result.status.state === "failed") {
			// Pre-flight catches it BEFORE we ever spawn. The reason is
			// a numbered remediation list (multi-line).
			expect(result.status.reason).toMatch(/node_modules/);
			expect(result.status.reason).toMatch(/npm install/);
			expect(result.status.reason).toContain(dir);
		}
		// CRITICAL: spawn must NOT be called. The whole point of the
		// pre-flight is to fail fast before wasting 30s on a doomed
		// spawn + readiness loop.
		expect(spawn).not.toHaveBeenCalled();
	});

	it("launchPoker fails with a structured 'missing-env' reason when DATABASE_URL is undeclared", async () => {
		const dir = join(homedir, "no-env-agentpoker");
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"agentpoker"}');
		// .env.local exists but doesn't declare DATABASE_URL.
		writeFileSync(join(dir, ".env.local"), "FOO=bar\n");
		const brokenAgent = makeAgent(dir);

		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: dir });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		const fetchImpl = vi.fn(async () => ({ ok: true } as Response));
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 1000,
			readinessPollMs: 50,
			overrideAgents: [brokenAgent],
		});

		const result = await svc.launchPoker();
		expect(result.status.state).toBe("failed");
		if (result.status.state === "failed") {
			expect(result.status.reason).toMatch(/DATABASE_URL/);
		}
		expect(spawn).not.toHaveBeenCalled();
	});

	it("exit code 127 (the original bug) is translated to a 127-specific remediation message", async () => {
		// Project passes pre-flight but the child still dies with 127
		// (e.g. node_modules deleted between pre-flight and spawn).
		const fakeChild = new FakeChild("npm", ["run", "dev"], { cwd: agent.projectDir });
		const spawn = vi.fn<SpawnFn>(makeFakeSpawn(fakeChild));
		const fetchImpl = vi.fn(async () => {
			throw new Error("ECONNREFUSED");
		});
		const svc = new AgentService({
			spawn,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			readinessTimeoutMs: 3000,
			readinessPollMs: 20,
			overrideAgents: [agent],
		});

		// Simulate 127 = command not found, which is what npm returns
		// when its `vite dev` script can't find vite in
		// node_modules/.bin/.
		setTimeout(() => {
			(fakeChild as unknown as { exitCode: number | null }).exitCode = 127;
			fakeChild.emit("exit", 127, null);
		}, 30);
		const result = await svc.launchPoker();
		expect(result.status.state).toBe("failed");
		if (result.status.state === "failed") {
			expect(result.status.reason).toMatch(/code=127/);
			expect(result.status.reason).toMatch(/command not found/);
			expect(result.status.reason).toMatch(/npm install/);
		}
	});
});
