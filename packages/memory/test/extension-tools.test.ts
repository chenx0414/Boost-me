import { describe, expect, it } from "vitest";
import { createMemoryTools } from "../src/tools/definitions.ts";
import type { MemoryRuntime } from "../src/types.ts";

function createFakeRuntime(): MemoryRuntime {
	const records = [
		{
			id: "l1_test",
			layer: "L1" as const,
			content: "Use TencentDB memory semantics.",
			tags: ["architecture"],
			sessionKey: "session",
			createdAt: 1,
			metadata: {},
		},
	];

	return {
		initialize: async () => {},
		destroy: async () => {},
		recallForPrompt: async () => ({}),
		captureTurn: async () => ({ l0RecordedCount: 1, schedulerNotified: false, l0VectorsWritten: 0 }),
		search: async () => ({ text: "Use TencentDB memory semantics.", total: 1, results: records, strategy: "local" }),
		remember: async (content) => ({ ...records[0], id: "l1_new", content }),
		importText: async (content) => ({ ...records[0], id: "l0_text", layer: "L0", content }),
		importFile: async () => ({ ...records[0], id: "l0_file", layer: "L0" }),
		list: async (layer) => records.filter((record) => !layer || record.layer === layer),
		get: async (id) => records.find((record) => record.id === id),
		remove: async (id) => id === "l1_test",
		verify: async () => ({
			ok: true,
			backend: "local",
			dataDir: "/tmp",
			layers: { L0: 0, L1: 1, L2: 0, L3: 0 },
			warnings: [],
		}),
	};
}

describe("memory tool definitions", () => {
	it("registers core Boost-me memory tools", () => {
		const tools = createMemoryTools(async () => createFakeRuntime());
		const names = tools.map((tool) => tool.name);

		expect(names).toHaveLength(22);
		expect(names).toContain("memory_search");
		expect(names).toContain("memory_remember");
		expect(names).toContain("memory_user_fact");
		expect(names).toContain("memory_skill_crystallize");
		expect(names).toContain("memory_pool1_import");
		expect(names).toContain("memory_pool2_graph_build");
		expect(names).toContain("memory_pool2_graph_query");
		expect(names).toContain("memory_pool2_graph_status");
	});

	it("executes memory_search through the runtime provider", async () => {
		const tool = createMemoryTools(async () => createFakeRuntime()).find(
			(candidate) => candidate.name === "memory_search",
		);

		const result = await tool?.execute(
			"tool-call",
			{ query: "TencentDB" },
			new AbortController().signal,
			undefined,
			undefined,
		);

		expect(result?.content[0]).toMatchObject({ type: "text", text: "Use TencentDB memory semantics." });
		expect(result).not.toMatchObject({ isError: true });
	});

	it("executes write, read, list, remove, and graph status wrappers", async () => {
		const tools = new Map(createMemoryTools(async () => createFakeRuntime()).map((tool) => [tool.name, tool]));
		const signal = new AbortController().signal;

		await expect(
			tools.get("memory_remember")?.execute("call", { content: "new memory" }, signal, undefined, undefined),
		).resolves.toMatchObject({
			content: [{ text: "Remembered l1_new" }],
		});
		await expect(
			tools
				.get("memory_pool1_import_text")
				?.execute("call", { content: "raw text", source: "test" }, signal, undefined, undefined),
		).resolves.toMatchObject({ content: [{ text: "Imported l0_text" }] });
		await expect(
			tools.get("memory_recent")?.execute("call", { limit: 1 }, signal, undefined, undefined),
		).resolves.toMatchObject({
			content: [{ text: "[L1] l1_test: Use TencentDB memory semantics." }],
		});
		await expect(
			tools.get("memory_pool1_list")?.execute("call", {}, signal, undefined, undefined),
		).resolves.toMatchObject({
			content: [{ text: "No memory found." }],
		});
		await expect(
			tools.get("memory_pool1_get")?.execute("call", { id: "l1_test" }, signal, undefined, undefined),
		).resolves.toMatchObject({
			content: [{ text: "Use TencentDB memory semantics." }],
		});
		await expect(
			tools.get("memory_pool1_get")?.execute("call", { id: "missing" }, signal, undefined, undefined),
		).resolves.toMatchObject({
			isError: true,
		});
		await expect(
			tools.get("memory_pool1_rm")?.execute("call", { id: "l1_test" }, signal, undefined, undefined),
		).resolves.toMatchObject({
			content: [{ text: "Removed l1_test" }],
		});
		await expect(
			tools.get("memory_pool2_rm")?.execute("call", { id: "missing" }, signal, undefined, undefined),
		).resolves.toMatchObject({
			isError: true,
		});
		await expect(
			tools.get("memory_pool2_graph_status")?.execute("call", {}, signal, undefined, undefined),
		).resolves.toMatchObject({
			content: [{ text: "L2 records: 0" }],
		});
	});

	it("rejects memory_search calls missing the required query field", async () => {
		const tool = createMemoryTools(async () => createFakeRuntime()).find(
			(candidate) => candidate.name === "memory_search",
		);

		const result = await tool?.execute("call", {}, new AbortController().signal, undefined, undefined);

		expect(result?.isError).toBe(true);
		expect(result?.content[0]?.text).toMatch(/invalid parameters/i);
	});

	it("accepts L1 and L2 literal scopes in memory_search", async () => {
		const tool = createMemoryTools(async () => createFakeRuntime()).find(
			(candidate) => candidate.name === "memory_search",
		);

		const result = await tool?.execute(
			"call",
			{ query: "TencentDB", scope: "L1", limit: 1 },
			new AbortController().signal,
			undefined,
			undefined,
		);

		expect(result).not.toMatchObject({ isError: true });
		expect(result?.content[0]?.text).toContain("TencentDB");
	});

	it("rejects memory_pool1_import calls missing filePath", async () => {
		const tool = createMemoryTools(async () => createFakeRuntime()).find(
			(candidate) => candidate.name === "memory_pool1_import",
		);

		const result = await tool?.execute("call", {}, new AbortController().signal, undefined, undefined);

		expect(result?.isError).toBe(true);
	});
});
