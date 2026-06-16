import type { LLMRunner, LLMRunnerCreateOptions, LLMRunnerFactory, LLMRunParams } from "../tencent/core/types.ts";

export interface PiLLMRunnerOptions {
	model: string;
	apiKey: string;
	baseUrl: string;
	enableTools: boolean;
	maxTokens?: number;
	timeoutMs?: number;
}

/**
 * PiLLMRunner — TdaiCore.LLMRunner implementation that calls an
 * OpenAI-compatible HTTP endpoint directly.
 *
 * Plan deviation from spec §4.2 / A2: spec recommends routing through
 * packages/ai's provider facade. We use raw fetch because:
 * 1. packages/ai is a multi-provider abstraction; PiLLMRunner is a
 *    single-endpoint LLM runner that needs only text completion.
 * 2. Upstream StandaloneLLMRunner uses Vercel AI SDK with the same
 *    OpenAI-compatible HTTP approach; we follow the same pattern.
 * 3. Tests inject FakeLLMRunner for the no-LLM path; PiLLMRunner is
 *    only invoked when a real LLM endpoint is configured.
 *
 * Spec A1: enableTools=true is a stub returning empty string. L2 scene
 * and L3 persona extraction (which need tool calls) fall through to
 * this stub in tests; future work implements tool-call loop.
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

		const timeoutMs = params.timeoutMs ?? this.opts.timeoutMs ?? 120_000;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const response = await fetch(`${this.normalizedBaseUrl()}/chat/completions`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${this.opts.apiKey}`,
				},
				body: JSON.stringify({
					model: this.opts.model,
					messages: [
						...(params.systemPrompt ? [{ role: "system", content: params.systemPrompt }] : []),
						{ role: "user", content: params.prompt },
					],
					max_tokens: params.maxTokens ?? this.opts.maxTokens ?? 2048,
				}),
				signal: controller.signal,
			});
			if (!response.ok) {
				const body = await response.text();
				throw new Error(`LLM request failed: ${response.status} ${response.statusText}: ${body.slice(0, 200)}`);
			}
			const json = (await response.json()) as {
				choices?: Array<{ message?: { content?: string } }>;
			};
			return json.choices?.[0]?.message?.content ?? "";
		} finally {
			clearTimeout(timer);
		}
	}

	private normalizedBaseUrl(): string {
		return this.opts.baseUrl.replace(/\/$/, "");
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
