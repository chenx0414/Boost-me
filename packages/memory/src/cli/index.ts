#!/usr/bin/env node
import { loadMemoryConfig } from "../config.ts";
import { DefaultMemoryRuntimeFactory } from "../core/runtime-factory.ts";
import type { MemoryLayer } from "../types.ts";

const config = loadMemoryConfig();
const runtime = new DefaultMemoryRuntimeFactory(config).create({
	userId: config.userId,
	sessionId: "cli",
	sessionKey: "cli",
	workspaceDir: process.cwd(),
	dataDir: config.dataDir,
});

const [command = "verify", ...args] = process.argv.slice(2);

await runtime.initialize();
try {
	if (command === "help" || command === "--help" || command === "-h") {
		printUsage();
	} else {
		await runCommand(command, args);
	}
} finally {
	await runtime.destroy();
}

function printUsage(): void {
	console.log(
		[
			"boostme-memory - Boost-me native memory CLI",
			"",
			"Usage: boostme-memory <command> [args]",
			"",
			"Commands:",
			"  init                                     Print configured data dir",
			"  verify                                   Verify runtime health",
			"  search <query>                           Search all layers",
			"  remember <content>                       Store an L1 atom",
			"  user-fact <content>                      Store an L3 persona fact",
			"  skill-crystallize <name> <content>       Store an L2 skill",
			"  import <filePath>                        Import a file (inside cwd) into L0",
			"  import-text <content>                    Import raw text into L0",
			"  recent [limit]                           List recent records (limit <= 100)",
			"  list [L0|L1|L2|L3]                       List records (optionally filtered)",
			"  get <id>                                 Fetch a record by id",
			"  rm <id>                                  Remove a record by id",
			"  pool1-import <filePath>                  Alias for import",
			"  pool1-import-text <content>              Alias for import-text",
			"  pool1-watch <content>                    Alias for import-text with source=watch",
			"  pool1-list                               List L0 records",
			"  pool2-remember <content>                 Alias for remember",
			"  pool2-list                               List L1 records",
			"  graph-build                              Build an L2 graph from L1 atoms",
			"  graph-query <query>                      Search L2 graph",
			"  graph-status                             Show L2 record count",
			"  pool1-stats                              Show L0 record count",
			"  persona-get                              List L3 persona records",
			"  persona-set <content>                    Alias for user-fact",
			"  help                                     Show this message",
		].join("\n"),
	);
}

async function runCommand(command: string, args: string[]): Promise<void> {
	switch (command) {
		case "init":
			print({ ok: true, dataDir: config.dataDir, backend: config.backend });
			return;
		case "verify":
			print(await runtime.verify());
			return;
		case "search":
			print(await runtime.search({ query: requireArg(args, 0, "query"), scope: "all" }));
			return;
		case "remember":
		case "pool2-remember":
			print(await runtime.remember(requireArg(args, 0, "content"), [], "L1"));
			return;
		case "user-fact":
		case "persona-set":
			print(await runtime.remember(requireArg(args, 0, "content"), [], "L3"));
			return;
		case "skill-crystallize":
			print(
				await runtime.remember(
					`# ${requireArg(args, 0, "name")}\n\n${requireArg(args, 1, "content")}`,
					["skill"],
					"L2",
				),
			);
			return;
		case "import":
		case "pool1-import":
			print(await runtime.importFile(requireArg(args, 0, "filePath")));
			return;
		case "import-text":
		case "pool1-import-text":
		case "pool1-watch":
			print(await runtime.importText(requireArg(args, 0, "content"), { source: command }));
			return;
		case "recent":
			print((await runtime.list()).sort((a, b) => b.createdAt - a.createdAt).slice(0, readLimit(args, 0, 10)));
			return;
		case "list":
			print(await runtime.list(readLayer(args[0])));
			return;
		case "get":
		case "pool1-get":
		case "pool2-get":
			print((await runtime.get(requireArg(args, 0, "id"))) ?? { ok: false, error: "not_found" });
			return;
		case "rm":
		case "pool1-rm":
		case "pool2-rm":
			print({ removed: await runtime.remove(requireArg(args, 0, "id")) });
			return;
		case "pool1-list":
			print(await runtime.list("L0"));
			return;
		case "pool2-list":
			print(await runtime.list("L1"));
			return;
		case "persona-get":
			print(await runtime.list("L3"));
			return;
		case "graph-build": {
			const atoms = await runtime.list("L1");
			const content = atoms.map((record) => `- ${record.content}`).join("\n") || "No L1 atoms available.";
			print(await runtime.remember(content, ["graph"], "L2"));
			return;
		}
		case "graph-query":
			print(await runtime.search({ query: requireArg(args, 0, "query"), scope: "scenario" }));
			return;
		case "graph-status":
			print({ layer: "L2", records: (await runtime.list("L2")).length });
			return;
		case "pool1-stats":
			print({ layer: "L0", records: (await runtime.list("L0")).length });
			return;
		case "tdai-verify": {
			// TdaiCoreRuntime-backed health check. The v1 20-subcommand
			// surface above stays the source of truth; this is a smoke
			// test for the Phase 4 TdaiCore integration.
			const { TdaiCoreRuntime } = await import("../runtime/tdai-core-runtime.ts");
			const { PiHostAdapter } = await import("../pi/host-adapter.ts");
			const { FakeLLMRunnerFactory } = await import("../pi/fake-llm-runner.ts");
			const { toTdaiConfig } = await import("../config.ts");
			const llmFactory = new FakeLLMRunnerFactory();
			const adapter = new PiHostAdapter({
				dataDir: config.dataDir,
				llmFactory,
				logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
			});
			const tdaiRuntime = new TdaiCoreRuntime({
				context: {
					userId: config.userId,
					sessionId: "cli-tdai",
					sessionKey: "cli-tdai",
					workspaceDir: process.cwd(),
					dataDir: config.dataDir,
				},
				hostAdapter: adapter,
				llmFactory,
				config: toTdaiConfig(config),
			});
			await tdaiRuntime.initialize();
			try {
				const result = await tdaiRuntime.verify();
				print(result);
			} finally {
				await tdaiRuntime.destroy();
			}
			return;
		}
		default:
			console.error(`Unknown command: ${command}`);
			process.exitCode = 1;
	}
}

function print(value: unknown): void {
	console.log(JSON.stringify(value, null, 2));
}

function requireArg(args: string[], index: number, name: string): string {
	const value = args[index];
	if (!value) {
		throw new Error(`Missing ${name}`);
	}
	return value;
}

function readLimit(args: string[], index: number, fallback: number): number {
	const value = args[index];
	if (!value) {
		return fallback;
	}
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		return fallback;
	}
	return Math.min(parsed, 100);
}

function readLayer(value: string | undefined): MemoryLayer | undefined {
	return value === "L0" || value === "L1" || value === "L2" || value === "L3" ? value : undefined;
}
