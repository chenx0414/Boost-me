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

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlmConfigService } from "../../src/main/llm-config-service";
import { resolveAgentDir } from "../../src/shared/user-soul";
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
	writeFileSync(join(tmp, "auth.json"), JSON.stringify({}));
	pi = new FakePiClient();
	service = new LlmConfigService({
		agentDir: tmp,
		piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
		// default 200 fetch so the happy-path ping tests don't have to
		// wire a fetchImpl explicitly.
		fetchImpl: async () => new Response("{}", { status: 200 }),
	});
});

/** Plant an api_key for `provider` in `auth.json` so the ping path
 *  has a key to resolve. Used by tests that exercise the network
 *  branch (the resolveApiKey contract is locked down separately
 *  in `test/shared/llm-config/key-resolver.test.ts`). */
function plantApiKey(provider: string, key: string): void {
	writeFileSync(
		join(tmp, "auth.json"),
		JSON.stringify({ [provider]: { type: "api_key", key } }),
	);
}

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
			ollama: { type: string; key: string };
		};
		expect(authJson.ollama).toEqual({ type: "api_key", key: "ollama" });
		// reload hook was called exactly once
		expect(pi.reloadModelsJson).toHaveBeenCalledTimes(1);
	});

	it("omits apiKey from auth.json when input.apiKey is undefined (preserves existing auth)", async () => {
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ anthropic: { type: "api_key", key: "existing" } }),
		);
		await service.upsertProvider({
			name: "ollama",
			kind: "custom",
			api: "openai-completions",
			models: [{ id: "x" }],
			// no apiKey — must not wipe the existing anthropic credential
		});
		const authJson = JSON.parse(readFileSync(join(tmp, "auth.json"), "utf8")) as {
			anthropic: { type: string; key: string };
		};
		expect(authJson.anthropic).toEqual({ type: "api_key", key: "existing" });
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
	// Disk-driven: no auth.json entry, no models.json entry → resolveApiKey
	// returns undefined → short-circuit. Same behaviour the renderer used
	// to trigger with `apiKey: undefined`; the contract is now owned by
	// `resolveApiKey` (covered in `key-resolver.test.ts`) and the
	// service just consumes the result.
	it("returns kind:'missing_auth' when no key is on disk (no fetch call)", async () => {
		const fetchSpy = vi.fn();
		service = new LlmConfigService({
			agentDir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: fetchSpy,
		});
		const result = await service.ping({
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.kind).toBe("missing_auth");
		}
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	// The real-key plumbing: plant an api_key in auth.json, call ping
	// WITHOUT sending any key, and assert the fake fetch received the
	// `x-api-key: sk-real` header (this is the bug the P1 backlog #1
	// closed — the old code received a "<from-status>" sentinel).
	it("uses the auth.json api_key as the x-api-key header (anthropic)", async () => {
		const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
		service = new LlmConfigService({
			agentDir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: fetchSpy,
		});
		plantApiKey("anthropic", "sk-real");
		const result = await service.ping({
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
		});
		expect(result.ok).toBe(true);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0] as [string, { headers: Record<string, string> }];
		expect(url).toBe("https://api.anthropic.com/v1/messages");
		expect(init.headers["x-api-key"]).toBe("sk-real");
	});

	// models.json fallback: no auth.json entry, but models.json has
	// `providers[provider].apiKey` → the openai-compat path must send
	// `Authorization: Bearer sk-models`.
	it("falls back to models.json providers[provider].apiKey when auth.json has no entry", async () => {
		const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
		service = new LlmConfigService({
			agentDir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: fetchSpy,
		});
		writeFileSync(
			join(tmp, "models.json"),
			JSON.stringify({
				providers: { openai: { api: "openai-completions", apiKey: "sk-models", models: [] } },
			}),
		);
		const result = await service.ping({
			provider: "openai",
			api: "openai-completions",
			baseUrl: "https://api.openai.com/v1",
			modelId: "gpt-4o",
		});
		expect(result.ok).toBe(true);
		const [, init] = fetchSpy.mock.calls[0] as [string, { headers: Record<string, string> }];
		expect(init.headers.Authorization).toBe("Bearer sk-models");
	});

	// OAuth-only must short-circuit to `missing_auth` (NOT 401) — the
	// OAuth hint UI is the right surface for those providers. Sending
	// a probe with `Authorization: Bearer <access-token>` would either
	// be rejected as malformed (if the access token is opaque) or
	// succeed briefly and then 401 on the next refresh; either way
	// the renderer should not see a misleading 401 from the ping
	// itself.
	it("returns kind:'missing_auth' when auth.json has only an OAuth entry (no fetch call)", async () => {
		const fetchSpy = vi.fn();
		service = new LlmConfigService({
			agentDir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: fetchSpy,
		});
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({
				credentials: {
					anthropic: { type: "oauth", refresh: "r", access: "a", expires: 1 },
				},
			}),
		);
		const result = await service.ping({
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.kind).toBe("missing_auth");
		}
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("returns ok:true for a 200 response from the injected fetchImpl", async () => {
		plantApiKey("anthropic", "sk-x");
		const result = await service.ping({
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
		});
		expect(result.ok).toBe(true);
	});

	it("returns kind:'auth' for a 401 response", async () => {
		plantApiKey("openai", "sk-x");
		service = new LlmConfigService({
			agentDir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: async () =>
				new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }),
		});
		const result = await service.ping({
			provider: "openai",
			api: "openai-completions",
			baseUrl: "https://api.openai.com/v1",
			modelId: "gpt-4o",
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.kind).toBe("auth");
	});

	it("returns kind:'timeout' when fetchImpl throws an AbortError", async () => {
		plantApiKey("anthropic", "sk-x");
		service = new LlmConfigService({
			agentDir: tmp,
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
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.kind).toBe("timeout");
	});
});

// Regression: the `agentDir` option is the resolved Pi agent directory
// (i.e. `<homedir>/.pi/agent/`). The service joins `auth.json` and
// `models.json` directly under it. The previous draft called this
// `homedir` and accepted the bare home directory as the path, which
// made the service look for `/Users/xzc/auth.json` instead of
// `/Users/xzc/.pi/agent/auth.json` — file not found, readAuthJson
// returned `{}`, resolveApiKey short-circuited to `missing_auth`
// even when the user had a perfectly valid key in
// `~/.pi/agent/auth.json`. These tests lock the `agentDir` semantics
// so the production wiring in `main/index.ts` (which does
// `resolveAgentDir(homedir())`) cannot regress.
describe("LlmConfigService.agentDir (req-9 P1 regression)", () => {
	let bareHome: string;
	let agentDir: string;

	beforeEach(() => {
		bareHome = mkdtempSync(join(tmpdir(), "boost-me-bare-home-"));
		agentDir = join(bareHome, ".pi", "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	it("exposes the resolved agentDir under authJsonPath and modelsJsonPath", () => {
		service = new LlmConfigService({
			agentDir,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
		});
		expect(service.authJsonPath).toBe(join(agentDir, "auth.json"));
		expect(service.modelsJsonPath).toBe(join(agentDir, "models.json"));
	});

	it("does NOT prepend another .pi/agent to a path that already ends in .pi/agent", () => {
		// The bug being locked down: a previous draft called the
		// option `homedir` and accepted the bare home dir, then
		// joined auth.json directly — yielding
		// `/Users/xzc/auth.json` instead of the correct
		// `/Users/xzc/.pi/agent/auth.json`. With `agentDir` set to
		// the resolved `.pi/agent` path, joining once gives the
		// correct result.
		service = new LlmConfigService({
			agentDir,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
		});
		expect(service.authJsonPath).not.toContain(".pi/agent/.pi/agent");
		expect(service.authJsonPath).toMatch(/\.pi\/agent\/auth\.json$/);
	});

	it("end-to-end: ping resolves a real api_key when agentDir matches the on-disk path", async () => {
		// Simulates the production wiring exactly: bootstrap computes
		// agentDir = resolveAgentDir(homedir()) = `<home>/.pi/agent`
		// and hands it to the service. The user plants their real
		// key inside that dir. Ping must find the key, not 404 into
		// missing_auth.
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({ "minimax-cn": { type: "api_key", key: "sk-real" } }),
		);
		const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
		service = new LlmConfigService({
			agentDir,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: fetchSpy,
		});
		const result = await service.ping({
			provider: "minimax-cn",
			api: "anthropic-messages",
			baseUrl: "https://api.example.com",
			modelId: "m",
		});
		// Service must NOT short-circuit to missing_auth — the key
		// is on disk under the resolved agentDir. Instead it must
		// fire a real HTTP request (the happy-path 200 response is
		// reported as `ok: true`).
		expect(result.ok).toBe(true);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
	});

	it("matches Pi's own agent-dir resolution (caller-wiring contract)", () => {
		// Sanity check: the contract between `main/index.ts` and
		// `LlmConfigService` is that the caller passes
		// `resolveAgentDir(homedir())` as `agentDir`. Pi itself
		// uses `<homedir>/.pi/agent` (see
		// `packages/coding-agent/src/config.ts: getAgentDir()`).
		// If `resolveAgentDir` drifts away from Pi's path shape,
		// the service starts looking at the wrong place and ping
		// short-circuits to missing_auth again. Locking the shape
		// here so the wiring in `index.ts` cannot silently regress.
		expect(resolveAgentDir(bareHome)).toBe(join(bareHome, ".pi", "agent"));
	});
});

// Regression: when the user clicks "ping" on a built-in provider
// (e.g. `minimax-cn`) that they have NOT overridden in `models.json`,
// the service must still see Pi's built-in `baseUrl` for that
// provider — otherwise the renderer falls back to the bogus
// `https://<provider>.example.com/v1` guess and the ping hits a
// non-existent host (returning "Request not allowed" or
// "auth" because example.com rejects everything).
//
// The previous draft projected Pi's `listAvailableModels` response
// into `PiModel` but dropped the `baseUrl` field. `LlmConfigService.list()`
// then overlaid the field from `models.json` (always undefined for
// non-overridden built-ins), and the renderer was left guessing.
// This describe locks both halves of the fix: the projection in
// `piClient.listAvailableModels()` keeps `baseUrl`, and the overlay
// in `LlmConfigService.list()` falls back to it when the user has
// no models.json override for the provider.
describe("LlmConfigService.list baseUrl overlay (req-9 P1 regression #2)", () => {
	it("emits the Pi-supplied baseUrl when the user has no models.json override", async () => {
		// Simulate a built-in provider (`minimax-cn`) returned by Pi
		// with its canonical baseUrl, and the user has no models.json
		// override for it.
		const fakePi: FakePiClient = Object.assign(new FakePiClient(), {
			listAvailableModels: vi.fn(async () => [
				{
					provider: "minimax-cn",
					id: "MiniMax-M3",
					api: "anthropic-messages",
					hasCredential: false,
					isUsingOAuth: false,
					isCustom: false,
					isHidden: false,
					reasoning: true,
					input: ["text"],
					contextWindow: 204800,
					maxTokens: 131072,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					// The Pi-side Model always has a `baseUrl` for
					// built-in providers. The previous draft's
					// listAvailableModels projection dropped it.
					baseUrl: "https://api.minimaxi.com/anthropic",
				} as PiModel,
			]),
		});
		const svc = new LlmConfigService({
			agentDir: tmp,
			piClient: fakePi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
		});
		const snapshot = await svc.list();
		const minimax = snapshot.models.find((m) => m.provider === "minimax-cn");
		expect(minimax).toBeDefined();
		// The bug: baseUrl was always undefined for built-in providers
		// the user hadn't overridden in models.json, so the renderer
		// fell back to `https://minimax-cn.example.com/v1` and the
		// ping hit a non-existent host. Post-fix, baseUrl must be
		// Pi's canonical URL.
		expect(minimax?.baseUrl).toBe("https://api.minimaxi.com/anthropic");
	});

	it("ping uses the resolved baseUrl, not the example.com fallback", async () => {
		// Full end-to-end: plant the user's real key for `minimax-cn`,
		// configure a fake piClient that returns the built-in model
		// with its real baseUrl, and assert the fetch is dispatched
		// against the canonical URL with the right x-api-key header.
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ "minimax-cn": { type: "api_key", key: "sk-test-key" } }),
		);
		const fakePi: FakePiClient = Object.assign(new FakePiClient(), {
			listAvailableModels: vi.fn(async () => [
				{
					provider: "minimax-cn",
					id: "MiniMax-M3",
					api: "anthropic-messages",
					hasCredential: true,
					isUsingOAuth: false,
					isCustom: false,
					isHidden: false,
					reasoning: true,
					input: ["text"],
					contextWindow: 204800,
					maxTokens: 131072,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					baseUrl: "https://api.minimaxi.com/anthropic",
				} as PiModel,
			]),
		});
		const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
			// Echo the request back as a 200 so the test only asserts
			// on the probe SHAPE, not on a real network round trip.
			return new Response("{}", { status: 200 });
		});
		const svc = new LlmConfigService({
			agentDir: tmp,
			piClient: fakePi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: fetchSpy,
		});
		// Drive the ping path the same way the renderer does.
		const snapshot = await svc.list();
		const minimax = snapshot.models.find((m) => m.provider === "minimax-cn");
		expect(minimax?.baseUrl).toBe("https://api.minimaxi.com/anthropic");
		const result = await svc.ping({
			provider: minimax!.provider,
			api: minimax!.api,
			baseUrl: minimax!.baseUrl ?? "",
			modelId: minimax!.id,
		});
		// Pre-fix: the fetch was dispatched against
		// `https://minimax-cn.example.com/v1` (the renderer's
		// hardcoded fallback when model.baseUrl was undefined).
		// Post-fix: it must hit the canonical Pi baseUrl with
		// `/v1/messages` appended (per buildProbe's anthropic branch).
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [calledUrl, calledInit] = fetchSpy.mock.calls[0]!;
		expect(calledUrl).toBe("https://api.minimaxi.com/anthropic/v1/messages");
		const headers = (calledInit?.headers ?? {}) as Record<string, string>;
		expect(headers["x-api-key"]).toBe("sk-test-key");
		expect(headers["anthropic-version"]).toBe("2023-06-01");
		expect(result.ok).toBe(true);
	});

	it("models.json baseUrl override takes precedence over Pi's built-in", async () => {
		// The overlay order is: models.json.providers[X].baseUrl
		// (user override) → Pi's built-in baseUrl → undefined.
		// Verifies the user can still point a built-in provider at
		// their own gateway without us losing the fallback.
		const fakePi: FakePiClient = Object.assign(new FakePiClient(), {
			listAvailableModels: vi.fn(async () => [
				{
					provider: "minimax-cn",
					id: "MiniMax-M3",
					api: "anthropic-messages",
					hasCredential: false,
					isUsingOAuth: false,
					isCustom: false,
					isHidden: false,
					reasoning: true,
					input: ["text"],
					contextWindow: 204800,
					maxTokens: 131072,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					baseUrl: "https://api.minimaxi.com/anthropic",
				} as PiModel,
			]),
		});
		// User overrides the baseUrl to their own gateway.
		writeFileSync(
			join(tmp, "models.json"),
			JSON.stringify({
				providers: {
					"minimax-cn": {
						api: "anthropic-messages",
						baseUrl: "https://my-gateway.example.com/proxy",
						models: [],
					},
				},
			}),
		);
		const svc = new LlmConfigService({
			agentDir: tmp,
			piClient: fakePi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
		});
		const snapshot = await svc.list();
		const minimax = snapshot.models.find((m) => m.provider === "minimax-cn");
		// Override wins, not the built-in.
		expect(minimax?.baseUrl).toBe("https://my-gateway.example.com/proxy");
	});
});
