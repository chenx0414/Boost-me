import type { BoostApi } from "../../src/preload/index";
import type {
	ApiResult,
	ChatMessage,
	ChatUpdateEvent,
	LlmConfigSnapshot,
	PingResultPayload,
	PiStatus,
	ProviderUpsertInput,
	SessionId,
	SessionInfo,
	UserSoulReadResult,
} from "../../src/shared/api";

/** Partial overrides for the `llmConfig` namespace (req-9). */
export interface FakeLlmConfig {
	list?: () => Promise<ApiResult<LlmConfigSnapshot>>;
	ping?: (input: { provider: string; api: string; baseUrl: string; modelId: string; apiKey?: string }) => Promise<ApiResult<PingResultPayload>>;
	upsertProvider?: (input: ProviderUpsertInput) => Promise<ApiResult<LlmConfigSnapshot>>;
	deleteProvider?: (name: string) => Promise<ApiResult<LlmConfigSnapshot>>;
	activateModel?: (provider: string, modelId: string) => Promise<ApiResult<{ activeProvider: string; activeModelId: string }>>;
}

export interface FakeApiOptions {
	sessions?: SessionInfo[];
	history?: ChatMessage[];
	status?: PiStatus | null;
	userSoul?: {
		readResult?: ApiResult<UserSoulReadResult>;
		writeResult?: ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>;
		reloadResult?: ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>;
	};
	llmConfig?: FakeLlmConfig;
}

export type FakeApi = BoostApi & {
	_fired: {
		send: Array<{ id: SessionId; content: string }>;
		delete: SessionId[];
		create: (string | undefined)[];
		userSoulWrite: Array<{ userContextContent?: string; agentSoulContent?: string }>;
		userSoulReload: number;
		llmConfigPing: Array<{ provider: string; api: string; baseUrl: string; modelId: string; apiKey?: string }>;
		llmConfigUpsert: ProviderUpsertInput[];
		llmConfigDelete: string[];
		llmConfigActivate: Array<{ provider: string; modelId: string }>;
	};
	_emit(event: ChatUpdateEvent): void;
};

const EMPTY_SNAPSHOT: LlmConfigSnapshot = {
	models: [],
	activeProvider: null,
	activeModelId: null,
	modelsJsonPath: "/tmp/.pi/agent/models.json",
	authJsonPath: "/tmp/.pi/agent/auth.json",
};

export function createFakeApi(options: FakeApiOptions = {}): FakeApi {
	const sessions = options.sessions ?? [];
	const history = options.history ?? [];
	const status = options.status ?? null;
	const fired = {
		send: [] as Array<{ id: SessionId; content: string }>,
		delete: [] as SessionId[],
		create: [] as (string | undefined)[],
		userSoulWrite: [] as Array<{ userContextContent?: string; agentSoulContent?: string }>,
		userSoulReload: 0,
		llmConfigPing: [] as Array<{ provider: string; api: string; baseUrl: string; modelId: string; apiKey?: string }>,
		llmConfigUpsert: [] as ProviderUpsertInput[],
		llmConfigDelete: [] as string[],
		llmConfigActivate: [] as Array<{ provider: string; modelId: string }>,
	};
	const updateListeners = new Set<(e: ChatUpdateEvent) => void>();
	const userSoul = options.userSoul ?? {};
	const llmConfig = options.llmConfig ?? {};

	const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
	const err = (e: string): ApiResult<never> => ({ ok: false, error: e });

	const llmConfigApi = {
		list: llmConfig.list ?? (async () => ok(EMPTY_SNAPSHOT)),
		ping: llmConfig.ping ?? (async (input) => {
			fired.llmConfigPing.push(input);
			return ok<PingResultPayload>({ ok: true, latencyMs: 0 });
		}),
		upsertProvider: llmConfig.upsertProvider ?? (async (input) => {
			fired.llmConfigUpsert.push(input);
			return ok(EMPTY_SNAPSHOT);
		}),
		deleteProvider: llmConfig.deleteProvider ?? (async (name) => {
			fired.llmConfigDelete.push(name);
			return ok(EMPTY_SNAPSHOT);
		}),
		activateModel: llmConfig.activateModel ?? (async (provider, modelId) => {
			fired.llmConfigActivate.push({ provider, modelId });
			return ok({ activeProvider: provider, activeModelId: modelId });
		}),
	};

	return {
		_fired: fired,
		_emit(event) {
			for (const l of updateListeners) l(event);
		},
		session: {
			list: async () => ok(sessions),
			create: async (name) => {
				fired.create.push(name);
				const created: SessionInfo = {
					id: `s${sessions.length + 1}`,
					name: name ?? "New chat",
					cwd: "/test",
					createdAt: 0,
					modifiedAt: 0,
					messageCount: 0,
					firstMessage: "",
				};
				sessions.push(created);
				return ok(created);
			},
			open: async (id) => {
				const s = sessions.find((x) => x.id === id);
				return s ? ok(s) : err("not found");
			},
			delete: async (id) => {
				fired.delete.push(id);
				const idx = sessions.findIndex((x) => x.id === id);
				if (idx >= 0) sessions.splice(idx, 1);
				return ok(true as const);
			},
			rename: async (id, name) => {
				const s = sessions.find((x) => x.id === id);
				if (!s) return err("not found");
				s.name = name;
				return ok(s);
			},
		},
		chat: {
			history: async (_id) => ok(history),
			send: async (id, content) => {
				fired.send.push({ id, content });
				return ok(true as const);
			},
			abort: async (_id) => ok(true as const),
			onUpdate: (listener) => {
				updateListeners.add(listener);
				return () => {
					updateListeners.delete(listener);
				};
			},
		},
		status: async () => (status ? ok(status) : ok({ provider: null, modelId: null, thinkingLevel: null, sessionId: null, sessionFile: null, hasCredential: false })),
		userSoul: {
			read: async () => userSoul.readResult ?? ok({
				userContextPath: "/p/USER.md",
				userContextContent: "hello user",
				agentSoulPath: "/p/SOUL.md",
				agentSoulContent: "hello soul",
				userSoulStatus: { hasUserContext: true, hasAgentSoul: true },
			}),
			write: async (payload) => {
				fired.userSoulWrite.push(payload);
				return userSoul.writeResult ?? ok({ hasUserContext: true, hasAgentSoul: true });
			},
			reload: async () => {
				fired.userSoulReload++;
				return userSoul.reloadResult ?? ok({ hasUserContext: true, hasAgentSoul: true });
			},
		},
		llmConfig: llmConfigApi,
	};
}

export function installFakeApi(options: FakeApiOptions = {}): FakeApi {
	const api = createFakeApi(options);
	// Mutate the existing global window in-place to avoid clobbering
	// happy-dom's own globals (document, etc.). Setting `globalThis.window`
	// to a fresh object breaks `waitFor`'s default container resolution.
	(globalThis as unknown as { window: Window & { api: BoostApi } }).window.api = api;
	return api;
}

/**
 * Mutate sub-keys of the existing `window.api` in-place — handy for tests
 * that need to override a single namespace (e.g. `llmConfig.list`) while
 * keeping the rest of the fake API from `installFakeApi`. Re-assigning
 * the whole `window.api` would clobber happy-dom's container reference.
 */
export function mutateWindowApi(overrides: Partial<Pick<BoostApi, "session" | "chat" | "userSoul" | "llmConfig" | "status">>): void {
	const w = (globalThis as unknown as { window: Window & { api: BoostApi } }).window;
	if (!w.api) {
		installFakeApi();
	}
	const api = w.api as unknown as FakeApi;
	if (overrides.session) Object.assign(api.session, overrides.session);
	if (overrides.chat) Object.assign(api.chat, overrides.chat);
	if (overrides.userSoul) Object.assign(api.userSoul, overrides.userSoul);
	if (overrides.llmConfig) Object.assign(api.llmConfig, overrides.llmConfig);
	if (overrides.status) {
		(api as unknown as { status: (...args: unknown[]) => unknown }).status = overrides.status as (...args: unknown[]) => unknown;
	}
}