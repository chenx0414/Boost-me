import type { PiHostAdapter } from "../pi/host-adapter.ts";
import type { MemoryTdaiConfig } from "../tencent/config.ts";
import { TdaiCore } from "../tencent/core/tdai-core.ts";
import type {
	CaptureResult,
	CompletedTurn,
	ConversationSearchParams,
	LLMRunnerFactory,
	RecallResult,
	MemorySearchParams as TdaiMemorySearchParams,
} from "../tencent/core/types.ts";
import type {
	MemoryCaptureResult,
	MemoryCaptureTurn,
	MemoryRecallResult,
	MemorySearchResult,
	MemoryVerifyResult,
	MemorySearchParams as PiMemorySearchParams,
} from "../types.ts";

export interface TdaiCoreRuntimeOptions {
	context: import("../types.ts").MemoryRuntimeContext;
	hostAdapter: PiHostAdapter;
	llmFactory: LLMRunnerFactory;
	config: MemoryTdaiConfig;
}

/**
 * TdaiCoreRuntime — thin Pi-friendly wrapper around the vendored TdaiCore.
 *
 * This is the unified entry point used by both the Pi extension and the CLI
 * (Phase 5+). It exposes:
 * - capture / recall / search / searchConversations / verify — direct TdaiCore
 *   delegation, with Pi-facing types (MemoryCaptureResult etc) so callers
 *   don't have to know about the TdaiCore.* types
 *
 * Out of scope for Phase 4: per-tool surface (memory_list_l0, memory_get_l1,
 * etc) — that lands in Phase 6 via a MemoryToolRegistry on top of this
 * runtime. Phase 4 keeps the public surface minimal to ease testing.
 */
export class TdaiCoreRuntime {
	private readonly core: TdaiCore;
	private readonly context: import("../types.ts").MemoryRuntimeContext;
	private initialized = false;
	private destroyed = false;

	constructor(opts: TdaiCoreRuntimeOptions) {
		this.context = opts.context;
		this.core = new TdaiCore({
			hostAdapter: opts.hostAdapter,
			config: opts.config,
		});
	}

	async initialize(): Promise<void> {
		if (this.initialized) return;
		await this.core.initialize();
		this.initialized = true;
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		this.destroyed = true;
		try {
			await this.core.destroy();
		} catch (err) {
			// best-effort: log and swallow so destroy() is truly idempotent
			console.warn(`[tdai-runtime] core.destroy() failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	async captureTurn(turn: MemoryCaptureTurn): Promise<MemoryCaptureResult> {
		const tdaiTurn: CompletedTurn = {
			messages: turn.messages,
			sessionKey: turn.sessionKey,
			sessionId: turn.sessionId,
			userText: turn.userText,
			assistantText: turn.assistantText,
			// originalUserMessageCount omitted so l0-recorder falls back to
			// timestamp-based filter; Pi doesn't track this counter today.
			startedAt: turn.startedAt ?? Date.now(),
		};
		const result: CaptureResult = await this.core.handleTurnCommitted(tdaiTurn);
		return {
			l0RecordedCount: result.l0RecordedCount ?? 0,
			schedulerNotified: result.schedulerNotified ?? false,
			l0VectorsWritten: result.l0VectorsWritten ?? 0,
		};
	}

	async recall(params: { userText: string; sessionKey?: string }): Promise<MemoryRecallResult> {
		const sessionKey = params.sessionKey ?? this.context.sessionKey;
		const result: RecallResult = await this.core.handleBeforeRecall(params.userText, sessionKey);
		return {
			prependContext: result.prependContext,
			appendSystemContext: result.appendSystemContext,
		};
	}

	async search(params: PiMemorySearchParams): Promise<MemorySearchResult> {
		const tdaiParams: TdaiMemorySearchParams = {
			query: params.query,
			limit: params.limit,
		};
		const result = await this.core.searchMemories(tdaiParams);
		return {
			text: result.text,
			total: result.total,
			results: [],
			strategy: result.strategy === "tencent" ? "tencent" : "local",
		};
	}

	async searchConversations(params: ConversationSearchParams): Promise<{ text: string; total: number }> {
		return this.core.searchConversations(params);
	}

	async verify(): Promise<MemoryVerifyResult> {
		// TdaiCore does not expose a `verify()` method; we check that initialize
		// succeeded and that the scheduler is started. Layer counts come from
		// store / pipeline metrics (left to follow-up; for now report 0).
		const schedulerStarted = this.core.isSchedulerStarted();
		const vectorStore = this.core.getVectorStore();
		return {
			ok: this.initialized,
			backend: "tencent",
			dataDir: this.context.dataDir,
			layers: { L0: 0, L1: 0, L2: 0, L3: 0 },
			warnings: [
				...(!schedulerStarted ? ["TdaiCore scheduler not started"] : []),
				...(!vectorStore ? ["TdaiCore vector store failed to initialize; running in degraded mode"] : []),
			],
		};
	}
}
