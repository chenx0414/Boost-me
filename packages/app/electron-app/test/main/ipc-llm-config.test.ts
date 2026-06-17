/**
 * IPC handlers for the LLM config panel (req-9).
 *
 * The 5 new channels (LlmConfigList / Ping / UpsertProvider /
 * DeleteProvider / ActivateModel) wire the LlmConfigService into the
 * renderer-facing API. Each handler short-circuits to an `err`
 * envelope when the service is not wired, mirroring the
 * `userSoul` pattern (legacy tests can still construct
 * `handleIpc({...})` without the new field).
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleIpc, type IpcMainLike } from "../../src/main/ipc";
import { LlmConfigService } from "../../src/main/llm-config-service";
import { IPC } from "../../src/shared/api";

function makeFakeIpc(): IpcMainLike & { handlers: Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown> } {
	const handlers = new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown>();
	return {
		handlers,
		handle(channel, listener) {
			handlers.set(channel, listener);
		},
	};
}

function makeFakeClient(): Parameters<typeof handleIpc>[0]["client"] {
	return {
		listSessions: vi.fn(async () => []),
		createSession: vi.fn(),
		openSession: vi.fn(),
		deleteSession: vi.fn(),
		renameSession: vi.fn(),
		getStatus: vi.fn(() => ({ provider: null, modelId: null, thinkingLevel: null, sessionId: null, sessionFile: null, hasCredential: false })),
		getHistory: vi.fn(),
		prompt: vi.fn(),
		abort: vi.fn(),
		onUpdate: vi.fn(() => () => undefined),
		reloadUserSoul: vi.fn(async () => null),
		listAvailableModels: vi.fn(async () => []),
		setActiveModel: vi.fn(async () => undefined),
		getActiveModelInfo: vi.fn(() => ({ provider: null, modelId: null, thinkingLevel: null })),
		reloadModelsJson: vi.fn(async () => undefined),
		dispose: vi.fn(),
	} as never;
}

function makeFakeStore(): Parameters<typeof handleIpc>[0]["store"] {
	return {
		list: vi.fn(async () => []),
		create: vi.fn(),
		setActive: vi.fn(),
		delete: vi.fn(),
		rename: vi.fn(),
		history: vi.fn(),
		send: vi.fn(),
		abort: vi.fn(),
		getActive: vi.fn(() => null),
		initialize: vi.fn(),
	} as never;
}

let ipc: ReturnType<typeof makeFakeIpc>;
let pi: ReturnType<typeof makeFakeClient>;
let store: ReturnType<typeof makeFakeStore>;
let tmp: string;
let service: LlmConfigService;

beforeEach(() => {
	ipc = makeFakeIpc();
	pi = makeFakeClient();
	store = makeFakeStore();
	tmp = mkdtempSync(join(tmpdir(), "boost-me-ipc-llm-"));
	writeFileSync(join(tmp, "auth.json"), JSON.stringify({ credentials: {} }));
	service = new LlmConfigService({
		homedir: tmp,
		piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
		fetchImpl: async () => new Response("{}", { status: 200 }),
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(tmp, { recursive: true, force: true });
});

describe("IPC LLM config handlers (req-9)", () => {
	it("LlmConfigList returns the service snapshot as an ok envelope", async () => {
		handleIpc({ store, client: pi, ipc, llmConfig: service });
		const handler = ipc.handlers.get(IPC.LlmConfigList);
		expect(handler).toBeDefined();
		const result = (await handler!(null)) as { ok: boolean };
		expect(result.ok).toBe(true);
		expect(pi.listAvailableModels).toHaveBeenCalled();
	});

	it("LlmConfigPing returns ok:true for a 200 probe response", async () => {
		// Plant a real key so the service does not short-circuit to
		// `missing_auth`; the P1 backlog #1 fix moved key resolution
		// server-side, so the handler no longer accepts `apiKey` from
		// the renderer.
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ credentials: { anthropic: { type: "api_key", key: "sk-x" } } }),
		);
		handleIpc({ store, client: pi, ipc, llmConfig: service });
		const handler = ipc.handlers.get(IPC.LlmConfigPing);
		const result = (await handler!(null, {
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "https://api.anthropic.com",
			modelId: "claude-sonnet-4-20250514",
		})) as { ok: boolean; data?: { ok: boolean; latencyMs?: number } };
		expect(result.ok).toBe(true);
		expect(result.data?.ok).toBe(true);
	});

	it("LlmConfigUpsertProvider wraps service exceptions in an err envelope", async () => {
		// Wire a real tmp dir so the service's atomic write succeeds,
		// then make reloadModelsJson throw so the service bubble is
		// non-ok (this is the path the IPC handler's try/catch must
		// surface as an err envelope).
		(pi as unknown as { reloadModelsJson: ReturnType<typeof vi.fn> }).reloadModelsJson = vi.fn(async () => {
			throw new Error("boom");
		});
		service = new LlmConfigService({
			homedir: tmp,
			piClient: pi as unknown as ConstructorParameters<typeof LlmConfigService>[0]["piClient"],
			fetchImpl: async () => new Response("{}", { status: 200 }),
		});
		handleIpc({ store, client: pi, ipc, llmConfig: service });
		const handler = ipc.handlers.get(IPC.LlmConfigUpsertProvider);
		const result = (await handler!(null, {
			name: "ollama",
			kind: "custom",
			api: "openai-completions",
			models: [{ id: "llama3.1" }],
		})) as { ok: boolean; error?: string };
		expect(result.ok).toBe(false);
		expect(result.error).toContain("boom");
	});

	it("LlmConfigDeleteProvider returns err envelope when the service is not wired", async () => {
		handleIpc({ store, client: pi, ipc });
		const handler = ipc.handlers.get(IPC.LlmConfigDeleteProvider);
		const result = (await handler!(null, "ollama")) as { ok: boolean; error?: string };
		expect(result.ok).toBe(false);
		expect(result.error).toContain("LlmConfigService");
	});

	it("LlmConfigActivateModel calls piClient.setActiveModel and returns the new active pair", async () => {
		handleIpc({ store, client: pi, ipc, llmConfig: service });
		const handler = ipc.handlers.get(IPC.LlmConfigActivateModel);
		const result = (await handler!(null, "anthropic", "claude-sonnet-4-20250514")) as {
			ok: boolean;
			data?: { activeProvider: string; activeModelId: string };
		};
		expect(pi.setActiveModel).toHaveBeenCalledWith("anthropic", "claude-sonnet-4-20250514");
		expect(result).toMatchObject({
			ok: true,
			data: { activeProvider: "anthropic", activeModelId: "claude-sonnet-4-20250514" },
		});
	});
});
