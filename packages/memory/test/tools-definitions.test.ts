import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock TdaiCoreRuntime to avoid needing the full vendored pipeline
const mockRuntime = {
	search: vi.fn(),
	searchConversations: vi.fn(),
	remember: vi.fn(),
	userFact: vi.fn(),
	writeSkill: vi.fn(),
	importText: vi.fn(),
	importFile: vi.fn(),
	listL0: vi.fn(),
	getL0: vi.fn(),
	removeL0: vi.fn(),
	listL1: vi.fn(),
	getL1: vi.fn(),
	removeL1: vi.fn(),
	buildL2: vi.fn(),
	searchL2: vi.fn(),
	statusL2: vi.fn(),
	listRecent: vi.fn(),
	list: vi.fn(),
	get: vi.fn(),
	remove: vi.fn(),
	stats: vi.fn(),
	getPersona: vi.fn(),
	verify: vi.fn(),
};

vi.mock("../src/runtime/tdai-core-runtime.ts", () => ({
	TdaiCoreRuntime: vi.fn().mockImplementation(() => mockRuntime),
}));

import { createMemoryTools, type PiToolDefinition } from "../src/tools/definitions.ts";

describe("17-tool surface (createMemoryTools)", () => {
	let dataDir: string;
	let tools: PiToolDefinition[];

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "tools-17-"));
		tools = createMemoryTools(async () => mockRuntime as never);
		Object.values(mockRuntime).forEach((m) => {
			(m as ReturnType<typeof vi.fn>).mockReset();
		});
	});

	afterEach(async () => {
		await rm(dataDir, { recursive: true, force: true });
	});

	it("exposes exactly 23 tool names (17 independent + 5 dynamic + memory_verify)", () => {
		expect(tools.length).toBe(23);
	});

	it("includes all 23 expected tool names", () => {
		const expected = [
			"memory_search",
			"memory_search_conversations",
			"memory_remember",
			"memory_user_fact",
			"memory_skill_crystallize",
			"memory_import_file",
			"memory_import_text",
			"memory_list_l0",
			"memory_get_l0",
			"memory_remove_l0",
			"memory_list_l1",
			"memory_get_l1",
			"memory_remove_l1",
			"memory_build_l2",
			"memory_search_l2",
			"memory_status_l2",
			"memory_list_recent",
			"memory_list",
			"memory_get",
			"memory_remove",
			"memory_stats",
			"memory_get_persona",
			"memory_verify",
		];
		const names = tools.map((t) => t.name);
		for (const expectedName of expected) {
			expect(names).toContain(expectedName);
		}
	});

	it("memory_search delegates to runtime.search", async () => {
		mockRuntime.search.mockResolvedValueOnce({ text: "result", total: 1, results: [], strategy: "local" });
		const tool = tools.find((t) => t.name === "memory_search")!;
		await tool.execute("c1", { query: "typescript" }, new AbortController().signal, null, {});
		expect(mockRuntime.search).toHaveBeenCalledWith(expect.objectContaining({ query: "typescript" }));
	});

	it("memory_remember delegates to runtime.remember", async () => {
		mockRuntime.remember.mockResolvedValueOnce({ id: "l1_x", layer: "L1", content: "x" });
		const tool = tools.find((t) => t.name === "memory_remember")!;
		await tool.execute("c1", { content: "hello" }, new AbortController().signal, null, {});
		expect(mockRuntime.remember).toHaveBeenCalledWith("hello", undefined);
	});

	it("memory_user_fact delegates to runtime.userFact", async () => {
		mockRuntime.userFact.mockResolvedValueOnce({ id: "l3_x", layer: "L3", content: "fact" });
		const tool = tools.find((t) => t.name === "memory_user_fact")!;
		await tool.execute("c1", { content: "user prefers dark mode" }, new AbortController().signal, null, {});
		expect(mockRuntime.userFact).toHaveBeenCalledWith("user prefers dark mode", undefined);
	});

	it("memory_import_file returns isError: true when runtime throws", async () => {
		mockRuntime.importFile.mockImplementationOnce(() => {
			throw new Error("Refusing to import file outside workspace: /etc/passwd");
		});
		const tool = tools.find((t) => t.name === "memory_import_file")!;
		const result = (await tool.execute(
			"c1",
			{ filePath: "/etc/passwd" },
			new AbortController().signal,
			null,
			{},
		)) as {
			isError?: boolean;
		};
		expect(result.isError).toBe(true);
	});

	it("memory_list dispatches by layer param", async () => {
		mockRuntime.list.mockResolvedValueOnce([{ id: "l0_a", layer: "L0" }]);
		const tool = tools.find((t) => t.name === "memory_list")!;
		await tool.execute("c1", { layer: "L0" }, new AbortController().signal, null, {});
		expect(mockRuntime.list).toHaveBeenCalledWith("L0", undefined);
	});

	it("memory_get dispatches by id prefix", async () => {
		mockRuntime.get.mockResolvedValueOnce({ id: "l1_x", layer: "L1" });
		const tool = tools.find((t) => t.name === "memory_get")!;
		await tool.execute("c1", { id: "l1_abc" }, new AbortController().signal, null, {});
		expect(mockRuntime.get).toHaveBeenCalledWith("l1_abc");
	});

	it("memory_remove dispatches by id prefix", async () => {
		mockRuntime.remove.mockResolvedValueOnce(true);
		const tool = tools.find((t) => t.name === "memory_remove")!;
		await tool.execute("c1", { id: "l0_abc" }, new AbortController().signal, null, {});
		expect(mockRuntime.remove).toHaveBeenCalledWith("l0_abc");
	});

	it("memory_verify returns runtime.verify result", async () => {
		mockRuntime.verify.mockResolvedValueOnce({ ok: true, backend: "tencent", dataDir: "/x" });
		const tool = tools.find((t) => t.name === "memory_verify")!;
		await tool.execute("c1", {}, new AbortController().signal, null, {});
		expect(mockRuntime.verify).toHaveBeenCalledTimes(1);
	});

	it("invalid params return isError: true (typebox validation)", async () => {
		const tool = tools.find((t) => t.name === "memory_search")!;
		const result = (await tool.execute("c1", { query: "" }, new AbortController().signal, null, {})) as {
			isError?: boolean;
		};
		expect(result.isError).toBe(true);
	});
});
