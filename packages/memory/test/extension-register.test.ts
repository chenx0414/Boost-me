import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockRuntime = {
	initialize: vi.fn().mockResolvedValue(undefined),
	destroy: vi.fn().mockResolvedValue(undefined),
	recall: vi.fn().mockResolvedValue({ prependContext: "ctx", appendSystemContext: undefined }),
	captureTurn: vi.fn().mockResolvedValue({ l0RecordedCount: 1, schedulerNotified: true, l0VectorsWritten: 0 }),
	verify: vi.fn().mockResolvedValue({
		ok: true,
		backend: "tencent",
		dataDir: "/x",
		layers: { L0: 0, L1: 0, L2: 0, L3: 0 },
		warnings: [],
	}),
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
};

vi.mock("../src/runtime/tdai-core-runtime.ts", () => ({
	TdaiCoreRuntime: vi.fn().mockImplementation(() => mockRuntime),
}));

import registerBoostMemory from "../src/extension/register.ts";

describe("registerBoostMemory (single TdaiCore runtime)", () => {
	let dataDir: string;
	let handlers: Record<string, ((e: unknown, ctx: unknown) => Promise<unknown>) | undefined>;
	let tools: Array<{ name: string }>;
	let memoryCommand: ((args: string, ctx: unknown) => Promise<void>) | undefined;
	const ctxBase = () => ({
		cwd: dataDir,
		sessionManager: {
			getSessionFile: () => join(dataDir, "session.jsonl"),
			getSessionId: () => "test-session",
		},
		ui: { notify: vi.fn() },
	});

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "register-"));
		handlers = {};
		tools = [];
		memoryCommand = undefined;
		Object.values(mockRuntime).forEach((m) => {
			(m as ReturnType<typeof vi.fn>).mockReset();
		});
		mockRuntime.initialize.mockResolvedValue(undefined);
		mockRuntime.destroy.mockResolvedValue(undefined);
		mockRuntime.recall.mockResolvedValue({ prependContext: "ctx", appendSystemContext: "system ctx" });
		mockRuntime.captureTurn.mockResolvedValue({
			l0RecordedCount: 1,
			schedulerNotified: true,
			l0VectorsWritten: 0,
		});
		mockRuntime.verify.mockResolvedValue({
			ok: true,
			backend: "tencent",
			dataDir: "/x",
			layers: { L0: 0, L1: 0, L2: 0, L3: 0 },
			warnings: [],
		});

		const pi = {
			registerTool: (t: { name: string }) => tools.push(t),
			registerCommand: (_name: string, opts: { handler: typeof memoryCommand }) => {
				memoryCommand = opts.handler;
			},
			on: (event: string, handler: (e: unknown, ctx: unknown) => Promise<unknown>) => {
				handlers[event] = handler;
			},
		};

		registerBoostMemory(pi as never);
	});

	afterEach(async () => {
		await rm(dataDir, { recursive: true, force: true });
	});

	it("registers 23 memory_* tools", () => {
		expect(tools.length).toBe(23);
	});

	it("registers a `memory` command", () => {
		expect(memoryCommand).toBeDefined();
	});

	it("before_agent_start returns systemPrompt from TdaiCore recall", async () => {
		const result = await handlers.before_agent_start?.({ prompt: "hi", systemPrompt: "" }, ctxBase());
		expect(result).toMatchObject({ systemPrompt: expect.any(String) });
		expect(mockRuntime.recall).toHaveBeenCalled();
	});

	it("agent_end captures a turn via TdaiCore", async () => {
		await handlers.before_agent_start?.({ prompt: "user prompt", systemPrompt: "" }, ctxBase());
		await handlers.agent_end?.(
			{
				messages: [
					{ role: "user", content: "user prompt" },
					{ role: "assistant", content: "reply" },
				],
			},
			ctxBase(),
		);
		expect(mockRuntime.captureTurn).toHaveBeenCalled();
	});

	it("session_shutdown destroys the runtime", async () => {
		await handlers.before_agent_start?.({ prompt: "x", systemPrompt: "" }, ctxBase());
		await handlers.session_shutdown?.({}, ctxBase());
		expect(mockRuntime.destroy).toHaveBeenCalled();
	});

	it("concurrent before_agent_start yields one runtime (in-flight dedup)", async () => {
		const ctx = ctxBase();
		const [a, b] = await Promise.all([
			handlers.before_agent_start?.({ prompt: "a", systemPrompt: "" }, ctx),
			handlers.before_agent_start?.({ prompt: "b", systemPrompt: "" }, ctx),
		]);
		expect(a).toBeDefined();
		expect(b).toBeDefined();
		expect(mockRuntime.initialize).toHaveBeenCalledTimes(1);
	});

	it("memory command invokes runtime.verify and notifies", async () => {
		await handlers.before_agent_start?.({ prompt: "x", systemPrompt: "" }, ctxBase());
		const notifyMock = vi.fn();
		const ctx = {
			...ctxBase(),
			ui: { notify: notifyMock },
		};
		await memoryCommand?.("", ctx);
		expect(mockRuntime.verify).toHaveBeenCalled();
		expect(notifyMock).toHaveBeenCalled();
	});
});
