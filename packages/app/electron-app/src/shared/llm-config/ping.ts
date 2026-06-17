/**
 * Probe builder + response parser for the LLM APIs Boost-me's
 * LLM-config panel supports (req-9).
 *
 * `buildProbe` turns a model description into a ready-to-fire HTTP
 * request. The actual `fetch` call lives in `LlmConfigService`
 * (main process) so this module stays dependency-free and trivially
 * unit-testable.
 *
 * `parseProbeResponse` classifies an HTTP response into the
 * `PingResult` discriminated union that the renderer renders.
 *
 * Probe routing (see spec § 7):
 *   - `anthropic-messages`         → POST {baseUrl}/v1/messages
 *   - `google-generative-ai`,
 *     `google-vertex`              → GET {baseUrl}/models?key=...
 *   - everything else (openai,
 *     azure, ollama, openrouter,
 *     custom)                     → GET {baseUrl}/models
 *
 * Response mapping (spec § 7 + § 8.3):
 *   200-299                          → ok
 *   401 / 403                        → kind: 'auth'
 *   404                              → kind: 'not_found'
 *   429                              → kind: 'rate_limit'
 *   everything else (5xx, network)   → kind: 'network'
 *
 * Error message is extracted from `body.message`, then
 * `body.error.message`, then `body.error` (string), in that order.
 * Missing all three → "HTTP <status>" fallback.
 */

export type PingApi = "anthropic-messages" | "openai-completions" | "openai-responses" | "google-generative-ai" | "google-vertex";

export interface PingInput {
	provider: string;
	api: string;
	baseUrl: string;
	modelId: string;
	apiKey: string | undefined;
}

export interface PingProbe {
	method: "GET" | "POST";
	url: string;
	headers: Record<string, string>;
	body?: string;
}

export type PingResult =
	| { ok: true; latencyMs: number }
	| {
			ok: false;
			kind: "auth" | "not_found" | "rate_limit" | "network" | "timeout" | "missing_auth";
			message: string;
			latencyMs: number;
	  };

/** Build the HTTP probe for a given model. The caller is responsible for
 *  firing it and timing the round trip. */
export function buildProbe(input: PingInput): PingProbe {
	if (input.api === "anthropic-messages") {
		return {
			method: "POST",
			url: `${stripTrailingSlash(input.baseUrl)}/v1/messages`,
			headers: {
				"content-type": "application/json",
				"x-api-key": input.apiKey ?? "",
				"anthropic-version": "2023-06-01",
			},
			body: JSON.stringify({
				model: input.modelId,
				max_tokens: 1,
				messages: [{ role: "user", content: "ping" }],
			}),
		};
	}
	if (input.api === "google-generative-ai" || input.api === "google-vertex") {
		return {
			method: "GET",
			url: `${stripTrailingSlash(input.baseUrl)}/models?key=${encodeURIComponent(input.apiKey ?? "")}`,
			headers: {},
		};
	}
	// openai-completions / openai-responses / azure / ollama / openrouter /
	// unknown api types — fall back to the OpenAI-compatible GET /models.
	return {
		method: "GET",
		url: `${stripTrailingSlash(input.baseUrl)}/models`,
		headers: input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {},
	};
}

/** Classify a probe response into the `PingResult` union. Used by the
 *  service after fetch returns. */
export function parseProbeResponse(api: string, status: number, body: unknown, latencyMs: number): PingResult {
	if (status >= 200 && status < 300) {
		return { ok: true, latencyMs };
	}
	const message = extractErrorMessage(body) ?? `HTTP ${status}`;
	if (status === 401 || status === 403) {
		return { ok: false, kind: "auth", message, latencyMs };
	}
	if (status === 404) {
		return { ok: false, kind: "not_found", message, latencyMs };
	}
	if (status === 429) {
		return { ok: false, kind: "rate_limit", message, latencyMs };
	}
	// 5xx or any other non-2xx status — surface as a generic network error.
	// The api field is reserved for future api-specific mapping; suppress
	// the no-unused-vars rule.
	void api;
	return { ok: false, kind: "network", message, latencyMs };
}

/** Pull the most useful error string from a typical LLM provider
 *  error body. Order: `body.message` → `body.error.message` →
 *  `body.error` (when a string). Returns undefined when none match. */
function extractErrorMessage(body: unknown): string | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const b = body as Record<string, unknown>;
	if (typeof b.message === "string") return b.message;
	if (b.error && typeof b.error === "object") {
		const inner = (b.error as Record<string, unknown>).message;
		if (typeof inner === "string") return inner;
	}
	if (typeof b.error === "string") return b.error;
	return undefined;
}

function stripTrailingSlash(s: string): string {
	return s.endsWith("/") ? s.slice(0, -1) : s;
}
