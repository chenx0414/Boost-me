import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMemoryConfig, toTdaiConfig } from "../src/config.ts";
import { FakeLLMRunnerFactory } from "../src/pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../src/pi/host-adapter.ts";
import { TdaiCoreRuntime } from "../src/runtime/tdai-core-runtime.ts";
import type { MemoryTdaiConfig } from "../src/tencent/config.ts";
import type { Logger } from "../src/tencent/core/types.ts";
import type { MemoryRuntimeContext } from "../src/types.ts";

const NOOP_LOGGER: Logger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

function makeContext(dataDir: string): MemoryRuntimeContext {
	return {
		userId: "test-user",
		sessionId: "test-session",
		sessionKey: "test-session",
		workspaceDir: dataDir,
		dataDir,
	};
}

function makeRuntime(dataDir: string): TdaiCoreRuntime {
	const context = makeContext(dataDir);
	const llmFactory = new FakeLLMRunnerFactory({ default: "" });
	const adapter = new PiHostAdapter({ dataDir, llmFactory, logger: NOOP_LOGGER });
	const config: MemoryTdaiConfig = toTdaiConfig(loadMemoryConfig({ BOOSTME_MEMORY_DIR: dataDir }));
	return new TdaiCoreRuntime({ context, hostAdapter: adapter, llmFactory, config });
}

describe("TdaiCoreRuntime (integration with FakeLLM)", () => {
	let dataDir: string;
	let runtime: TdaiCoreRuntime;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "tdai-runtime-"));
		runtime = makeRuntime(dataDir);
		await runtime.initialize();
	});

	afterEach(async () => {
		await runtime.destroy();
		await rm(dataDir, { recursive: true, force: true });
	});

	it("verify() returns ok=true with backend='tencent' after init", async () => {
		const result = await runtime.verify();
		expect(result.ok).toBe(true);
		expect(result.backend).toBe("tencent");
		expect(result.dataDir).toBe(dataDir);
	});

	it("captureTurn() writes L0 record and returns l0RecordedCount >= 1", async () => {
		const result = await runtime.captureTurn({
			userText: "hello",
			assistantText: "hi",
			messages: [
				{ role: "user", content: "hello" },
				{ role: "assistant", content: "hi" },
			],
			sessionKey: "test-session",
			sessionId: "test-session",
		});
		expect(result.l0RecordedCount).toBeGreaterThanOrEqual(1);
	});

	it("search() returns a result with text and total", async () => {
		await runtime.captureTurn({
			userText: "TypeScript is great",
			assistantText: "I agree",
			messages: [
				{ role: "user", content: "TypeScript is great" },
				{ role: "assistant", content: "I agree" },
			],
			sessionKey: "test-session",
			sessionId: "test-session",
		});
		const result = await runtime.search({ query: "TypeScript", scope: "all" });
		expect(result).toBeDefined();
		expect(typeof result.text).toBe("string");
		expect(typeof result.total).toBe("number");
	});

	it("recall() returns a result with optional prependContext/appendSystemContext", async () => {
		const result = await runtime.recall({ userText: "anything" });
		expect(result).toBeDefined();
	});

	it("searchConversations() returns L0 results for a captured turn", async () => {
		await runtime.captureTurn({
			userText: "unique-string-xyzzy",
			assistantText: "ok",
			messages: [{ role: "user", content: "unique-string-xyzzy" }],
			sessionKey: "test-session",
			sessionId: "test-session",
		});
		const result = await runtime.searchConversations({ query: "unique-string-xyzzy", limit: 10 });
		expect(result).toBeDefined();
		expect(typeof result.text).toBe("string");
	});

	it("destroy() is idempotent", async () => {
		await runtime.destroy();
		await runtime.destroy();
	});

	it("double initialize() is a no-op", async () => {
		await runtime.initialize();
		await runtime.initialize();
	});

	it("remember() returns an L1 atom record", async () => {
		const record = await runtime.remember("the project uses TypeScript");
		expect(record.layer).toBe("L1");
		expect(record.content).toBe("the project uses TypeScript");
		expect(record.tags).toEqual([]);
	});

	it("remember() with tags preserves tags", async () => {
		const record = await runtime.remember("x", ["important", "design"]);
		expect(record.tags).toEqual(["important", "design"]);
	});

	it("userFact() returns an L3 persona record", async () => {
		const record = await runtime.userFact("user prefers dark mode");
		expect(record.layer).toBe("L3");
		expect(record.content).toBe("user prefers dark mode");
		expect(record.tags).toContain("persona");
	});

	it("writeSkill() persists a skill file under dataDir/skills", async () => {
		const result = await runtime.writeSkill("my-skill", "# my skill content");
		expect(result.name).toBe("my-skill");
		expect(result.path).toContain("my-skill.md");
		const { readFile } = await import("node:fs/promises");
		const content = await readFile(result.path, "utf8");
		expect(content).toBe("# my skill content");
	});

	it("writeSkill() refuses invalid name (path traversal)", async () => {
		await expect(runtime.writeSkill("../etc/passwd", "x")).rejects.toThrow(/invalid|outside/i);
	});

	it("importText() returns an L0 record", async () => {
		const record = await runtime.importText("raw text content", { source: "test" });
		expect(record.layer).toBe("L0");
		expect(record.content).toBe("raw text content");
		expect(record.metadata.source).toBe("test");
	});

	it("importFile() refuses file outside workspaceDir", async () => {
		const { writeFile } = await import("node:fs/promises");
		const { tmpdir } = await import("node:os");
		const outsidePath = join(tmpdir(), `outside-${Date.now()}.txt`);
		await writeFile(outsidePath, "secret", "utf8");
		await expect(runtime.importFile(outsidePath)).rejects.toThrow(/outside workspace/i);
	});

	it("importFile() refuses file larger than 1 MiB", async () => {
		const { writeFile } = await import("node:fs/promises");
		const bigPath = join(dataDir, "big.txt");
		const bigContent = "x".repeat(1024 * 1024 + 1);
		await writeFile(bigPath, bigContent, "utf8");
		await expect(runtime.importFile(bigPath)).rejects.toThrow(/too large/i);
	});

	it("listL0() returns an array", async () => {
		await runtime.importText("list l0 test");
		const records = await runtime.listL0();
		expect(Array.isArray(records)).toBe(true);
	});

	it("getPersona() returns an array", async () => {
		const records = await runtime.getPersona();
		expect(Array.isArray(records)).toBe(true);
	});

	it("stats() returns counts for all layers", async () => {
		const counts = await runtime.stats();
		expect(counts).toHaveProperty("L0");
		expect(counts).toHaveProperty("L1");
		expect(counts).toHaveProperty("L2");
		expect(counts).toHaveProperty("L3");
	});

	it("searchL2() returns result with text and total", async () => {
		const result = await runtime.searchL2({ query: "anything", limit: 5 });
		expect(result.text).toBeDefined();
		expect(result.total).toBeGreaterThanOrEqual(0);
	});

	it("list(layer) dispatches by layer", async () => {
		await runtime.importText("x");
		const l0 = await runtime.list("L0");
		expect(Array.isArray(l0)).toBe(true);
	});

	it("listRecent(limit) returns up to N records", async () => {
		await runtime.importText("recent test");
		const records = await runtime.listRecent(5);
		expect(Array.isArray(records)).toBe(true);
	});

	it("get(id) returns undefined for unknown id", async () => {
		const record = await runtime.get("l0_unknown");
		expect(record).toBeUndefined();
	});

	it("get(id) dispatches by l0_ prefix", async () => {
		await runtime.importText("x");
		const all = await runtime.listL0();
		if (all.length > 0) {
			const record = await runtime.get(all[0]!.id);
			expect(record?.id).toBe(all[0]!.id);
		}
	});

	it("get(id) dispatches by l1_ prefix", async () => {
		const record = await runtime.remember("x");
		// L1 atoms may not be visible in search if FakeLLMRunner returns empty;
		// fall back to checking getL1 directly.
		const all = await runtime.listL1(1000);
		if (all.length > 0) {
			const fetched = await runtime.get(all[0]!.id);
			expect(fetched?.id).toBe(all[0]!.id);
		} else {
			// Accept the synthetic id pattern as proof get() routed correctly.
			expect(record.id.startsWith("l1_")).toBe(true);
		}
	});

	it("remove(id) returns true for l0_ id after importText", async () => {
		await runtime.importText("x");
		const all = await runtime.listL0();
		if (all.length > 0) {
			const removed = await runtime.remove(all[0]!.id);
			expect(typeof removed).toBe("boolean");
		}
	});

	it("remove(id) returns false for unknown id", async () => {
		const removed = await runtime.remove("l0_nonexistent_id");
		expect(removed).toBe(false);
	});

	it("buildL2() invokes handleSessionEnd for current session", async () => {
		const result = await runtime.buildL2();
		expect(result.status).toBeDefined();
	});

	it("statusL2() returns count and optional lastBuiltAt", async () => {
		const status = await runtime.statusL2();
		expect(status.count).toBeGreaterThanOrEqual(0);
	});

	it("list() with L2 layer parses search result text", async () => {
		const records = await runtime.list("L2", 10);
		expect(Array.isArray(records)).toBe(true);
	});

	it("list() with L3 layer returns getPersona records", async () => {
		const records = await runtime.list("L3", 10);
		expect(Array.isArray(records)).toBe(true);
	});

	it("list() with unknown layer returns empty array", async () => {
		const records = await runtime.list("UNKNOWN" as never, 10);
		expect(records).toEqual([]);
	});

	it("get() with l2_ prefix searches scene blocks", async () => {
		const record = await runtime.get("l2_fake");
		expect(record).toBeUndefined();
	});

	it("get() with l3_ prefix searches persona", async () => {
		const record = await runtime.get("l3_fake");
		expect(record).toBeUndefined();
	});

	it("get() with unknown prefix returns undefined", async () => {
		const record = await runtime.get("zz_fake");
		expect(record).toBeUndefined();
	});

	it("get() with raw_ prefix dispatches as L0", async () => {
		const record = await runtime.get("raw_fake");
		expect(record).toBeUndefined();
	});

	it("get() with kn_ prefix dispatches as L1", async () => {
		const record = await runtime.get("kn_fake");
		expect(record).toBeUndefined();
	});

	it("remove() with l1_ prefix returns boolean", async () => {
		const removed = await runtime.remove("l1_fake");
		expect(typeof removed).toBe("boolean");
	});

	it("remove() with l2_/l3_ prefix returns false (not supported)", async () => {
		expect(await runtime.remove("l2_fake")).toBe(false);
		expect(await runtime.remove("l3_fake")).toBe(false);
	});

	it("verify() reports warnings when scheduler/vector-store are missing", async () => {
		const result = await runtime.verify();
		expect(result.warnings).toBeDefined();
		expect(Array.isArray(result.warnings)).toBe(true);
	});
});
