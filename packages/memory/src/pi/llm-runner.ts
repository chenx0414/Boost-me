import { completeSimple, getModel, type Model } from "@earendil-works/pi-ai";
import type { LLMRunner, LLMRunnerCreateOptions, LLMRunnerFactory, LLMRunParams } from "../tencent/core/types.ts";

export interface PiLLMRunnerOptions {
	/** Provider name passed to packages/ai's getModel (e.g. "openai", "anthropic", "google"). */
	provider: string;
	/** Model id passed to packages/ai's getModel (e.g. "gpt-4o-mini", "claude-sonnet-4-5"). */
	modelId: string;
	/** Optional explicit apiKey; if absent, packages/ai falls back to env-api-keys. */
	apiKey?: string;
	/** enableTools=true is a stub (spec A1 follow-up); returns empty string. */
	enableTools: boolean;
	/** Max output tokens. */
	maxTokens?: number;
	/** Default timeout in ms. */
	timeoutMs?: number;
}

/**
 * PiLLMRunner — TdaiCore.LLMRunner implementation that routes through
 * the Pi packages/ai facade (getModel + completeSimple).
 *
 * Replaces the previous raw fetch implementation (spec §4.2 A2 deviation
 * resolved in this phase). The packages/ai facade handles provider/model
 * lookup, auth fallback, and the actual HTTP call; we only translate
 * TdaiCore.LLMRunParams to packages/ai's (model, context, options) shape.
 *
 * enableTools=true is a stub (spec A1 follow-up): returns empty string
 * without calling the LLM. The L2 scene aggregator and L3 persona
 * generator both need tool calls; that lands in a separate release.
 */
export class PiLLMRunner implements LLMRunner {
	private readonly opts: PiLLMRunnerOptions;

	constructor(opts: PiLLMRunnerOptions) {
		this.opts = opts;
	}

	async run(params: LLMRunParams): Promise<string> {
		if (this.opts.enableTools) {
			console.warn(
				`[pi-memory] PiLLMRunner.enableTools=true is a stub (spec A1); returning empty for taskId=${params.taskId}`,
			);
			return "";
		}

		const model = getModel(this.opts.provider as never, this.opts.modelId as never) as Model<never>;
		const context = {
			...(params.systemPrompt ? { system: params.systemPrompt } : {}),
			messages: [{ role: "user" as const, content: params.prompt, timestamp: Date.now() }],
		};
		const controller = new AbortController();
		const timeoutMs = params.timeoutMs ?? this.opts.timeoutMs ?? 120_000;
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const result = await completeSimple(model, context, {
				...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
				...(this.opts.maxTokens ? { maxTokens: this.opts.maxTokens } : {}),
				signal: controller.signal,
			});
			return result.content
				.filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
				.map((c) => c.text)
				.join("\n");
		} finally {
			clearTimeout(timer);
		}
	}
}

export class PiLLMRunnerFactory implements LLMRunnerFactory {
	private readonly defaultOpts: Omit<PiLLMRunnerOptions, "enableTools">;

	constructor(opts: Omit<PiLLMRunnerOptions, "enableTools">) {
		this.defaultOpts = opts;
	}

	createRunner(opts?: LLMRunnerCreateOptions): LLMRunner {
		return new PiLLMRunner({
			...this.defaultOpts,
			enableTools: opts?.enableTools ?? false,
		});
	}
}
