#!/usr/bin/env node
/**
 * gateway-runner CLI entry point.
 *
 * Usage:
 *   gateway-runner [--cwd <path>] [--pi-binary <path>] [--stagger <ms>] [--grace <ms>]
 *                  <start | stop | status | restart <rpc|feishu|cron>>
 *
 * Exit codes:
 *   0  success
 *   1  runtime error
 *   2  usage error (bad args)
 */

import process from "node:process";
import { CliUsageError, USAGE, parseCli } from "./cli-parse.ts";
import { GatewaySupervisor } from "./supervisor.ts";
import { createInitialGatewayState, type GatewayProcessName, type GatewaySupervisorOptions } from "./types.ts";

/** Resolve the binary path: prefer --pi-binary, else fall back to PATH lookup. */
function resolvePiBinary(explicit: string | undefined): string {
	if (explicit) return explicit;
	// Fall back to `pi` on PATH. Process supervisor passes the string to
	// child_process.spawn which does the PATH resolution itself; we just
	// need any non-empty value.
	return "pi";
}

/** Build the supervisor options from parsed CLI flags. */
function buildOptions(parsed: ReturnType<typeof parseCli>): GatewaySupervisorOptions {
	const cwd = parsed.flags.cwd ?? process.cwd();
	const opts: GatewaySupervisorOptions = {
		cwd,
		piBinary: resolvePiBinary(parsed.flags.piBinary),
	};
	if (parsed.flags.staggerMs !== undefined) opts.staggerMs = parsed.flags.staggerMs;
	if (parsed.flags.graceMs !== undefined) opts.graceMs = parsed.flags.graceMs;
	return opts;
}

/**
 * Run a parsed command. Returns the exit code. Always safe to call from
 * the bin entry (handles its own try/catch + writes errors to stderr).
 */
export async function runCommand(args: string[]): Promise<number> {
	let parsed: ReturnType<typeof parseCli>;
	try {
		parsed = parseCli(args);
	} catch (err) {
		if (err instanceof CliUsageError) {
			process.stderr.write(`${err.message ? `${err.message}\n` : ""}${USAGE}\n`);
			return 2;
		}
		throw err;
	}

	const supervisor = new GatewaySupervisor(buildOptions(parsed));

	// Forward state transitions + logs as one-line JSON to stdout for
	// desktop-shell consumption. The shell can pipe `gateway-runner start`
	// and watch the stream.
	supervisor.onState((state) => {
		process.stdout.write(`${JSON.stringify({ kind: "state", state })}\n`);
	});
	supervisor.onLogs((line) => {
		process.stdout.write(`${JSON.stringify({ kind: "log", line })}\n`);
	});

	try {
		switch (parsed.command.kind) {
			case "start":
				await supervisor.start();
				// Keep the process alive until SIGTERM / SIGINT
				await new Promise<void>((resolve) => {
					const handler = (sig: NodeJS.Signals) => {
						process.stderr.write(`received ${sig}, stopping...\n`);
						resolve();
					};
					process.once("SIGTERM", handler);
					process.once("SIGINT", handler);
				});
				await supervisor.stop();
				return 0;
			case "stop":
				await supervisor.stop();
				process.stdout.write(`${JSON.stringify({ kind: "state", state: createInitialGatewayState() })}\n`);
				return 0;
			case "status":
				process.stdout.write(`${JSON.stringify({ kind: "state", state: supervisor.state() })}\n`);
				return 0;
			case "restart": {
				const name: GatewayProcessName = parsed.command.process;
				await supervisor.restart(name);
				process.stdout.write(`${JSON.stringify({ kind: "state", state: supervisor.state() })}\n`);
				return 0;
			}
		}
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		process.stderr.write(`error: ${message}\n`);
		return 1;
	}
}

// Allow `cli.js` to be required as a library too (for tests)
export { GatewaySupervisor } from "./supervisor.ts";

// `process.argv` is `[node, script, ...args]`
if (import.meta.url === `file://${process.argv[1]}`) {
	runCommand(process.argv.slice(2))
		.then((code) => {
			process.exit(code);
		})
		.catch((err) => {
			process.stderr.write(`fatal: ${err instanceof Error ? err.message : String(err)}\n`);
			process.exit(1);
		});
}
