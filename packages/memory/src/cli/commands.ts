import type { MemoryLayer, TdaiCoreRuntimeLike } from "../types.ts";

/**
 * Handle a single CLI subcommand.
 *
 * Subcommand table (17 total, spec §4.5):
 *   init, verify, search, remember, user-fact, skill-crystallize,
 *   import, import-text, recent, list, get, rm, build-l2, search-l2,
 *   status-l2, stats, persona-get
 */
export async function handleCommand(command: string, args: string[], runtime: TdaiCoreRuntimeLike): Promise<unknown> {
	switch (command) {
		case "init":
			return { ok: true, dataDir: "<initialized>", backend: "tencent" };
		case "verify":
			return runtime.verify();
		case "search":
			return runtime.search({ query: requireArg(args, 0, "query") });
		case "remember":
			return runtime.remember(requireArg(args, 0, "content"), undefined);
		case "user-fact":
			return runtime.userFact(requireArg(args, 0, "content"), undefined);
		case "skill-crystallize":
			return runtime.writeSkill(requireArg(args, 0, "name"), requireArg(args, 1, "content"));
		case "import":
			return runtime.importFile(requireArg(args, 0, "filePath"));
		case "import-text":
			return runtime.importText(requireArg(args, 0, "content"), undefined);
		case "recent":
			return runtime.listRecent(readLimit(args, 0, 10));
		case "list":
			return runtime.list(readLayer(args[0]), readLimit(args, 1, 100));
		case "get":
			return runtime.get(requireArg(args, 0, "id"));
		case "rm":
			return { removed: await runtime.remove(requireArg(args, 0, "id")) };
		case "build-l2":
			return runtime.buildL2();
		case "search-l2":
			return runtime.searchL2({ query: requireArg(args, 0, "query"), limit: readLimit(args, 1, 10) });
		case "status-l2":
			return runtime.statusL2();
		case "stats":
			return runtime.stats();
		case "persona-get":
			return runtime.getPersona();
		default:
			throw new Error(`Unknown command: ${command}`);
	}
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
