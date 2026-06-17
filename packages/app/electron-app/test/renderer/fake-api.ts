import type { BoostApi } from "../../src/preload/index";
import type { ApiResult, ChatMessage, ChatUpdateEvent, PiStatus, SessionId, SessionInfo, UserSoulReadResult } from "../../src/shared/api";

export interface FakeApiOptions {
	sessions?: SessionInfo[];
	history?: ChatMessage[];
	status?: PiStatus | null;
	userSoul?: {
		readResult?: ApiResult<UserSoulReadResult>;
		writeResult?: ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>;
		reloadResult?: ApiResult<{ hasUserContext: boolean; hasAgentSoul: boolean }>;
	};
}

export function createFakeApi(options: FakeApiOptions = {}): BoostApi & {
	_fired: {
		send: Array<{ id: SessionId; content: string }>;
		delete: SessionId[];
		create: (string | undefined)[];
		userSoulWrite: Array<{ userContextContent?: string; agentSoulContent?: string }>;
		userSoulReload: number;
	};
	_emit(event: ChatUpdateEvent): void;
} {
	const sessions = options.sessions ?? [];
	const history = options.history ?? [];
	const status = options.status ?? null;
	const fired = {
		send: [] as Array<{ id: SessionId; content: string }>,
		delete: [] as SessionId[],
		create: [] as (string | undefined)[],
		userSoulWrite: [] as Array<{ userContextContent?: string; agentSoulContent?: string }>,
		userSoulReload: 0,
	};
	const updateListeners = new Set<(e: ChatUpdateEvent) => void>();
	const userSoul = options.userSoul ?? {};

	const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
	const err = (e: string): ApiResult<never> => ({ ok: false, error: e });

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
	};
}

export function installFakeApi(options: FakeApiOptions = {}): BoostApi & {
	_fired: {
		send: Array<{ id: SessionId; content: string }>;
		delete: SessionId[];
		create: (string | undefined)[];
		userSoulWrite: Array<{ userContextContent?: string; agentSoulContent?: string }>;
		userSoulReload: number;
	};
	_emit(event: ChatUpdateEvent): void;
} {
	const api = createFakeApi(options);
	// Mutate the existing global window in-place to avoid clobbering
	// happy-dom's own globals (document, etc.). Setting `globalThis.window`
	// to a fresh object breaks `waitFor`'s default container resolution.
	(globalThis as unknown as { window: Window & { api: BoostApi } }).window.api = api;
	return api;
}
