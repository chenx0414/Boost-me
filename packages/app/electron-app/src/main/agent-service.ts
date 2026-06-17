/**
 * AgentService — main-process owner of the AGENT launch pipeline.
 *
 * The AGENT list lives in `src/shared/agent/registry.ts` (so renderer
 * and main see the same list). The service handles the *launch* side
 * of each agent — for now the only agent is `agentpoker`, which the
 * service spawns as a child `npm run dev` (Vite dev server) inside the
 * agentpoker project, then returns the local URL the renderer can
 * embed.
 *
 * Design notes:
 *   - One child process per agent. The service caches the process in
 *     a private field so subsequent `launchPoker` calls re-use the
 *     same one (idempotent).
 *   - The dev server is considered "ready" when a `GET /` returns
 *     200 within a short probe window. The renderer shows a
 *     "正在启动德州扑克服务…" placeholder while we wait.
 *   - The child is killed on app quit (`stopAll`) and on `launchPoker`
 *     if the project dir changed (e.g. `BOOST_ME_AGENTPOKER_DIR`
 *     flipped between launches). Killing the old one and spawning a
 *     fresh one is the simplest correctness guarantee.
 *   - The service never reads the project source; it only `spawn`s a
 *     process. That keeps it testable (inject a fake `spawn`).
 */

import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { findAgent, type PresetAgent } from "../shared/agent/registry";

/** Lifecycle states the renderer can render against. */
export type AgentLaunchStatus =
	| { state: "idle" }
	| { state: "starting" }
	| { state: "ready"; url: string }
	| { state: "failed"; reason: string };

/** Minimal `spawn` shape — lets tests inject a fake. */
export type SpawnFn = (
	command: string,
	args: readonly string[],
	options: SpawnOptions,
) => ChildProcess;

const DEFAULT_SPAWN: SpawnFn = (command, args, options) =>
	spawn(command, args as string[], options);

/** Time budget for the readiness probe (ms). */
export const READINESS_TIMEOUT_MS = 30_000;
/** Polling interval for the readiness probe (ms). */
export const READINESS_POLL_MS = 400;

export interface AgentServiceOptions {
	spawn?: SpawnFn;
	/**
	 * Optional fetch override. Defaults to global `fetch` (Node 18+).
	 * Tests inject a stub that resolves to a fake `Response` without
	 * touching the network.
	 */
	fetchImpl?: typeof fetch;
	/**
	 * Time budget for the readiness probe. Defaults to 30s. Tests
	 * override to a tiny value so they don't actually wait.
	 */
	readinessTimeoutMs?: number;
	/** Polling interval for the readiness probe. Tests override. */
	readinessPollMs?: number;
}

export class AgentService {
	private readonly spawnFn: SpawnFn;
	private readonly fetchImpl: typeof fetch;
	private readonly readinessTimeoutMs: number;
	private readonly readinessPollMs: number;

	/** Cache: agentId → running child process. */
	private readonly procs = new Map<string, ChildProcess>();
	/** Cache: agentId → last known ready URL. */
	private readonly readyUrls = new Map<string, string>();
	/** Cache: agentId → last failure reason (cleared on next launch). */
	private readonly failures = new Map<string, string>();
	/**
	 * In-flight launch promises. A second concurrent `launchPoker` for
	 * the same agent awaits the existing promise instead of spawning
	 * a duplicate child. Cleared when the launch resolves (success OR
	 * failure).
	 */
	private readonly inFlight = new Map<string, Promise<{ status: AgentLaunchStatus }>>();

	constructor(options: AgentServiceOptions = {}) {
		this.spawnFn = options.spawn ?? DEFAULT_SPAWN;
		this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
		this.readinessTimeoutMs = options.readinessTimeoutMs ?? READINESS_TIMEOUT_MS;
		this.readinessPollMs = options.readinessPollMs ?? READINESS_POLL_MS;
	}

	/**
	 * Idempotently launch the agentpoker dev server. Returns the URL
	 * the renderer should embed once the server is reachable.
	 *
	 * If a previous launch is still running for the same project dir,
	 * reuses it (returns the existing URL once it is `ready`).
	 */
	async launchPoker(): Promise<{ status: AgentLaunchStatus }> {
		const agent = findAgent("agentpoker");
		if (!agent) {
			return { status: { state: "failed", reason: "AGENT 列表里没有 agentpoker" } };
		}
		return this.launchAgent(agent);
	}

	/**
	 * Inspect the current lifecycle for an agent. Used by the IPC
	 * handler to poll for status without re-launching.
	 */
	getStatus(agentId: string): AgentLaunchStatus {
		if (this.readyUrls.has(agentId)) {
			return { state: "ready", url: this.readyUrls.get(agentId) as string };
		}
		if (this.procs.has(agentId)) {
			return { state: "starting" };
		}
		const failure = this.failures.get(agentId);
		if (failure) return { state: "failed", reason: failure };
		return { state: "idle" };
	}

	/** Kill every running child process. Called on app quit. */
	stopAll(): void {
		for (const [id, proc] of this.procs) {
			try {
				proc.kill();
			} catch {
				/* already dead */
			}
			this.procs.delete(id);
			this.readyUrls.delete(id);
			// Clear the failure reason too — `stopAll` is a deliberate
			// user-driven shutdown, not a crash. Leaving the failure
			// reason around would make `getStatus` show "failed" after
			// the next clean stop.
			this.failures.delete(id);
		}
	}

	/**
	 * Generic launch path — currently only the agentpoker `kind` is
	 * implemented, but the dispatch is here so a future AGENT can be
	 * added without rewriting callers.
	 */
	private async launchAgent(agent: PresetAgent): Promise<{ status: AgentLaunchStatus }> {
		// Reuse an in-flight launch for the same agent id so a rapid
		// second click doesn't spawn a duplicate child. The promise
		// is removed in the `finally` below.
		const existing = this.inFlight.get(agent.id);
		if (existing) return existing;

		const promise = this.doLaunch(agent);
		this.inFlight.set(agent.id, promise);
		try {
			return await promise;
		} finally {
			// Only clear if we are still the active in-flight (a
			// later launch may have replaced us; in that case leave
			// its entry alone).
			if (this.inFlight.get(agent.id) === promise) {
				this.inFlight.delete(agent.id);
			}
		}
	}

	private async doLaunch(agent: PresetAgent): Promise<{ status: AgentLaunchStatus }> {
		// Already running for this id? Reuse.
		if (this.procs.has(agent.id) && this.readyUrls.has(agent.id)) {
			return { status: { state: "ready", url: this.readyUrls.get(agent.id) as string } };
		}

		this.failures.delete(agent.id);

		if (agent.kind !== "agentpoker") {
			const reason = `未实现的 AGENT kind: ${agent.kind}`;
			this.failures.set(agent.id, reason);
			return { status: { state: "failed", reason } };
		}

		// Kill any stale entry (defensive — `procs.has` was just false).
		if (this.procs.has(agent.id)) {
			const old = this.procs.get(agent.id) as ChildProcess;
			try {
				old.kill();
			} catch {
				/* ignore */
			}
			this.procs.delete(agent.id);
		}

		const url = `http://localhost:${agent.devPort}/`;

		// Spawn the dev server. We use `npm run dev` (not `vite dev`
		// directly) so node_modules / PATH / Vite version stay the
		// agentpoker project's responsibility. Detached: false so the
		// child dies with us; stdio: ignore so a chatty dev server
		// doesn't blow up the Boost-me main process logs.
		const proc = this.spawnFn("npm", ["run", "dev"], {
			cwd: agent.projectDir,
			stdio: "ignore",
			detached: false,
			env: { ...process.env, BROWSER: "none" },
		});
		this.procs.set(agent.id, proc);

		// If the child dies during boot, mark failed promptly.
		proc.once("exit", (code, signal) => {
			if (this.procs.get(agent.id) === proc) {
				this.procs.delete(agent.id);
				this.readyUrls.delete(agent.id);
				const reason =
					`code=${code ?? "null"} signal=${signal ?? "null"}` +
					` — 请确认 agentpoker 目录存在并已运行 \`npm install\``;
				this.failures.set(agent.id, reason);
			}
		});

		// Probe the URL until it returns 200, or we time out.
		try {
			await this.waitForReady(url, proc);
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			this.failures.set(agent.id, reason);
			// Best-effort kill so we don't leave a zombie.
			try {
				proc.kill();
			} catch {
				/* ignore */
			}
			this.procs.delete(agent.id);
			return { status: { state: "failed", reason } };
		}

		this.readyUrls.set(agent.id, url);
		return { status: { state: "ready", url } };
	}

	private async waitForReady(url: string, proc: ChildProcess): Promise<void> {
		const deadline = Date.now() + this.readinessTimeoutMs;
		const f = this.fetchImpl;
		// eslint-disable-next-line no-constant-condition
		while (true) {
			if (Date.now() > deadline) {
				throw new Error(`dev server 在 ${this.readinessTimeoutMs}ms 内未就绪 (${url})`);
			}
			// If the child has already exited, fail fast with the exit
			// reason — the readiness probe would just hang otherwise.
			// Two real-world cases:
			//   - natural crash: `exitCode` is set, `signalCode` is null
			//   - killed by stopAll: `killed` is true, `exitCode` stays null
			//   - both flags are set on EventEmitter fakes that mirror
			//     Node's contract; we accept either.
			if (proc.exitCode !== null) {
				throw new Error(`dev server 进程已退出 code=${proc.exitCode}`);
			}
			if (proc.killed) {
				throw new Error("dev server 进程被 stopAll 终止");
			}
			try {
				const res = await f(url, { method: "GET" });
				if (res.ok) return;
			} catch {
				/* not up yet — keep polling */
			}
			await new Promise((r) => setTimeout(r, this.readinessPollMs));
		}
	}
}
