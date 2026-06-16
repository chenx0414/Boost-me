import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMemoryConfig } from "../src/config.ts";
import { LocalMemoryRuntime } from "../src/core/local-runtime.ts";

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
});
