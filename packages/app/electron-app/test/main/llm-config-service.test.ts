/**
 * Tests for LlmConfigService — main-process owner of the LLM config
 * editor pipeline (req-9).
 *
 * The service is the only writer of `models.json` and the `api_key`
 * field of `auth.json`. It also dispatches ping probes via an
 * injected `fetchImpl` so we can test the HTTP path without a real
 * network round trip, and triggers the Pi subprocess reload via the
 * injected `piClient.reloadModelsJson`.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlmConfigService } from "../../src/main/llm-config-service";
import type { PiClient, PiModel } from "../../src/shared/api";

class FakePiClient implements Pick<PiClient, "listAvailableModels" | "setActiveModel" | "reloadModelsJson" | "getActiveModelInfo"> {
	reloadModelsJson = vi.fn(async () => undefined);
	listAvailableModels = vi.fn(async (): Promise<PiModel[]> => []);
	setActiveModel = vi.fn(async () => undefined);
	getActiveModelInfo = vi.fn(() => ({ provider: null, modelId: null, thinkingLevel: null }));
}

let tmp: string;
let pi: FakePiClient;
let service: LlmConfigService;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "boost-me-llm-config-"));
	writeFileSync(join(tmp, "auth.json"), JSON.stringify({ credentials: {} }));
	pi = new FakePiClient();
	service = new LlmConfigService({
		homedir: tmp,
		piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
		// default 200 fetch so the happy-path ping tests don't have to
		// wire a fetchImpl explicitly.
		fetchImpl: async () => new Response("{}", { status: 200 }),
	});
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("LlmConfigService.list", () => {
	it("returns an empty snapshot when no models exist", async () => {
		const snap = await service.list();
		expect(snap.models).toEqual([]);
		expect(snap.activeProvider).toBeNull();
		expect(snap.activeModelId).toBeNull();
		expect(snap.modelsJsonPath).toBe(join(tmp, "models.json"));
		expect(snap.authJsonPath).toBe(join(tmp, "auth.json"));
		expect(pi.listAvailableModels).toHaveBeenCalled();
		expect(pi.getActiveModelInfo).toHaveBeenCalled();
	});

	it("overlays hasCredential:true when auth.json has an api_key for the provider", async () => {
		pi.listAvailableModels.mockResolvedValueOnce([
			{
				provider: "anthropic",
				id: "claude-sonnet-4-20250514",
				reasoning: true,
				input: ["text"],
				contextWindow: 200000,
				maxTokens: 8192,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				api: "anthropic-messages",
				hasCredential: false,
				isUsingOAuth: false,
				isCustom: false,
				isHidden: false,
			},
		]);
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ credentials: { anthropic: { type: "api_key", key: "sk-x" } } }),
		);
		const snap = await service.list();
		expect(snap.models[0]?.hasCredential).toBe(true);
		expect(snap.models[0]?.isUsingOAuth).toBe(false);
	});

	it("overlays isUsingOAuth:true when auth.json has an oauth entry", async () => {
		pi.listAvailableModels.mockResolvedValueOnce([
			{
				provider: "anthropic",
				id: "claude-sonnet-4-20250514",
				reasoning: true,
				input: ["text"],
				contextWindow: 200000,
				maxTokens: 8192,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				api: "anthropic-messages",
				hasCredential: false,
				isUsingOAuth: false,
				isCustom: false,
				isHidden: false,
			},
		]);
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({
				credentials: {
					anthropic: { type: "oauth", refresh: "r", access: "a", expires: 0 },
				},
			}),
		);
		const snap = await service.list();
		expect(snap.models[0]?.hasCredential).toBe(true);
		expect(snap.models[0]?.isUsingOAuth).toBe(true);
	});

	it("overlays isCustom + baseUrl from models.json membership", async () => {
		pi.listAvailableModels.mockResolvedValueOnce([
			{
				provider: "ollama",
				id: "llama3.1:8b",
				reasoning: false,
				input: ["text"],
				contextWindow: 128000,
				maxTokens: 32000,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				api: "openai-completions",
				hasCredential: false,
				isUsingOAuth: false,
				isCustom: false,
				isHidden: false,
			},
			{
				provider: "anthropic",
				id: "claude-sonnet-4-20250514",
				reasoning: true,
				input: ["text"],
				contextWindow: 200000,
				maxTokens: 8192,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				api: "anthropic-messages",
				hasCredential: false,
				isUsingOAuth: false,
				isCustom: false,
				isHidden: false,
			},
		]);
		writeFileSync(
			join(tmp, "models.json"),
			JSON.stringify({
				providers: {
					ollama: {
						api: "openai-completions",
						baseUrl: "http://localhost:11434/v1",
						models: [{ id: "llama3.1:8b" }],
					},
					anthropic: { api: "anthropic-messages", models: [] },
				},
			}),
		);
		const snap = await service.list();
		// Custom ollama entry has a baseUrl and a non-empty model list
		expect(snap.models.find((m) => m.provider === "ollama")).toMatchObject({
			isCustom: true,
			isHidden: false,
			baseUrl: "http://localhost:11434/v1",
		});
		// Empty model list marks the provider as hidden (defensive default;
		// Pi itself does not surface hidden entries in listAvailableModels,
		// but the overlay must not lie if a stray entry shows up).
		expect(snap.models.find((m) => m.provider === "anthropic")).toMatchObject({
			isCustom: true,
			isHidden: true,
		});
	});
});

describe("LlmConfigService.upsertProvider", () => {
	it("writes both files and triggers piClient.reloadModelsJson once", async () => {
		await service.upsertProvider({
			name: "ollama",
			kind: "custom",
			baseUrl: "http://localhost:11434/v1",
			api: "openai-completions",
			apiKey: "ollama",
			models: [{ id: "llama3.1:8b", reasoning: false }],
		});
		// models.json was written
		const modelsJson = JSON.parse(readFileSync(join(tmp, "models.json"), "utf8")) as {
			providers: Record<string, { baseUrl: string; api: string; apiKey?: string; models: Array<{ id: string; reasoning?: boolean }> }>;
		};
		expect(modelsJson.providers.ollama.baseUrl).toBe("http://localhost:11434/v1");
		expect(modelsJson.providers.ollama.api).toBe("openai-completions");
		expect(modelsJson.providers.ollama.models[0]?.id).toBe("llama3.1:8b");
		// auth.json was written with api_key
		const authJson = JSON.parse(readFileSync(join(tmp, "auth.json"), "utf8")) as {
			credentials: Record<string, { type: string; key: string }>;
		};
		expect(authJson.credentials.ollama).toEqual({ type: "api_key", key: "ollama" });
		// reload hook was called exactly once
		expect(pi.reloadModelsJson).toHaveBeenCalledTimes(1);
	});

	it("omits apiKey from auth.json when input.apiKey is undefined (preserves existing auth)", async () => {
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ credentials: { anthropic: { type: "api_key", key: "existing" } } }),
		);
		await service.upsertProvider({
			name: "ollama",
			kind: "custom",
			api: "openai-completions",
			models: [{ id: "x" }],
			// no apiKey — must not wipe the existing anthropic credential
		});
		const authJson = JSON.parse(readFileSync(join(tmp, "auth.json"), "utf8")) as {
			credentials: Record<string, { type: string; key: string }>;
		};
		expect(authJson.credentials.anthropic).toEqual({ type: "api_key", key: "existing" });
	});
});

describe("LlmConfigService.deleteProvider", () => {
	it("removes a custom provider entry entirely from models.json", async () => {
		await service.upsertProvider({
			name: "ollama",
			kind: "custom",
			api: "openai-completions",
			models: [{ id: "x" }],
		});
		await service.deleteProvider("ollama");
		const modelsJson = JSON.parse(readFileSync(join(tmp, "models.json"), "utf8")) as {
			providers: Record<string, unknown>;
		};
		expect(modelsJson.providers.ollama).toBeUndefined();
	});

	it("hides a built-in provider (sets models=[]) instead of removing the key", async () => {
		// Plant a models.json that has a built-in provider with a
		// baseUrl override (the "user has customised this entry"
		// flag the delete path uses to disambiguate built-in vs custom).
		// The current deleteProvider picks built-in when the key is in
		// the current map AND has no baseUrl — so to force built-in
		// hiding, plant an entry without baseUrl.
		writeFileSync(
			join(tmp, "models.json"),
			JSON.stringify({
				providers: {
					anthropic: { api: "anthropic-messages", models: [{ id: "a" }] },
				},
			}),
		);
		await service.deleteProvider("anthropic");
		const modelsJson = JSON.parse(readFileSync(join(tmp, "models.json"), "utf8")) as {
			providers: Record<string, { models: Array<unknown> }>;
		};
		expect(modelsJson.providers.anthropic).toBeDefined();
		expect(modelsJson.providers.anthropic.models).toEqual([]);
	});
});

describe("LlmConfigService.activateModel", () => {
	it("calls piClient.setActiveModel and returns the new active pair", async () => {
		const result = await service.activateModel("anthropic", "claude-sonnet-4-20250514");
		expect(pi.setActiveModel).toHaveBeenCalledWith("anthropic", "claude-sonnet-4-20250514");
		expect(result).toEqual({ activeProvider: "anthropic", activeModelId: "claude-sonnet-4-20250514" });
	});
});

describe("LlmConfigService.ping", () => {
	it("returns kind:'missing_auth' when apiKey is undefined (no fetch call)", async () => {
		const fetchSpy = vi.fn();
		service = new LlmConfigService({
			homedir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: fetchSpy,
		});
		const result = await service.ping({
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
			apiKey: undefined,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.kind).toBe("missing_auth");
		}
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("returns ok:true for a 200 response from the injected fetchImpl", async () => {
		const result = await service.ping({
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
			apiKey: "sk-x",
		});
		expect(result.ok).toBe(true);
	});

	it("returns kind:'auth' for a 401 response", async () => {
		service = new LlmConfigService({
			homedir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: async () =>
				new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }),
		});
		const result = await service.ping({
			provider: "openai",
			api: "openai-completions",
			baseUrl: "https://api.openai.com/v1",
			modelId: "gpt-4o",
			apiKey: "sk-x",
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.kind).toBe("auth");
	});

	it("returns kind:'timeout' when fetchImpl throws an AbortError", async () => {
		service = new LlmConfigService({
			homedir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: async () => {
				throw new DOMException("aborted", "AbortError");
			},
		});
		const result = await service.ping({
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
			apiKey: "sk-x",
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.kind).toBe("timeout");
	});
});
