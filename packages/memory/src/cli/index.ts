#!/usr/bin/env node
import { loadMemoryConfig, toTdaiConfig } from "../config.ts";
import { FakeLLMRunnerFactory } from "../pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../pi/host-adapter.ts";
import { TdaiCoreRuntime } from "../runtime/tdai-core-runtime.ts";
import type { Logger } from "../tencent/core/types.ts";
import { handleCommand } from "./commands.ts";

const config = loadMemoryConfig();
const noopLogger: Logger = {
	debug: () => {},
	info: () => {},
	warn: (...args: unknown[]) => console.warn(...args),
	error: (...args: unknown[]) => console.error(...args),
};
const llmFactory = new FakeLLMRunnerFactory();
const hostAdapter = new PiHostAdapter({
	dataDir: config.dataDir,
	llmFactory,
	logger: noopLogger,
	defaultUserId: config.userId,
});
const runtime = new TdaiCoreRuntime({
	context: {
		userId: config.userId,
		sessionId: "cli",
		sessionKey: "cli",
		workspaceDir: process.cwd(),
		dataDir: config.dataDir,
	},
	hostAdapter,
	llmFactory,
	config: toTdaiConfig(config),
});

const [command = "help", ...args] = process.argv.slice(2);

await runtime.initialize();
try {
	if (command === "help" || command === "--help" || command === "-h") {
		printUsage();
	} else {
		try {
			const result = await handleCommand(command, args, runtime);
			console.log(JSON.stringify(result, null, 2));
		} catch (err) {
			console.error(err instanceof Error ? err.message : String(err));
			process.exitCode = 1;
		}
	}
} finally {
	await runtime.destroy();
}

function printUsage(): void {
	console.log(
		[
			"boostme-memory - Boost-me native memory CLI (TdaiCore-backed)",
			"",
			"Usage: boostme-memory <command> [args]",
			"",
			"Commands:",
			"  init                                     Print configured data dir",
			"  verify                                   Verify TdaiCore runtime health",
			"  search <query>                           Search L1/L2/L3 memories",
			"  remember <content>                       Capture an L1 atom",
			"  user-fact <content>                      Capture an L3 persona fact",
			"  skill-crystallize <name> <content>       Write an L2 skill",
			"  import <filePath>                        Import a file (workspace-bounded) into L0",
			"  import-text <content>                    Import raw text into L0",
			"  recent [limit]                           List recent records (limit <= 100)",
			"  list [L0|L1|L2|L3]                       List records (optionally filtered)",
			"  get <id>                                 Fetch a record by id (id-prefix dispatch)",
			"  rm <id>                                  Remove a record by id (id-prefix dispatch)",
			"  build-l2                                 Trigger L2 scene block aggregation",
			"  search-l2 <query>                        Search L2 scene blocks",
			"  status-l2                                Show L2 status",
			"  stats                                    Show L0/L1/L2/L3 record counts",
			"  persona-get                              List L3 persona records",
			"  help                                     Show this message",
		].join("\n"),
	);
}
