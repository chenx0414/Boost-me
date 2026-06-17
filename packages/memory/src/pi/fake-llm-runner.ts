import type { LLMRunner, LLMRunnerFactory, LLMRunParams } from "../tencent/core/types.ts";

export type FakeLLMResponse = string | Record<string, string>;

/** Function handler that receives run params and returns the canned LLM response (can be async). */
export type FakeLLMHandler = (params: LLMRunParams) => string | Promise<string>;

/**
 * FakeLLMRunner — test-only LLMRunner returning canned responses.
 *
 * Used in tests that don't want to invoke a real LLM. Three response modes:
 *  - `string`: every taskId returns the same string.
 *  - `Record<string, string>`: exact taskId match → string; fallback to `.default` or `""`.
 *  - `Record<string, FakeLLMHandler>`: exact taskId match → function call (async OK); also accepts
 *    `"scene-extract-*"` glob pattern (matches dynamic taskIds like `scene-extract-1234567890`).
 *    Side effects allowed in handlers (e.g. writing persona.md for `persona-generation`).
 */
export class FakeLLMRunner implements LLMRunner {
	private readonly stringResponse: FakeLLMResponse | null;
	private readonly handlers: Map<string, FakeLLMHandler> | null;
	private readonly defaultHandler: FakeLLMHandler | null;

	constructor(response: FakeLLMResponse | Record<string, string | FakeLLMHandler> = "") {
		if (typeof response === "string") {
			this.stringResponse = response;
			this.handlers = null;
			this.defaultHandler = null;
			return;
		}
		// Check if all values are strings → string mode with taskId map
		const allStrings = Object.values(response).every((v) => typeof v === "string");
		if (allStrings) {
			this.stringResponse = response as Record<string, string>;
			this.handlers = null;
			this.defaultHandler = null;
			return;
		}
		// Mixed: split into handler map (functions) and default (first string)
		this.stringResponse = null;
		this.handlers = new Map();
		let def: FakeLLMHandler | null = null;
		for (const [taskId, val] of Object.entries(response)) {
			if (typeof val === "function") {
				this.handlers.set(taskId, val);
			} else if (taskId === "default") {
				def = () => val;
			}
		}
		this.defaultHandler = def;
	}

	async run(params: LLMRunParams): Promise<string> {
		if (this.stringResponse !== null) {
			if (typeof this.stringResponse === "string") {
				return this.stringResponse;
			}
			const exact = this.stringResponse[params.taskId];
			if (exact !== undefined) return exact;
			const fallback = this.stringResponse.default;
			return fallback ?? "";
		}

		// Function-handler mode
		if (this.handlers) {
			// Exact match
			const exact = this.handlers.get(params.taskId);
			if (exact) return exact(params);
			// Glob match (e.g. "scene-extract-*" matches "scene-extract-1234567890")
			for (const [pattern, handler] of this.handlers) {
				if (pattern.endsWith("*") && params.taskId.startsWith(pattern.slice(0, -1))) {
					return handler(params);
				}
			}
		}
		if (this.defaultHandler) return this.defaultHandler(params);
		return "";
	}
}

export class FakeLLMRunnerFactory implements LLMRunnerFactory {
	private readonly runner: FakeLLMRunner;

	constructor(response: FakeLLMResponse | Record<string, string | FakeLLMHandler> = "") {
		this.runner = new FakeLLMRunner(response);
	}

	createRunner(): LLMRunner {
		return this.runner;
	}
}
