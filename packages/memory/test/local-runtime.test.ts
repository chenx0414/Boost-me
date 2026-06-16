import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMemoryConfig } from "../src/config.ts";
import { LocalMemoryRuntime } from "../src/core/local-runtime.ts";
import { DefaultMemoryRuntimeFactory } from "../src/core/runtime-factory.ts";

let dataDir = "";

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "pi-memory-"));
});

afterEach(async () => {
	await rm(dataDir, { recursive: true, force: true });
});

function createRuntime() {
	const config = loadMemoryConfig({ BOOSTME_MEMORY_DIR: dataDir });
	return new LocalMemoryRuntime(
		{
			userId: "test",
			sessionId: "session",
			sessionKey: "session-key",
			workspaceDir: dataDir,
			dataDir,
		},
		config,
	);
}

describe("LocalMemoryRuntime", () => {
	it("stores and searches durable L1 memories", async () => {
		const runtime = createRuntime();
		await runtime.initialize();

		const record = await runtime.remember("User prefers concise technical prose.", ["preference"]);
		const result = await runtime.search({ query: "concise prose", scope: "knowledge" });

		expect(record.id).toMatch(/^l1_/);
		expect(result.total).toBe(1);
		expect(result.text).toContain("concise technical prose");
		expect(result.results[0]?.tags).toEqual(["preference"]);
	});

	it("captures Pi turns as L0 records and recalls matching context", async () => {
		const runtime = createRuntime();
		await runtime.initialize();

		await runtime.captureTurn({
			userText: "Remember project codename amber.",
			assistantText: "Noted.",
			messages: [],
			sessionKey: "session-key",
			sessionId: "session",
		});
		const records = await runtime.list("L0");
		const recall = await runtime.recallForPrompt("What was amber?");

		expect(records).toHaveLength(1);
		expect(records[0]?.content).toContain("codename amber");
		expect(recall.prependContext).toContain("codename amber");
	});

	it("imports files and removes records by id", async () => {
		const runtime = createRuntime();
		await runtime.initialize();
		const filePath = join(dataDir, "note.txt");
		await writeFile(filePath, "deployment note", "utf8");

		const record = await runtime.importFile(filePath);
		expect(await runtime.get(record.id)).toMatchObject({ content: "deployment note" });
		expect(await runtime.remove(record.id)).toBe(true);
		expect(await runtime.get(record.id)).toBeUndefined();
	});

	it("verifies layer counts and backend metadata", async () => {
		const runtime = createRuntime();
		await runtime.initialize();
		await runtime.importText("raw session");
		await runtime.remember("atom");

		const result = await runtime.verify();

		expect(result.ok).toBe(true);
		expect(result.backend).toBe("local");
		expect(result.layers.L0).toBe(1);
		expect(result.layers.L1).toBe(1);
	});

	it("imports a file inside the workspace", async () => {
		const runtime = createRuntime();
		await runtime.initialize();
		const filePath = join(dataDir, "note.txt");
		await writeFile(filePath, "deployment note", "utf8");

		const record = await runtime.importFile(filePath);
		expect(record.content).toBe("deployment note");
	});

	it("refuses to import files outside the workspace", async () => {
		const runtime = createRuntime();
		await runtime.initialize();
		const outside = join(dataDir, "..", "outside.txt");
		await writeFile(outside, "secret", "utf8");
		try {
			await expect(runtime.importFile(outside)).rejects.toThrow(/outside workspace/i);
		} finally {
			await rm(outside, { force: true });
		}
	});

	it("refuses to import files larger than 1 MiB", async () => {
		const runtime = createRuntime();
		await runtime.initialize();
		const filePath = join(dataDir, "big.txt");
		const big = "x".repeat(1024 * 1024 + 16);
		await writeFile(filePath, big, "utf8");

		await expect(runtime.importFile(filePath)).rejects.toThrow(/too large/i);
	});

	it("captureTurn serializes full messages into the L0 transcript", async () => {
		const runtime = createRuntime();
		await runtime.initialize();

		await runtime.captureTurn({
			userText: "hi",
			assistantText: "hello",
			messages: [
				{ role: "user", content: "hi" },
				{ role: "assistant", content: "hello" },
			],
			sessionKey: "session-key",
			sessionId: "session",
		});

		const records = await runtime.list("L0");
		expect(records).toHaveLength(1);
		expect(records[0]?.content).toContain("User: hi");
		expect(records[0]?.content).toContain("Assistant: hello");
		expect(records[0]?.content).toContain("<transcript>");
		expect(records[0]?.content).toContain("[0] user: hi");
		expect(records[0]?.content).toContain("[1] assistant: hello");
	});

	it("recallForPrompt tags the prepend block with the caller session key", async () => {
		const runtime = createRuntime();
		await runtime.initialize();
		await runtime.remember("amber is the project codename");

		const recall = await runtime.recallForPrompt("amber", {
			userId: "test",
			sessionId: "session-2",
			sessionKey: "session-key-2",
			workspaceDir: dataDir,
			dataDir,
		});

		expect(recall.prependContext).toContain("session=session-key-2");
		expect(recall.prependContext).toContain("amber is the project codename");
	});

	it("backend=tencent no longer wraps the runtime (spec A5: shim removed)", async () => {
		const config = loadMemoryConfig({
			BOOSTME_MEMORY_BACKEND: "tencent",
			BOOSTME_MEMORY_DIR: dataDir,
		});
		const runtime = new DefaultMemoryRuntimeFactory(config).create({
			userId: "test",
			sessionId: "session",
			sessionKey: "session-key",
			workspaceDir: dataDir,
			dataDir,
		});
		await runtime.initialize();
		await runtime.remember("any atom");

		const verify = await runtime.verify();
		// The shim's 'tencent' backend string is gone; both backends now
		// report 'local' from the LocalMemoryRuntime. TdaiCoreRuntime (added
		// in Phase 4) is the only path that surfaces backend='tencent'.
		expect(verify.backend).toBe("local");

		const result = await runtime.search({ query: "atom" });
		expect(result.strategy).toBe("local");
	});
});
