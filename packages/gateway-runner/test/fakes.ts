/**
 * Test helpers for ProcessSupervisor: fake child handles that we can
 * drive by hand to simulate stdout, stderr, exit, error, and close
 * events without spawning real processes.
 */
import type { ChildHandle, LineStream } from "../src/types.ts";

export class FakeLineStream implements LineStream {
	private listeners = new Set<(chunk: string) => void>();
	on(event: "data", listener: (chunk: string) => void): () => void {
		if (event !== "data") throw new Error(`FakeLineStream only emits "data", got "${event}"`);
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	/** Push a line to all subscribers. */
	push(line: string): void {
		for (const listener of this.listeners) listener(line);
	}
	listenerCount(): number {
		return this.listeners.size;
	}
}

type EventName = "exit" | "error" | "close";
type EventArgs<E extends EventName> = E extends "exit"
	? [code: number | null, signal: NodeJS.Signals | null]
	: E extends "error"
		? [err: Error]
		: E extends "close"
			? [code: number | null, signal: NodeJS.Signals | null]
			: never;

export interface FakeChildHandle extends ChildHandle {
	readonly stdout: FakeLineStream;
	readonly stderr: FakeLineStream;
	emit<E extends EventName>(event: E, ...args: EventArgs<E>): void;
	killSignals: Array<NodeJS.Signals | number>;
}

/** Build a fresh fake child with stdout/stderr line streams. */
export function makeFakeChild(): FakeChildHandle {
	const stdout = new FakeLineStream();
	const stderr = new FakeLineStream();
	const listeners: Record<EventName, Set<(...args: unknown[]) => void>> = {
		exit: new Set(),
		error: new Set(),
		close: new Set(),
	};
	const child: FakeChildHandle = {
		pid: undefined,
		stdout,
		stderr,
		killSignals: [],
		on(event, listener) {
			listeners[event].add(listener as (...args: unknown[]) => void);
			return () => listeners[event].delete(listener as (...args: unknown[]) => void);
		},
		emit(event, ...args) {
			for (const l of listeners[event]) l(...args);
		},
		kill(signal) {
			child.killSignals.push(signal ?? "SIGTERM");
			return true;
		},
	};
	return child;
}

/** Convenience: every child the supervisor spawns, in spawn order. */
export interface SpawnRecord {
	process: "rpc" | "feishu" | "cron";
	args: string[];
	child: FakeChildHandle;
}

/** Build a `spawn` function that hands out fakes and records every call. */
export function makeFakeSpawn(): {
	spawn: (spec: { args: string[] }) => FakeChildHandle;
	records: SpawnRecord[];
} {
	const records: SpawnRecord[] = [];
	const spawn = (spec: { args: string[] }): FakeChildHandle => {
		const argMode = spec.args.find((a) => a === "--mode") ?? "";
		const mode = spec.args[spec.args.indexOf(argMode) + 1] ?? "";
		const process = mode === "rpc" ? "rpc" : mode === "feishu-chat-bot" ? "feishu" : "cron";
		const child = makeFakeChild();
		records.push({ process, args: spec.args, child });
		return child;
	};
	return { spawn, records };
}
