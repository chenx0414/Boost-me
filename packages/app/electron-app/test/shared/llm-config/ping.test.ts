import { describe, expect, it } from "vitest";
import {
	buildProbe,
	parseProbeResponse,
	type PingInput,
} from "../../../src/shared/llm-config/ping";

const ANTHROPIC: PingInput = {
	provider: "anthropic",
	api: "anthropic-messages",
	baseUrl: "https://api.anthropic.com",
	modelId: "claude-sonnet-4-20250514",
};

const OPENAI: PingInput = {
	provider: "openai",
	api: "openai-completions",
	baseUrl: "https://api.openai.com/v1",
	modelId: "gpt-4o",
};

const GOOGLE: PingInput = {
	provider: "google",
	api: "google-generative-ai",
	baseUrl: "https://generativelanguage.googleapis.com/v1beta",
	modelId: "gemini-2.0-flash",
};

const CUSTOM: PingInput = {
	provider: "ollama",
	api: "openai-completions",
	baseUrl: "http://localhost:11434/v1",
	modelId: "llama3.1:8b",
};

describe("buildProbe", () => {
	it("anthropic-messages: POST /v1/messages, x-api-key + anthropic-version headers", () => {
		const probe = buildProbe(ANTHROPIC, "sk-ant-x");
		expect(probe.method).toBe("POST");
		expect(probe.url).toBe("https://api.anthropic.com/v1/messages");
		expect(probe.headers["x-api-key"]).toBe("sk-ant-x");
		expect(probe.headers["anthropic-version"]).toBe("2023-06-01");
		expect(JSON.parse(probe.body ?? "{}")).toMatchObject({
			model: "claude-sonnet-4-20250514",
			max_tokens: 1,
			messages: [{ role: "user", content: "ping" }],
		});
	});

	it("openai-completions: GET /models with Authorization Bearer", () => {
		const probe = buildProbe(OPENAI, "sk-x");
		expect(probe.method).toBe("GET");
		expect(probe.url).toBe("https://api.openai.com/v1/models");
		expect(probe.headers.Authorization).toBe("Bearer sk-x");
	});

	it("google-generative-ai: GET /models?key=…", () => {
		const probe = buildProbe(GOOGLE, "AIza-x");
		expect(probe.method).toBe("GET");
		expect(probe.url).toBe("https://generativelanguage.googleapis.com/v1beta/models?key=AIza-x");
	});

	it("custom openai-completions: falls back to GET /models", () => {
		const probe = buildProbe(CUSTOM, "ollama");
		expect(probe.method).toBe("GET");
		expect(probe.url).toBe("http://localhost:11434/v1/models");
	});

	// Defense-in-depth: the service guarantees a non-empty key before
	// calling `buildProbe`, but if a future caller forgets to short-
	// circuit, an empty apiKey must not produce a "Bearer " header
	// (which the provider would reject as malformed).
	it("openai-compat: omits Authorization header when apiKey is the empty string", () => {
		const probe = buildProbe(OPENAI, "");
		expect(probe.headers.Authorization).toBeUndefined();
		expect(probe.headers).not.toHaveProperty("Authorization");
	});
});

describe("parseProbeResponse", () => {
	it("returns ok for 200 + parseable body", () => {
		expect(parseProbeResponse(200, { data: [{ id: "gpt-4o" }] }, 123)).toEqual({
			ok: true,
			latencyMs: 123,
		});
	});

	it("returns ok for anthropic 200 even with empty content", () => {
		expect(
			parseProbeResponse(
				200,
				{ id: "msg_x", content: [], usage: { input_tokens: 0, output_tokens: 0 } },
				80,
			),
		).toEqual({
			ok: true,
			latencyMs: 80,
		});
	});

	it("maps 401 to kind:'auth'", () => {
		expect(parseProbeResponse(401, { error: { message: "Incorrect API key" } }, 50)).toEqual({
			ok: false,
			kind: "auth",
			message: "Incorrect API key",
			latencyMs: 50,
		});
	});

	it("maps 403 to kind:'auth'", () => {
		expect(parseProbeResponse(403, { error: { message: "Forbidden" } }, 60)).toMatchObject({
			ok: false,
			kind: "auth",
		});
	});

	it("maps 404 to kind:'not_found'", () => {
		expect(parseProbeResponse(404, { error: { message: "model not found" } }, 60)).toMatchObject({
			ok: false,
			kind: "not_found",
		});
	});

	it("maps 429 to kind:'rate_limit'", () => {
		expect(parseProbeResponse(429, { error: { message: "slow down" } }, 60)).toMatchObject({
			ok: false,
			kind: "rate_limit",
		});
	});

	it("maps 5xx to kind:'network'", () => {
		expect(parseProbeResponse(503, { error: { message: "Service Unavailable" } }, 60)).toMatchObject({
			ok: false,
			kind: "network",
		});
	});
});
