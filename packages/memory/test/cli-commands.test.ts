import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockRuntime = {
	initialize: vi.fn().mockResolvedValue(undefined),
	destroy: vi.fn().mockResolvedValue(undefined),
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

import { handleCommand } from "../src/cli/commands.ts";

describe("CLI 17 subcommands (handleCommand)", () => {
	let dataDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "cli-"));
		Object.values(mockRuntime).forEach((m) => {
			(m as ReturnType<typeof vi.fn>).mockReset();
		});
		mockRuntime.initialize.mockResolvedValue(undefined);
		mockRuntime.destroy.mockResolvedValue(undefined);
	});

	afterEach(async () => {
		await rm(dataDir, { recursive: true, force: true });
	});

	it("init prints dataDir and backend", async () => {
		const out = (await handleCommand("init", [], mockRuntime as never)) as {
			ok: boolean;
			backend: string;
			dataDir: string;
		};
		expect(out).toMatchObject({ ok: true, backend: expect.any(String) });
		expect(out.dataDir).toBeDefined();
	});

	it("verify delegates to runtime.verify", async () => {
		mockRuntime.verify.mockResolvedValueOnce({ ok: true, backend: "tencent" });
		await handleCommand("verify", [], mockRuntime as never);
		expect(mockRuntime.verify).toHaveBeenCalled();
	});

	it("search <query> delegates to runtime.search", async () => {
		mockRuntime.search.mockResolvedValueOnce({ text: "r", total: 1, results: [], strategy: "local" });
		await handleCommand("search", ["typescript"], mockRuntime as never);
		expect(mockRuntime.search).toHaveBeenCalledWith(expect.objectContaining({ query: "typescript" }));
	});

	it("remember <content> delegates to runtime.remember", async () => {
		mockRuntime.remember.mockResolvedValueOnce({ id: "l1_x", layer: "L1" });
		await handleCommand("remember", ["hello world"], mockRuntime as never);
		expect(mockRuntime.remember).toHaveBeenCalledWith("hello world", undefined);
	});

	it("user-fact <content> delegates to runtime.userFact", async () => {
		mockRuntime.userFact.mockResolvedValueOnce({ id: "l3_x", layer: "L3" });
		await handleCommand("user-fact", ["user likes x"], mockRuntime as never);
		expect(mockRuntime.userFact).toHaveBeenCalledWith("user likes x", undefined);
	});

	it("skill-crystallize <name> <content> delegates to runtime.writeSkill", async () => {
		mockRuntime.writeSkill.mockResolvedValueOnce({ name: "sk", path: "/x/sk.md" });
		await handleCommand("skill-crystallize", ["sk", "content here"], mockRuntime as never);
		expect(mockRuntime.writeSkill).toHaveBeenCalledWith("sk", "content here");
	});

	it("import <filePath> delegates to runtime.importFile", async () => {
		mockRuntime.importFile.mockResolvedValueOnce({ id: "l0_x", layer: "L0" });
		await handleCommand("import", ["/x/file.txt"], mockRuntime as never);
		expect(mockRuntime.importFile).toHaveBeenCalledWith("/x/file.txt");
	});

	it("import-text <content> delegates to runtime.importText", async () => {
		mockRuntime.importText.mockResolvedValueOnce({ id: "l0_x", layer: "L0" });
		await handleCommand("import-text", ["raw text"], mockRuntime as never);
		expect(mockRuntime.importText).toHaveBeenCalledWith("raw text", undefined);
	});

	it("list [layer] delegates to runtime.list", async () => {
		mockRuntime.list.mockResolvedValueOnce([]);
		await handleCommand("list", ["L0"], mockRuntime as never);
		expect(mockRuntime.list).toHaveBeenCalledWith("L0", 100);
	});

	it("list with no layer delegates to runtime.list(undefined)", async () => {
		mockRuntime.list.mockResolvedValueOnce([]);
		await handleCommand("list", [], mockRuntime as never);
		expect(mockRuntime.list).toHaveBeenCalledWith(undefined, 100);
	});

	it("get <id> delegates to runtime.get", async () => {
		mockRuntime.get.mockResolvedValueOnce({ id: "l0_a" });
		await handleCommand("get", ["l0_a"], mockRuntime as never);
		expect(mockRuntime.get).toHaveBeenCalledWith("l0_a");
	});

	it("rm <id> delegates to runtime.remove", async () => {
		mockRuntime.remove.mockResolvedValueOnce(true);
		await handleCommand("rm", ["l0_a"], mockRuntime as never);
		expect(mockRuntime.remove).toHaveBeenCalledWith("l0_a");
	});

	it("build-l2 delegates to runtime.buildL2", async () => {
		mockRuntime.buildL2.mockResolvedValueOnce({ status: "ok" });
		await handleCommand("build-l2", [], mockRuntime as never);
		expect(mockRuntime.buildL2).toHaveBeenCalled();
	});

	it("search-l2 <query> delegates to runtime.searchL2", async () => {
		mockRuntime.searchL2.mockResolvedValueOnce({ text: "r", total: 1, results: [], strategy: "local" });
		await handleCommand("search-l2", ["scene"], mockRuntime as never);
		expect(mockRuntime.searchL2).toHaveBeenCalledWith(expect.objectContaining({ query: "scene" }));
	});

	it("status-l2 delegates to runtime.statusL2", async () => {
		mockRuntime.statusL2.mockResolvedValueOnce({ count: 0 });
		await handleCommand("status-l2", [], mockRuntime as never);
		expect(mockRuntime.statusL2).toHaveBeenCalled();
	});

	it("stats delegates to runtime.stats", async () => {
		mockRuntime.stats.mockResolvedValueOnce({ L0: 0, L1: 0, L2: 0, L3: 0 });
		await handleCommand("stats", [], mockRuntime as never);
		expect(mockRuntime.stats).toHaveBeenCalled();
	});

	it("persona-get delegates to runtime.getPersona", async () => {
		mockRuntime.getPersona.mockResolvedValueOnce([]);
		await handleCommand("persona-get", [], mockRuntime as never);
		expect(mockRuntime.getPersona).toHaveBeenCalled();
	});

	it("recent [limit] delegates to runtime.listRecent", async () => {
		mockRuntime.listRecent.mockResolvedValueOnce([]);
		await handleCommand("recent", ["5"], mockRuntime as never);
		expect(mockRuntime.listRecent).toHaveBeenCalledWith(5);
	});

	it("unknown command throws an error with the command name", async () => {
		await expect(handleCommand("nonsense", [], mockRuntime as never)).rejects.toThrow(/nonsense/);
	});
});
