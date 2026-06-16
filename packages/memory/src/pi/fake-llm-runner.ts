import type { LLMRunner, LLMRunnerFactory, LLMRunParams } from "../tencent/core/types.ts";

export type FakeLLMResponse = string | Record<string, string>;

/**
 * FakeLLMRunner — test-only LLMRunner returning canned responses.
 *
 * Used in tests that don't want to invoke a real LLM. Maps taskId -> response
 * (or a single string for all taskIds).
 */
export class FakeLLMRunner implements LLMRunner {
	private readonly response: FakeLLMResponse;

	constructor(response: FakeLLMResponse = "") {
		this.response = response;
	}

	async run(params: LLMRunParams): Promise<string> {
		if (typeof this.response === "string") {
			return this.response;
		}
		const perTask = this.response[params.taskId];
		if (perTask !== undefined) return perTask;
		const fallback = this.response.default;
		return fallback ?? "";
	}
}

export class FakeLLMRunnerFactory implements LLMRunnerFactory {
	private readonly runner: FakeLLMRunner;

	constructor(response: FakeLLMResponse = "") {
		this.runner = new FakeLLMRunner(response);
	}

	createRunner(): LLMRunner {
		return this.runner;
	}
}
