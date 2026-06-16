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
});
