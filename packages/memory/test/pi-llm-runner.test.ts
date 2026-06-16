import { describe, expect, it } from "vitest";
import { FakeLLMRunner } from "../src/pi/fake-llm-runner.ts";
import { PiLLMRunner } from "../src/pi/llm-runner.ts";

describe("FakeLLMRunner", () => {
	it("returns configured string for all taskIds", async () => {
		const runner = new FakeLLMRunner("hello");
		expect(await runner.run({ prompt: "x", taskId: "any" })).toBe("hello");
	});

	it("returns per-taskId response when configured as a map", async () => {
		const runner = new FakeLLMRunner({ a: "alpha", b: "beta" });
		expect(await runner.run({ prompt: "x", taskId: "a" })).toBe("alpha");
		expect(await runner.run({ prompt: "x", taskId: "b" })).toBe("beta");
	});

	it("returns empty string for unknown taskId when response is a map", async () => {
		const runner = new FakeLLMRunner({ a: "alpha" });
		expect(await runner.run({ prompt: "x", taskId: "unknown" })).toBe("");
	});
});

describe("PiLLMRunner (production skeleton, no network)", () => {
	it("constructs without throwing", () => {
		const runner = new PiLLMRunner({
			model: "gpt-4o",
			apiKey: "sk-fake",
			baseUrl: "https://api.openai.com/v1",
			enableTools: false,
		});
		expect(runner).toBeDefined();
	});

	it("enableTools=true returns empty string + log warning (spec A1 stub)", async () => {
		const runner = new PiLLMRunner({
			model: "gpt-4o",
			apiKey: "sk-fake",
			baseUrl: "https://api.openai.com/v1",
			enableTools: true,
		});
		const result = await runner.run({ prompt: "x", taskId: "t1" });
		expect(result).toBe("");
	});

	it("run() rejects on network error when LLM endpoint is unroutable", async () => {
		const runner = new PiLLMRunner({
			model: "gpt-4o",
			apiKey: "sk-fake",
			baseUrl: "http://127.0.0.1:1", // unroutable
			enableTools: false,
			timeoutMs: 200,
		});
		await expect(runner.run({ prompt: "x", taskId: "t1" })).rejects.toThrow();
	});
});
