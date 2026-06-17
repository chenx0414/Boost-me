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
import { checkProjectPreflight, type ProjectPreflightError } from "../shared/agent/agent-files";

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
	/**
	 * Override the agentpoker registry entry. Tests pass a tmp dir
	 * with `package.json` + `node_modules/` pre-populated so the
	 * pre-flight check passes; production code omits this and reads
	 * from the static `PRESET_AGENTS` registry.
	 */
	overrideAgents?: readonly PresetAgent[];
}

export class AgentService {
	private readonly spawnFn: SpawnFn;
	private readonly fetchImpl: typeof fetch;
	private readonly readinessTimeoutMs: number;
	private readonly readinessPollMs: number;
	private readonly overrideAgents: readonly PresetAgent[] | undefined;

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
		this.overrideAgents = options.overrideAgents;
	}

	/**
	 * Idempotently launch the agentpoker dev server. Returns the URL
	 * the renderer should embed once the server is reachable.
	 *
	 * If a previous launch is still running for the same project dir,
	 * reuses it (returns the existing URL once it is `ready`).
	 */
	async launchPoker(): Promise<{ status: AgentLaunchStatus }> {
		const agent = this.overrideAgents?.find((a) => a.id === "agentpoker") ?? findAgent("agentpoker");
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

		// Pre-flight: verify the project is launch-ready. Doing this
		// BEFORE spawn lets us return a structured error with a numbered
		// remediation list — the dev server would otherwise crash 5–20s
		// later with an opaque "exit code 127" (vite not in
		// node_modules/.bin/) or "DATABASE_URL is undefined" (Nitro
		// boots but every request 500s).
		const preflight = checkProjectPreflight(agent.projectDir, {
			requiredEnvVars: agent.requiredEnvVars,
		});
		if (!preflight.ok && preflight.error) {
			const reason = renderPreflightError(preflight.error);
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
				const reason = renderChildExitError(code, signal, agent.projectDir);
				this.failures.set(agent.id, reason);
			}
		});

		// Probe the URL until it returns 200, or we time out.
		try {
			await this.waitForReady(url, proc);
		} catch (e) {
			// If the exit handler already set a structured failure
			// reason (e.g. code 127 → "command not found, run npm
			// install"), prefer it over the raw waitForReady throw
			// ("dev server 进程已退出 code=127"). The exit handler's
			// remediation list is more useful than the raw error.
			const existing = this.failures.get(agent.id);
			const reason = existing ?? (e instanceof Error ? e.message : String(e));
			if (!existing) this.failures.set(agent.id, reason);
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

/**
 * Render a structured pre-flight error into a numbered remediation
 * list. The result is a single string so it fits the existing
 * `AgentLaunchStatus` `reason` field; the renderer splits on `\n` if
 * it wants to render a `<ol>` instead of a single `<p>`.
 */
function renderPreflightError(e: ProjectPreflightError): string {
	const lines: string[] = [];
	if (e.kind === "missing-project") {
		lines.push(`项目目录不存在: ${e.projectDir}`);
		lines.push("请在 AGENT registry 中更新 projectDir，或检查路径是否被移动/删除");
	} else if (e.kind === "missing-package-json") {
		lines.push(`项目目录缺少 package.json: ${e.projectDir}`);
		lines.push("请确认 projectDir 指向的是 agentpoker 项目根目录");
	} else if (e.kind === "missing-node_modules") {
		lines.push(`项目尚未安装依赖 (node_modules 缺失): ${e.projectDir}`);
		lines.push("请先在终端运行：");
		lines.push(`  ${e.installCmd}`);
		lines.push("（首次安装可能需要 1–3 分钟）");
	} else if (e.kind === "missing-env") {
		lines.push(`项目缺少必要的环境变量: ${e.requiredVars.join(", ")}`);
		lines.push(`请在 ${e.envExample} 中设置（参考 ${e.envExample}.example）`);
		lines.push("然后点击「重试」");
	}
	return lines.join("\n");
}

/**
 * Translate a child-process exit code / signal into a structured
 * user-facing message. The pre-flight check in `doLaunch` should
 * catch the common "127" / "command not found" case BEFORE we
 * spawn, but this is a safety net for unexpected exits (e.g.
 * `node_modules` got deleted between the pre-flight and the spawn,
 * or a project-level config error surfaces a non-127 code).
 */
function renderChildExitError(code: number | null, signal: NodeJS.Signals | null, projectDir: string): string {
	const exitLine = `子进程退出: code=${code ?? "null"} signal=${signal ?? "null"}`;
	// Code 127 = shell's "command not found". The most common cause
	// for `npm run dev` is that `node_modules/` got removed after
	// the pre-flight, OR npm itself isn't on PATH.
	if (code === 127) {
		return [
			exitLine,
			"通常意味着 dev server 找不到要执行的命令（127 = command not found）",
			"最常见原因：项目 node_modules 缺失或 vite 未安装",
			`请确认 ${projectDir}/node_modules 存在；缺失则运行：`,
			`  cd "${projectDir}" && npm install`,
		].join("\n");
	}
	// ENOENT (code: null, signal: null) on Node ≥ 16.4 surfaces as
	// the child erroring before exec. Treat as the same family.
	if (code === null && signal === null) {
		return [
			exitLine,
			"子进程在启动前就崩溃了（code=null signal=null 常见于 ENOENT）",
			"请确认 npm 在 PATH 上，并且项目目录可访问",
		].join("\n");
	}
	return exitLine;
}
