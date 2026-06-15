/**
 * ProcessSupervisor: spawns and supervises the three Boost-me gateway
 * child processes (rpc-mode, feishu-chat-bot, cron) by shelling out to
 * the `pi` CLI.
 *
 * Independent of `@earendil-works/pi-coding-agent` per spec section 4.1.
 *
 * Lifecycle (per spec section 4.3):
 *   start()  - serial spawn rpc -> feishu -> cron with 1s stagger.
 *              Resolves after all three are spawned (NOT after they
 *              report healthy; that comes via state observers).
 *   stop()   - reverse-order SIGTERM, 5s grace per child, SIGKILL on
 *              stragglers. Idempotent.
 *   restart()- SIGTERM one child, wait for close, spawn replacement.
 *              Escalates to SIGKILL after graceMs.
 *
 * State observation:
 *   onState(cb) - fires on every state transition (and once with the
 *                 initial state on subscribe).
 *   onLogs(cb)  - fires once per captured stdout/stderr line.
 *
 * Initial state (before start):
 *   { rpc: "starting", feishu: "disconnected", cron: "down" }
 *
 * The `cron` slot is a stub in this MVP: the child is spawned with
 * `--mode cron` (a placeholder mode the supervisor itself doesn't
 * define), but the slot's state stays "down" because the cron daemon
 * isn't yet implemented. See docs/implementation-notes.html.
 */

import { spawn as nodeSpawn } from "node:child_process";
import {
	type ChildHandle,
	type CronState,
	type FeishuState,
	type GatewayProcessName,
	type GatewayState,
	type GatewaySupervisorOptions,
	type LogLine,
	type RpcState,
	type SpawnSpec,
	type Unsubscribe,
	createInitialGatewayState,
} from "./types.ts";
import { killProcessTree } from "./utils/kill-process-tree.ts";

/** Wait helper. Uses globalThis.setTimeout so test fakes (vi.useFakeTimers)
 *  can advance it with vi.advanceTimersByTimeAsync. We DO NOT unref
 *  the timer: vi's fake-clock advance is microtask-driven and an
 *  unref'd timer can confuse some test environments. */
function wait(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

interface Slot {
	name: GatewayProcessName;
	args: string[];
	child: ChildHandle | undefined;
	state: RpcState | FeishuState | CronState;
	startedAt: number | undefined;
}

const DEFAULT_STAGGER_MS = 1000;
const DEFAULT_GRACE_MS = 5000;

/** Subset of node:child_process that we touch. Lets tests fake spawn. */
type SpawnFn = (spec: SpawnSpec) => ChildHandle;

const realSpawn: SpawnFn = (spec) => {
	const child = nodeSpawn(spec.command, spec.args, {
		cwd: spec.cwd,
		env: spec.env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	// Real Node ChildProcess has a richer event/stream surface than
	// our minimal ChildHandle; the cast is bounded by the methods we
	// actually use in the supervisor (on/stdout/stderr/kill).
	return child as unknown as ChildHandle;
};

export class GatewaySupervisor {
	private readonly opts: Required<Omit<GatewaySupervisorOptions, "env">> & {
		env: NodeJS.ProcessEnv;
	};
	private readonly spawnFn: SpawnFn;
	private readonly slots: Record<GatewayProcessName, Slot>;
	private currentState: GatewayState;
	private stateListeners = new Set<(s: GatewayState) => void>();
	private logListeners = new Set<(l: LogLine) => void>();
	private startPromise: Promise<void> | undefined;
	private stopping = false;
	private stopped = false;

	constructor(opts: GatewaySupervisorOptions) {
		this.opts = {
			cwd: opts.cwd,
			piBinary: opts.piBinary,
			env: opts.env ?? {},
			staggerMs: opts.staggerMs ?? DEFAULT_STAGGER_MS,
			graceMs: opts.graceMs ?? DEFAULT_GRACE_MS,
			spawn: opts.spawn ?? realSpawn,
		};
		this.spawnFn = this.opts.spawn as SpawnFn;
		this.currentState = createInitialGatewayState();
		this.slots = {
			rpc: { name: "rpc", args: ["--mode", "rpc"], child: undefined, state: "starting", startedAt: undefined },
			feishu: {
				name: "feishu",
				args: ["--mode", "feishu-chat-bot"],
				child: undefined,
				state: "disconnected",
				startedAt: undefined,
			},
			cron: { name: "cron", args: ["--mode", "cron"], child: undefined, state: "down", startedAt: undefined },
		};
	}

	// ============================================================
	// Public API
	// ============================================================

	/** Snapshot the current state. Returns a fresh copy. */
	state(): GatewayState {
		return {
			rpc: this.currentState.rpc,
			feishu: this.currentState.feishu,
			cron: this.currentState.cron,
			errors: [...this.currentState.errors],
		};
	}

	/** Subscribe to state transitions. Fires once immediately with the
	 *  current state, then again on every change. Returns Unsubscribe. */
	onState(listener: (s: GatewayState) => void): Unsubscribe {
		this.stateListeners.add(listener);
		listener(this.state());
		return () => this.stateListeners.delete(listener);
	}

	/** Subscribe to log lines. Returns Unsubscribe. */
	onLogs(listener: (l: LogLine) => void): Unsubscribe {
		this.logListeners.add(listener);
		return () => this.logListeners.delete(listener);
	}

	/** Start all three children. Idempotent. */
	async start(): Promise<void> {
		if (this.startPromise) return this.startPromise;
		this.startPromise = this.doStart();
		return this.startPromise;
	}

	/** Stop all three children. Idempotent. */
	async stop(): Promise<void> {
		if (this.stopping) {
			// wait for the in-flight stop to finish
			while (this.stopping) await wait(10);
			return;
		}
		this.stopping = true;
		try {
			await this.doStop();
		} finally {
			this.stopped = true;
			this.stopping = false;
		}
	}

	/** Restart a single child. Throws on unknown names. */
	async restart(name: GatewayProcessName): Promise<void> {
		const slot = this.slots[name];
		if (!slot) throw new Error(`Unknown gateway process: ${String(name)}`);
		if (this.stopped) throw new Error("Supervisor is stopped; cannot restart");
		await this.restartSlot(slot);
	}

	// ============================================================
	// Implementation
	// ============================================================

	private async doStart(): Promise<void> {
		// rpc first
		await this.spawnSlot(this.slots.rpc);
		if (this.opts.staggerMs > 0) await wait(this.opts.staggerMs);

		// feishu second
		await this.spawnSlot(this.slots.feishu);
		if (this.opts.staggerMs > 0) await wait(this.opts.staggerMs);

		// cron last (stub in this MVP — child gets spawned, slot stays "down")
		await this.spawnSlot(this.slots.cron);
	}

	private async spawnSlot(slot: Slot): Promise<void> {
		const spec: SpawnSpec = {
			command: this.opts.piBinary,
			args: slot.args,
			cwd: this.opts.cwd,
			env: { ...process.env, ...this.opts.env },
		};
		const child = this.spawnFn(spec);
		slot.child = child;
		slot.startedAt = Date.now();

		// Wire stdout/stderr → onLogs
		if (child.stdout) {
			child.stdout.on("data", (chunk) => {
				this.emitLog(slot.name, "stdout", String(chunk));
			});
		}
		if (child.stderr) {
			child.stderr.on("data", (chunk) => {
				this.emitLog(slot.name, "stderr", String(chunk));
			});
		}

		// Promote to "up" / "connecting" once the child registers as alive.
		// We treat `spawn returning` as the cue (real Node ChildProcess fires
		// 'spawn' event; fakes just call spawn() and we assume alive).
		// A more robust impl would wait for "spawn" event; for the MVP the
		// spawn-succeeded assumption is enough.
		if (slot.name === "rpc") {
			this.transitionRpc("up");
		} else if (slot.name === "feishu") {
			this.transitionFeishu("connecting");
		}
		// cron slot stays "down" in this MVP (stub)

		// Wire child lifecycle events
		child.on("error", (err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			this.pushError(slot.name, message);
			if (slot.name === "rpc") this.transitionRpc("error");
			else if (slot.name === "feishu") this.transitionFeishu("error");
			else this.transitionCron("error");
		});
		child.on("exit", (code: unknown, signal: unknown) => {
			// A non-zero exit is an error; a signal-killed exit is normal
			// shutdown (we sent SIGTERM/SIGKILL ourselves). Distinguish them.
			if (typeof code === "number" && code !== 0) {
				this.pushError(slot.name, `exited with code ${String(code)}`);
				if (slot.name === "rpc") this.transitionRpc("error");
				else if (slot.name === "feishu") this.transitionFeishu("error");
				else this.transitionCron("error");
			} else if (slot.name === "rpc") {
				this.transitionRpc("down");
			} else if (slot.name === "feishu") {
				this.transitionFeishu("disconnected");
			} else {
				this.transitionCron("down");
			}
			// Suppress unused-arg warning without changing the signature
			void signal;
		});
	}

	private async doStop(): Promise<void> {
		// Stop in reverse order: cron, feishu, rpc.
		const order: GatewayProcessName[] = ["cron", "feishu", "rpc"];
		await Promise.all(order.map((name) => this.stopSlot(this.slots[name])));
	}

	private async stopSlot(slot: Slot): Promise<void> {
		const child = slot.child;
		if (!child) return;
		// Already dead? Treat close as immediate.
		try {
			child.kill("SIGTERM");
		} catch {
			return;
		}
		const closed = this.waitForClose(child, this.opts.graceMs);
		const result = await closed;
		if (result === "timeout") {
			// Escalate. Try the process-tree kill first (real-world semantics
			// on Unix), then a direct child.kill() as a backup so callers
			// that record the signal (tests, monitor tooling) see SIGKILL.
			try {
				killProcessTree(child);
			} catch {
				/* best-effort */
			}
			try {
				child.kill("SIGKILL");
			} catch {
				/* best-effort */
			}
		}
		slot.child = undefined;
	}

	private async restartSlot(slot: Slot): Promise<void> {
		await this.stopSlot(slot);
		// Brief settle to let process resources release
		await wait(50);
		await this.spawnSlot(slot);
	}

	private waitForClose(
		child: ChildHandle,
		graceMs: number,
	): Promise<"closed" | "timeout"> {
		return new Promise((resolve) => {
			let settled = false;
			const onClose = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve("closed");
			};
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				resolve("timeout");
			}, graceMs);
			// The real ChildProcess emits 'close' (not 'exit') for full cleanup.
			// For our fake handle, both events carry the same signal.
			child.on("close", onClose);
			// Also accept 'exit' as a fallback (some platforms).
			child.on("exit", onClose);
		});
	}

	// ============================================================
	// State transitions
	// ============================================================

	private transitionRpc(next: RpcState): void {
		if (this.currentState.rpc === next) return;
		this.currentState = { ...this.currentState, rpc: next };
		this.notifyState();
	}
	private transitionFeishu(next: FeishuState): void {
		if (this.currentState.feishu === next) return;
		this.currentState = { ...this.currentState, feishu: next };
		this.notifyState();
	}
	private transitionCron(next: CronState): void {
		if (this.currentState.cron === next) return;
		this.currentState = { ...this.currentState, cron: next };
		this.notifyState();
	}
	private pushError(process: GatewayProcessName, message: string): void {
		const errors = [
			...this.currentState.errors,
			{ process, message, ts: Date.now() },
		];
		// cap to last 50 to keep memory bounded
		const trimmed = errors.length > 50 ? errors.slice(errors.length - 50) : errors;
		this.currentState = { ...this.currentState, errors: trimmed };
		this.notifyState();
	}
	private notifyState(): void {
		const snapshot = this.state();
		for (const l of this.stateListeners) l(snapshot);
	}
	private emitLog(process: GatewayProcessName, stream: "stdout" | "stderr", line: string): void {
		const log: LogLine = { process, stream, line, ts: Date.now() };
		for (const l of this.logListeners) l(log);
	}
}
