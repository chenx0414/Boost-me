#!/usr/bin/env node
import { loadMemoryConfig } from "../config.ts";
import { LocalMemoryRuntime } from "../core/local-runtime.ts";
import type { MemoryLayer } from "../types.ts";

const config = loadMemoryConfig();
const runtime = new LocalMemoryRuntime(
	{
		userId: config.userId,
		sessionId: "cli",
		sessionKey: "cli",
		workspaceDir: process.cwd(),
		dataDir: config.dataDir,
	},
	config,
);

const [command = "verify", ...args] = process.argv.slice(2);

await runtime.initialize();
try {
	await runCommand(command, args);
} finally {
	await runtime.destroy();
}

async function runCommand(command: string, args: string[]): Promise<void> {
	switch (command) {
		case "init":
			print({ ok: true, dataDir: config.dataDir });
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
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readLayer(value: string | undefined): MemoryLayer | undefined {
	return value === "L0" || value === "L1" || value === "L2" || value === "L3" ? value : undefined;
}
