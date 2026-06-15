/**
 * Public types for the gateway-runner supervisor.
 *
 * The supervisor wraps three child processes that the Boost-me desktop
 * expects to be running:
 *   - rpc-mode (the JSON-stdio headless agent used for cron and chat sessions)
 *   - feishu-chat-bot (the Feishu long-connection WebSocket client)
 *   - cron daemon (stub in this MVP)
 *
 * Each slot exposes a state string matching the spec section 4.3 shape.
 */

/** Names of the supervised children. */
export type GatewayProcessName = "rpc" | "feishu" | "cron";

/** Rpc slot state. */
export type RpcState = "starting" | "up" | "down" | "error";

/** Feishu slot state. */
export type FeishuState = "connecting" | "connected" | "disconnected" | "error";

/** Cron slot state. */
export type CronState = "starting" | "running" | "idle" | "down" | "error";

/** Snapshot of the whole gateway. */
export interface GatewayState {
	rpc: RpcState;
	feishu: FeishuState;
	cron: CronState;
	errors: Array<{ process: GatewayProcessName; message: string; ts: number }>;
}

/** A captured line from a child's stdout or stderr. */
export interface LogLine {
	process: GatewayProcessName;
	stream: "stdout" | "stderr";
	line: string;
	ts: number;
}

/** Handle returned from onState / onLogs. Calling it unsubscribes. */
export type Unsubscribe = () => void;

/**
 * Description of how to spawn a child. The supervisor uses a single
 * command (the `pi` binary) with different `--mode` flags; this struct
 * stays close to `child_process.spawn` so tests can fake it directly.
 */
export interface SpawnSpec {
	command: string;
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
}

/** Public options for the supervisor. */
export interface GatewaySupervisorOptions {
	/** Working directory shared by all three children. */
	cwd: string;
	/** Path (or name resolvable via PATH) of the `pi` binary. */
	piBinary: string;
	/** Environment passed to every child (merged with process.env). */
	env?: NodeJS.ProcessEnv;
	/** Time (ms) between starting adjacent children. Default 1000. */
	staggerMs?: number;
	/** Time (ms) to wait between SIGTERM and SIGKILL during stop/restart. Default 5000. */
	graceMs?: number;
	/** Injectable spawn function (used by tests to fake child_process.spawn). */
	spawn?: (spec: SpawnSpec) => ChildHandle;
}

/**
 * Minimal child-handle shape the supervisor depends on. Mirrors
 * `child_process.ChildProcess` for the methods we touch: stdout/stderr
 * line streams, 'exit' / 'error' / 'close' events, and a kill().
 */
export interface ChildHandle {
	pid?: number;
	readonly stdout: LineStream | null;
	readonly stderr: LineStream | null;
	/** Subscribe to one of: "exit", "error", "close". Returns unsubscribe. */
	on(event: "exit" | "error" | "close", listener: (...args: unknown[]) => void): () => void;
	kill(signal?: NodeJS.Signals | number): boolean;
}

/**
 * A line-stream that emits one line at a time. Tests fake this with a
 * tiny EventEmitter to drive state transitions without spawning a real
 * process.
 */
export interface LineStream {
	on(event: "data", listener: (chunk: string) => void): () => void;
}

/** Initial state value used when the supervisor is constructed. */
export function createInitialGatewayState(): GatewayState {
	return {
		rpc: "starting",
		feishu: "disconnected",
		cron: "down",
		errors: [],
	};
}
