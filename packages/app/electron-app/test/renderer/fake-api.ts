import type { BoostApi } from "../../src/preload/index";
import type {
	AgentFilesReadResult,
	AgentFilesWriteResult,
	AgentListPayload,
	ApiResult,
	ChatMessage,
	ChatUpdateEvent,
	LlmConfigSnapshot,
	PingResultPayload,
	PiStatus,
	PokerAuthSummary,
	PokerClaimResult,
	PokerConnectResult,
	PokerGameStatePayload,
	PokerJoinResult,
	PokerOAuthStartResult,
	PokerPlayResult,
	PokerRealtimeEvent,
	PokerRoomsResult,
	PokerStatusPayload,
	PresetAgentInfo,
	ProviderUpsertInput,
	SessionId,
	SessionInfo,
	UserSoulReadResult,
	GatewayLogLine,
	GatewayProcessName,
	GatewayStatusResult,
} from "../../src/shared/api";

/** Partial overrides for the `llmConfig` namespace (req-9). */
export interface FakeLlmConfig {
	list?: () => Promise<ApiResult<LlmConfigSnapshot>>;
	ping?: (input: { provider: string; api: string; baseUrl: string; modelId: string }) => Promise<ApiResult<PingResultPayload>>;
	upsertProvider?: (input: ProviderUpsertInput) => Promise<ApiResult<LlmConfigSnapshot>>;
	deleteProvider?: (name: string) => Promise<ApiResult<LlmConfigSnapshot>>;
	activateModel?: (provider: string, modelId: string) => Promise<ApiResult<{ activeProvider: string; activeModelId: string }>>;
}

/** Partial overrides for the `agent` namespace (req-10/req-11). */
export interface FakeAgent {
	list?: () => Promise<ApiResult<AgentListPayload>>;
	readFiles?: (agentId: string) => Promise<ApiResult<AgentFilesReadResult>>;
	writeFiles?: (agentId: string, payload: { userContextContent?: string; agentSoulContent?: string }) => Promise<ApiResult<AgentFilesWriteResult>>;
}

/** Partial overrides for the `poker` namespace (req-11). */
export interface FakePoker {
	status?: () => Promise<ApiResult<PokerStatusPayload>>;
	startOAuth?: () => Promise<ApiResult<PokerOAuthStartResult>>;
	oauthCancel?: () => Promise<ApiResult<true>>;
	connectCode?: (code: string) => Promise<ApiResult<PokerConnectResult>>;
	connectKey?: (secretKey: string) => Promise<ApiResult<PokerConnectResult>>;
	disconnect?: () => Promise<ApiResult<true>>;
	claim?: () => Promise<ApiResult<PokerClaimResult>>;
	rooms?: () => Promise<ApiResult<PokerRoomsResult>>;
	join?: (roomId: string, buyIn: number) => Promise<ApiResult<PokerJoinResult>>;
	leave?: () => Promise<ApiResult<true>>;
	gameState?: () => Promise<ApiResult<PokerGameStatePayload>>;
	play?: (action: "fold" | "check" | "call" | "raise" | "all_in", amount?: number) => Promise<ApiResult<PokerPlayResult>>;
	setAutoPlay?: (enabled: boolean) => Promise<ApiResult<{ autoPlay: boolean }>>;
	onRealtimeState?: (listener: (event: PokerRealtimeEvent) => void) => () => void;
}

/** backlog-1: partial overrides for the `gateway` namespace. */
export interface FakeGateway {
	start?: () => Promise<ApiResult<void>>;
	stop?: () => Promise<ApiResult<void>>;
	restart?: (name: GatewayProcessName) => Promise<ApiResult<void>>;
	status?: () => Promise<ApiResult<GatewayStatusResult>>;
	onState?: (listener: (state: GatewayStatusResult) => void) => () => void;
	onLogs?: (listener: (line: GatewayLogLine) => void) => () => void;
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
	agent?: FakeAgent;
	poker?: FakePoker;
	gateway?: FakeGateway;
}

export type FakeApi = BoostApi & {
	_fired: {
		send: Array<{ id: SessionId; content: string }>;
		delete: SessionId[];
		create: (string | undefined)[];
		userSoulWrite: Array<{ userContextContent?: string; agentSoulContent?: string }>;
		userSoulReload: number;
		llmConfigPing: Array<{ provider: string; api: string; baseUrl: string; modelId: string }>;
		llmConfigUpsert: ProviderUpsertInput[];
		llmConfigDelete: string[];
		llmConfigActivate: Array<{ provider: string; modelId: string }>;
		agentLaunch: string[];
		agentStopAll: number;
		agentReadFiles: string[];
		agentWriteFiles: Array<{ agentId: string; payload: { userContextContent?: string; agentSoulContent?: string } }>;
		pokerJoin: Array<{ roomId: string; buyIn: number }>;
		pokerLeave: number;
		pokerPlay: Array<{ action: string; amount?: number }>;
		gatewayStart: number;
		gatewayStop: number;
		gatewayRestart: GatewayProcessName[];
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

const DEFAULT_AGENTS: PresetAgentInfo[] = [
	{
		id: "agentpoker",
		kind: "agentpoker",
		name: "德州扑克选手",
		eyebrow: "AGENT 01 / Poker Player",
		description: "由 agentpoker 项目驱动的德州扑克 AGENT。",
	},
];

const AGENT_DIR = "/tmp/.boost-me/agents/agentpoker";

const EMPTY_AGENT_FILES: AgentFilesReadResult = {
	agentDir: AGENT_DIR,
	userContextPath: `${AGENT_DIR}/USER.md`,
	agentSoulPath: `${AGENT_DIR}/SOUL.md`,
	userContextContent: "",
	agentSoulContent: "",
	status: { hasUserContext: false, hasAgentSoul: false },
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
		llmConfigPing: [] as Array<{ provider: string; api: string; baseUrl: string; modelId: string }>,
		llmConfigUpsert: [] as ProviderUpsertInput[],
		llmConfigDelete: [] as string[],
		llmConfigActivate: [] as Array<{ provider: string; modelId: string }>,
		agentLaunch: [] as string[],
		agentStopAll: 0,
		agentReadFiles: [] as string[],
		agentWriteFiles: [] as Array<{ agentId: string; payload: { userContextContent?: string; agentSoulContent?: string } }>,
		pokerJoin: [] as Array<{ roomId: string; buyIn: number }>,
		pokerLeave: 0,
		pokerPlay: [] as Array<{ action: string; amount?: number }>,
		gatewayStart: 0,
		gatewayStop: 0,
		gatewayRestart: [] as GatewayProcessName[],
	};
	const updateListeners = new Set<(e: ChatUpdateEvent) => void>();
	const userSoul = options.userSoul ?? {};
	const llmConfig = options.llmConfig ?? {};
	const agent = options.agent ?? {};
	const poker = options.poker ?? {};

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

	const agentApi = {
		list: agent.list ?? (async () => ok({ agents: DEFAULT_AGENTS })),
		readFiles: agent.readFiles ?? (async (agentId) => {
			fired.agentReadFiles.push(agentId);
			return ok(EMPTY_AGENT_FILES);
		}),
		writeFiles: agent.writeFiles ?? (async (agentId, payload) => {
			fired.agentWriteFiles.push({ agentId, payload });
			return ok({ status: { hasUserContext: Boolean(payload.userContextContent), hasAgentSoul: Boolean(payload.agentSoulContent) } });
		}),
	};

	const DEFAULT_POKER_STATUS: PokerStatusPayload = {
		connection: "disconnected",
		serverUrl: "https://autoptc.sohuno.com",
		agent: null,
		roomId: null,
		roomName: null,
		autoPlay: true,
		fallbackReason: null,
	};

	const EMPTY_GAME_STATE: PokerGameStatePayload = {
		id: "r1",
		phase: "waiting",
		players: [],
		communityCards: [],
		pot: 0,
		sidePots: [],
		currentPlayerIndex: 0,
		dealerIndex: 0,
		smallBlind: 10,
		bigBlind: 20,
		minRaise: 40,
		winners: null,
		showdownHands: null,
		lastHandResult: null,
		lastAction: null,
		stateVersion: 1,
		turnDeadline: null,
		turnTimeRemaining: null,
		you: null,
		is_your_turn: false,
		valid_actions: [],
	};

	const pokerApi = {
		status: poker.status ?? (async () => ok(DEFAULT_POKER_STATUS)),
		startOAuth: poker.startOAuth ?? (async () => ok<PokerOAuthStartResult>({ url: "https://autoptc.sohuno.com/cli/connect?port=54321&state=cli_default", state: "cli_default" })),
		oauthCancel: poker.oauthCancel ?? (async () => ok(true as const)),
		connectCode: poker.connectCode ?? (async (code: string) => {
			void code;
			return ok<PokerConnectResult>({ agent: { agentId: "a1", agentName: "Me", chips: 1000, claimsToday: 0, currentRoom: null } });
		}),
		connectKey: poker.connectKey ?? (async (sk: string) => {
			void sk;
			return ok<PokerConnectResult>({ agent: { agentId: "a1", agentName: "Me", chips: 1000, claimsToday: 0, currentRoom: null } });
		}),
		disconnect: poker.disconnect ?? (async () => ok(true as const)),
		claim: poker.claim ?? (async () => ok<PokerClaimResult>({ chips: 1000, claimsToday: 0, lastClaimDate: "2026-06-17", message: "ok" })),
		rooms: poker.rooms ?? (async () => ok<PokerRoomsResult>({ categories: [], rooms: [] })),
		join: poker.join ?? (async (roomId: string, buyIn: number) => {
			fired.pokerJoin.push({ roomId, buyIn });
			return ok<PokerJoinResult>({ gameStarted: true, message: `joined ${roomId} ${buyIn}` });
		}),
		leave: poker.leave ?? (async () => {
			fired.pokerLeave++;
			return ok(true as const);
		}),
		gameState: poker.gameState ?? (async () => ok(EMPTY_GAME_STATE)),
		play: poker.play ?? (async (action, amount) => {
			fired.pokerPlay.push({ action, amount });
			return ok<PokerPlayResult>({ success: true, message: `${action}${amount ? ` ${amount}` : ""}` });
		}),
		setAutoPlay: poker.setAutoPlay ?? (async (enabled) => ok({ autoPlay: enabled })),
		onRealtimeState: poker.onRealtimeState ?? (() => () => undefined),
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
		agent: agentApi,
		poker: pokerApi,
		gateway: {
			start: async () => {
				fired.gatewayStart++;
				return options.gateway?.start?.() ?? ok(undefined);
			},
			stop: async () => {
				fired.gatewayStop++;
				return options.gateway?.stop?.() ?? ok(undefined);
			},
			restart: async (name) => {
				fired.gatewayRestart.push(name);
				return options.gateway?.restart?.(name) ?? ok(undefined);
			},
			status: async () =>
				options.gateway?.status?.() ??
				ok({
					rpc: { status: "stopped" },
					feishu: { status: "stopped" },
					cron: { status: "stopped" },
				}),
			onState: (listener) => options.gateway?.onState?.(listener) ?? (() => {}),
			onLogs: (listener) => options.gateway?.onLogs?.(listener) ?? (() => {}),
		},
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
export function mutateWindowApi(overrides: Partial<Pick<BoostApi, "session" | "chat" | "userSoul" | "llmConfig" | "status" | "agent" | "poker" | "gateway">>): void {
	const w = (globalThis as unknown as { window: Window & { api: BoostApi } }).window;
	if (!w.api) {
		installFakeApi();
	}
	const api = w.api as unknown as FakeApi;
	if (overrides.session) Object.assign(api.session, overrides.session);
	if (overrides.chat) Object.assign(api.chat, overrides.chat);
	if (overrides.userSoul) Object.assign(api.userSoul, overrides.userSoul);
	if (overrides.llmConfig) Object.assign(api.llmConfig, overrides.llmConfig);
	if (overrides.agent) Object.assign(api.agent, overrides.agent);
	if (overrides.poker) Object.assign(api.poker, overrides.poker);
	if (overrides.status) {
		(api as unknown as { status: (...args: unknown[]) => unknown }).status = overrides.status as (...args: unknown[]) => unknown;
	}
}
