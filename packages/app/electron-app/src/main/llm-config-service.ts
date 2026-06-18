/**
 * LlmConfigService — main-process owner of the LLM config editor
 * pipeline (req-9).
 *
 * Responsibilities:
 *   1. Read / write `~/.pi/agent/models.json` and the `api_key` field
 *      of `~/.pi/agent/auth.json` (OAuth entries are left untouched).
 *   2. Dispatch ping probes via an injected `fetchImpl` (Node 22
 *      global `fetch` is the default; tests inject a mock to assert
 *      the HTTP shape without a real round trip). 5s timeout.
 *   3. Trigger a Pi subprocess reload via the injected `piClient` so
 *      edits to `models.json` take effect immediately (no app restart).
 *
 * The service does NOT talk to the Pi subprocess directly — it goes
 * through the injected `PiClient`. The proc restart hook is the same
 * `reloadModelsJson` that lives on `PiRpcClient`; tests inject a
 * `vi.fn()` to assert the call without booting a real client.
 */

import { join } from "node:path";
import {
	BUILT_IN_PROVIDER_DISPLAY_NAMES,
	buildProbe,
	hideBuiltInProvider,
	mergeCustomProvider,
	modelsJsonPath,
	parseProbeResponse,
	readModelsJson,
	removeProvider,
	resolveApiKey,
	writeModelsJson,
} from "../shared/llm-config";
import { readAuthJson, setApiKey as setAuthApiKey } from "../shared/llm-config/auth-json";
import type {
	LlmConfigSnapshot,
	PingResultPayload,
	PiModel,
	ProviderUpsertInput,
} from "../shared/api";
import type { PingResult } from "../shared/llm-config";

/** Minimal subset of `fetch` the service needs. Lets tests inject a
 *  mock without pulling in a fetch stub library. */
export type FetchLike = (
	input: string,
	init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface LlmConfigServiceOptions {
	/**
	 * Absolute path to the Pi agent directory (typically
	 * `<homedir>/.pi/agent/` — see `shared/user-soul.ts`'s
	 * `resolveAgentDir`). The service reads `auth.json` and
	 * `models.json` directly under this directory, mirroring what
	 * vendored Pi's `getAgentDir()` returns. The bootstrap path
	 * (`main/index.ts`) passes `resolveAgentDir(homedir())` so the
	 * service sees the same dir Pi sees.
	 */
	agentDir: string;
	piClient: {
		listAvailableModels(): Promise<PiModel[]>;
		setActiveModel(provider: string, modelId: string): Promise<void>;
		getActiveModelInfo(): { provider: string | null; modelId: string | null; thinkingLevel: string | null };
		reloadModelsJson(): Promise<void>;
	};
	/** Defaults to the global `fetch`. Tests inject a mock. */
	fetchImpl?: FetchLike;
	/** Defaults to 5000ms. */
	pingTimeoutMs?: number;
}

export class LlmConfigService {
	private readonly agentDir: string;
	private readonly piClient: LlmConfigServiceOptions["piClient"];
	private readonly fetchImpl: FetchLike;
	private readonly pingTimeoutMs: number;

	constructor(options: LlmConfigServiceOptions) {
		this.agentDir = options.agentDir;
		this.piClient = options.piClient;
		this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init) as Promise<{ status: number; text(): Promise<string> }>);
		this.pingTimeoutMs = options.pingTimeoutMs ?? 5000;
	}

	/** Absolute path to `models.json` (lives at `<agentDir>/models.json`). */
	get modelsJsonPath(): string {
		return modelsJsonPath(this.agentDir);
	}

	/** Absolute path to `auth.json` (lives at `<agentDir>/auth.json`). */
	get authJsonPath(): string {
		return join(this.agentDir, "auth.json");
	}

	/**
	 * Read the current LLM config snapshot: the live model list from
	 * Pi + the cached active pair + the on-disk file paths. Used by
	 * the renderer's `LlmConfigView` on mount and after every mutation.
	 *
	 * Each model returned by the Pi subprocess has the four auth /
	 * custom / hidden flags defaulted to `false` (see
	 * `PiRpcClient.listAvailableModels`). We overlay the real values
	 * here by reading `auth.json` and `models.json` directly — the
	 * renderer must see the truth so the OAuth hint, the `自定义`
	 * badge, and the ping's `baseUrl` all light up correctly.
	 */
	async list(): Promise<LlmConfigSnapshot> {
		const [models, active, auth, modelsJson] = await Promise.all([
			this.piClient.listAvailableModels(),
			Promise.resolve(this.piClient.getActiveModelInfo()),
			Promise.resolve(readAuthJson(this.agentDir)),
			Promise.resolve(readModelsJson(this.agentDir) ?? { providers: {} }),
		]);
		const enriched = models.map((m) => {
			const cred = auth[m.provider];
			const inModelsJson = m.provider in modelsJson.providers;
			const modelsJsonEntry = modelsJson.providers[m.provider];
			return {
				...m,
				// Per-model baseUrl lives on the provider entry, not on
				// each model. Priority:
				//   1. `models.json.providers[<provider>].baseUrl` (user override)
				//   2. Pi's built-in baseUrl (projected from
				//      `listAvailableModels` and already on `m.baseUrl`)
				//   3. undefined — the renderer falls back to a
				//      hardcoded `<provider>.example.com/v1` guess,
				//      which is wrong for almost every built-in but
				//      harmless because the user will normally have
				//      overridden the provider in `models.json` or
				//      Pi will have supplied its own baseUrl.
				baseUrl: modelsJsonEntry?.baseUrl ?? m.baseUrl,
				hasCredential: Boolean(cred) || m.hasCredential,
				isUsingOAuth: cred?.type === "oauth",
				// "Custom" means the user added this provider to
				// models.json themselves. Built-in providers (anthropic,
				// openai, ...) get a `false` here.
				isCustom: inModelsJson,
				// A provider is "hidden" when the user has emptied its
				// model list — the entry stays in models.json so Pi's
				// registry still recognises the name, but no models are
				// exposed. (Pi itself does not surface hidden entries, so
				// the list() result will not contain them in normal use;
				// this branch is here as a defensive default.)
				isHidden: inModelsJson && (modelsJsonEntry?.models ?? []).length === 0,
			};
		});
		return {
			models: enriched,
			activeProvider: active.provider,
			activeModelId: active.modelId,
			modelsJsonPath: this.modelsJsonPath,
			authJsonPath: this.authJsonPath,
		};
	}

	/**
	 * Add or update a provider. Writes `models.json` (always) and
	 * `auth.json` (only when `apiKey` is provided — omitting it
	 * preserves any existing credential), then triggers the Pi
	 * subprocess reload so the new value is picked up on the next
	 * prompt. Returns the refreshed snapshot.
	 */
	async upsertProvider(input: ProviderUpsertInput): Promise<LlmConfigSnapshot> {
		const current = readModelsJson(this.agentDir) ?? { providers: {} };
		const providerEntry: Record<string, unknown> = {
			api: input.api ?? "openai-completions",
		};
		if (input.baseUrl) providerEntry.baseUrl = input.baseUrl;
		if (input.headers) providerEntry.headers = input.headers;
		providerEntry.models = (input.models ?? []).map((m) => ({
			id: m.id,
			name: m.name,
			reasoning: m.reasoning ?? false,
			input: m.input ?? ["text"],
			contextWindow: m.contextWindow ?? 128000,
			maxTokens: m.maxTokens ?? 16384,
			cost: m.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		}));
		const next = mergeCustomProvider(current, input.name, providerEntry as never);
		writeModelsJson(this.agentDir, next);

		// Only touch auth.json when the caller explicitly passed an
		// apiKey — omitting it must preserve the existing credential
		// (so editing a provider's baseUrl / model list alone does not
		// wipe the user's stored key).
		if (input.apiKey) {
			setAuthApiKey(this.agentDir, input.name, input.apiKey);
		}

		await this.piClient.reloadModelsJson();
		return this.list();
	}

	/**
	 * Delete a provider. Custom providers (those with a `baseUrl`
	 * entry in `models.json`) are removed entirely; built-in providers
	 * are "hidden" by setting `models: []` so the provider key stays
	 * in the file (Pi's registry still recognises the provider name)
	 * but no models are exposed.
	 */
	async deleteProvider(name: string): Promise<LlmConfigSnapshot> {
		const current = readModelsJson(this.agentDir) ?? { providers: {} };
		const entry = current.providers[name];
		// Disambiguate built-in vs custom via the display-name map.
		// A built-in provider is one Pi already ships with (the user
		// can only hide it by emptying the models list, never fully
		// delete — the provider key must stay for Pi's registry to
		// recognise it). A custom provider is anything outside the
		// built-in set: those can be removed entirely.
		const isBuiltIn = name in BUILT_IN_PROVIDER_DISPLAY_NAMES;
		const next = isBuiltIn ? hideBuiltInProvider(current, name) : removeProvider(current, name);
		// Preserve the no-op semantics: if the entry is absent, neither
		// helper changes the model list. The reload still fires so the
		// renderer can re-fetch the (unchanged) snapshot.
		void entry;
		writeModelsJson(this.agentDir, next);
		await this.piClient.reloadModelsJson();
		return this.list();
	}

	/**
	 * Switch the active model. Wraps `piClient.setActiveModel` and
	 * returns the new active pair. The Pi subprocess mutates its
	 * in-memory session state and the next `prompt` goes to the new
	 * model.
	 */
	async activateModel(provider: string, modelId: string): Promise<{ activeProvider: string; activeModelId: string }> {
		await this.piClient.setActiveModel(provider, modelId);
		return { activeProvider: provider, activeModelId: modelId };
	}

	/**
	 * Expose the live active-model triple from the underlying
	 * `piClient` so callers outside this service (e.g.
	 * `PokerService`'s LLM-driven decide path) can read the
	 * currently-selected provider + modelId without touching the Pi
	 * RPC client directly. Returns `provider: null` when no model
	 * has been activated yet.
	 */
	getActiveModelInfo(): { provider: string | null; modelId: string | null; thinkingLevel: string | null } {
		return this.piClient.getActiveModelInfo();
	}

	/**
	 * Absolute path to the Pi agent dir (typically
	 * `<homedir>/.pi/agent`). The poker-llm module uses this to
	 * read the API key from `auth.json` / `models.json` directly
	 * (see `poker-llm.ts > resolvePokerApiKey`), matching the same
	 * priority order this service's `ping` uses. Returning the
	 * raw path keeps `poker-llm.ts` decoupled from this service —
	 * the only thing it depends on is `getActiveModelInfo`.
	 */
	getAgentDir(): string {
		return this.agentDir;
	}

	/**
	 * Issue a real HTTP ping to the model endpoint and classify the
	 * response. The API key is **resolved server-side** from
	 * `auth.json` (api_key type) or `models.json.providers[provider].apiKey`
	 * (fallback); OAuth entries are deliberately not used as a key
	 * (the OAuth hint UI handles those). No key on disk → short-
	 * circuit to `kind: "missing_auth"` without firing any request.
	 * AbortError (from the 5s `setTimeout` cancellation) maps to
	 * `kind: "timeout"`. Everything else funnels through
	 * `parseProbeResponse` for status-code-to-kind mapping.
	 */
	async ping(input: {
		provider: string;
		api: string;
		baseUrl: string;
		modelId: string;
	}): Promise<PingResultPayload> {
		const modelsJson = readModelsJson(this.agentDir) ?? { providers: {} };
		const apiKey = resolveApiKey(this.agentDir, input.provider, modelsJson);
		if (!apiKey) {
			return { ok: false, kind: "missing_auth", message: "未配置 API key", latencyMs: 0 };
		}
		const probe = buildProbe(input, apiKey);
		const start = Date.now();
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), this.pingTimeoutMs);
		try {
			const res = await this.fetchImpl(probe.url, {
				method: probe.method,
				headers: probe.headers,
				body: probe.body,
				signal: controller.signal,
			});
			const text = await res.text();
			let body: unknown = null;
			try {
				body = JSON.parse(text);
			} catch {
				body = text;
			}
			const latencyMs = Date.now() - start;
			const result: PingResult = parseProbeResponse(res.status, body, latencyMs);
			return result;
		} catch (error) {
			const latencyMs = Date.now() - start;
			if (error instanceof DOMException && error.name === "AbortError") {
				return { ok: false, kind: "timeout", message: "请求超时", latencyMs };
			}
			return { ok: false, kind: "network", message: error instanceof Error ? error.message : String(error), latencyMs };
		} finally {
			clearTimeout(timer);
		}
	}
}
