import type { Model } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { completeSimpleMock, getModelMock } = vi.hoisted(() => ({
	completeSimpleMock: vi.fn(),
	getModelMock: vi.fn(),
}));

vi.mock("@earendil-works/pi-ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai")>();
	return {
		...actual,
		completeSimple: completeSimpleMock,
		getModel: getModelMock,
	};
});

import { FakeLLMRunner } from "../src/pi/fake-llm-runner.ts";
import { PiLLMRunner } from "../src/pi/llm-runner.ts";

function makeModel(): Model<"openai-completions"> {
	return {
		id: "gpt-4o-mini",
		name: "GPT-4o mini",
		api: "openai-completions",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
	};
}

describe("PiLLMRunner (packages/ai facade)", () => {
	beforeEach(() => {
		completeSimpleMock.mockReset();
		getModelMock.mockReset();
		getModelMock.mockReturnValue(makeModel());
		completeSimpleMock.mockResolvedValue({
			role: "assistant",
			content: [{ type: "text", text: "hello from packages/ai" }],
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("constructs without throwing", () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		expect(runner).toBeDefined();
	});

	it("run() returns concatenated text content from packages/ai completeSimple", async () => {
		completeSimpleMock.mockResolvedValueOnce({
			role: "assistant",
			content: [
				{ type: "text", text: "first " },
				{ type: "text", text: "second" },
			],
		});
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		const result = await runner.run({ prompt: "test prompt", taskId: "t1" });
		expect(result).toBe("first \nsecond");
	});

	it("run() calls getModel with the configured provider and modelId", async () => {
		const runner = new PiLLMRunner({
			provider: "anthropic",
			modelId: "claude-sonnet-4-5",
			apiKey: "sk-test",
			enableTools: false,
		});
		await runner.run({ prompt: "x", taskId: "t1" });
		expect(getModelMock).toHaveBeenCalledWith("anthropic", "claude-sonnet-4-5");
	});

	it("run() with enableTools=true returns empty string (spec A1 stub)", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: true,
		});
		const result = await runner.run({ prompt: "x", taskId: "t1" });
		expect(result).toBe("");
		expect(completeSimpleMock).not.toHaveBeenCalled();
	});

	it("run() throws when completeSimple rejects", async () => {
		completeSimpleMock.mockRejectedValueOnce(new Error("network down"));
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		await expect(runner.run({ prompt: "x", taskId: "t1" })).rejects.toThrow(/network down/);
	});

	it("run() passes apiKey override to completeSimple", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-explicit",
			enableTools: false,
		});
		await runner.run({ prompt: "x", taskId: "t1" });
		const callArgs = completeSimpleMock.mock.calls[0];
		expect(callArgs?.[2]).toMatchObject({ apiKey: "sk-explicit" });
	});

	it("run() with no apiKey does not pass apiKey option (env fallback)", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			enableTools: false,
		});
		await runner.run({ prompt: "x", taskId: "t1" });
		const callArgs = completeSimpleMock.mock.calls[0];
		expect(callArgs?.[2]).not.toHaveProperty("apiKey");
	});

	it("run() with systemPrompt includes system message in context", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		await runner.run({ prompt: "user prompt", systemPrompt: "you are helpful", taskId: "t1" });
		const callArgs = completeSimpleMock.mock.calls[0];
		expect(callArgs?.[1]).toMatchObject({ system: "you are helpful" });
		expect(callArgs?.[1]).toMatchObject({ messages: [{ role: "user", content: "user prompt" }] });
	});
});

describe("FakeLLMRunner (unchanged)", () => {
	it("returns configured string", async () => {
		const runner = new FakeLLMRunner("hello");
		expect(await runner.run({ prompt: "x", taskId: "t1" })).toBe("hello");
	});
});
