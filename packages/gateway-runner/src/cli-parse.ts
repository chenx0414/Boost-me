/**
 * Command parser for the gateway-runner CLI.
 *
 * Grammar:
 *   gateway-runner [--cwd <path>] [--pi-binary <path>] [--stagger <ms>] [--grace <ms>]
 *                  <start | stop | status | restart <rpc|feishu|cron>> [--help]
 *
 * Returns a ParsedCommand on success; throws CliUsageError on bad input
 * so the caller can render a friendly stderr message + exit code 2.
 */

import type { GatewayProcessName } from "./types.ts";

export type CliCommand =
	| { kind: "start" }
	| { kind: "stop" }
	| { kind: "status" }
	| { kind: "restart"; process: GatewayProcessName };

export interface ParsedFlags {
	cwd?: string;
	piBinary?: string;
	staggerMs?: number;
	graceMs?: number;
}

export interface ParsedCommand {
	flags: ParsedFlags;
	command: CliCommand;
}

export class CliUsageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CliUsageError";
	}
}

const KNOWN_FLAGS = new Set(["--cwd", "--pi-binary", "--stagger", "--grace", "--help", "-h"]);
const VALID_PROCESSES: GatewayProcessName[] = ["rpc", "feishu", "cron"];

function parseIntegerFlag(value: string, flag: string): number {
	const n = Number(value);
	if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
		throw new CliUsageError(`Invalid value for ${flag}: ${JSON.stringify(value)} (must be a non-negative integer)`);
	}
	return n;
}

export function parseCli(args: string[]): ParsedCommand {
	const flags: ParsedFlags = {};
	const positional: string[] = [];

	let i = 0;
	while (i < args.length) {
		const arg = args[i];
		if (arg === undefined) break;
		if (arg === "--cwd") {
			const v = args[++i];
			if (v === undefined) throw new CliUsageError("--cwd requires a value");
			flags.cwd = v;
		} else if (arg === "--pi-binary") {
			const v = args[++i];
			if (v === undefined) throw new CliUsageError("--pi-binary requires a value");
			flags.piBinary = v;
		} else if (arg === "--stagger") {
			const v = args[++i];
			if (v === undefined) throw new CliUsageError("--stagger requires a value");
			flags.staggerMs = parseIntegerFlag(v, "--stagger");
		} else if (arg === "--grace") {
			const v = args[++i];
			if (v === undefined) throw new CliUsageError("--grace requires a value");
			flags.graceMs = parseIntegerFlag(v, "--grace");
		} else if (arg === "--help" || arg === "-h") {
			// Help is handled by the bin entry, not by parseCli. We signal
			// it by returning a special "help" command equivalent: an
			// empty command list. Easiest: throw so the bin prints usage.
			throw new CliUsageError("");
		} else if (arg.startsWith("--")) {
			throw new CliUsageError(`Unknown flag: ${arg} (known: ${[...KNOWN_FLAGS].join(", ")})`);
		} else {
			positional.push(arg);
		}
		i++;
	}

	const [verb, target] = positional;

	if (verb === undefined) {
		throw new CliUsageError("Missing command. Use one of: start | stop | status | restart <rpc|feishu|cron>");
	}

	switch (verb) {
		case "start":
			return { flags, command: { kind: "start" } };
		case "stop":
			return { flags, command: { kind: "stop" } };
		case "status":
			return { flags, command: { kind: "status" } };
		case "restart": {
			if (target === undefined) {
				throw new CliUsageError("restart requires a process name: restart <rpc|feishu|cron>");
			}
			if (!VALID_PROCESSES.includes(target as GatewayProcessName)) {
				throw new CliUsageError(
					`Unknown process for restart: ${target} (must be one of: ${VALID_PROCESSES.join(", ")})`,
				);
			}
			return { flags, command: { kind: "restart", process: target as GatewayProcessName } };
		}
		default:
			throw new CliUsageError(
				`Unknown command: ${verb} (must be one of: start | stop | status | restart <rpc|feishu|cron>)`,
			);
	}
}

export const USAGE =
	"Usage: gateway-runner [--cwd <path>] [--pi-binary <path>] [--stagger <ms>] [--grace <ms>] " +
	"<start | stop | status | restart <rpc|feishu|cron>>";
