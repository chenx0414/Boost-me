// @ts-nocheck
// VENDORED FROM @tencentdb-agent-memory/memory-tencentdb@0.3.6 — DO NOT EDIT
/**
 * TDAI Core — barrel re-export for core types and service facade.
 *
 * This module exports ONLY the host-neutral interfaces and the TdaiCore facade.
 * Host-specific adapters live in `../adapters/`.
 */

export type { TdaiCoreOptions } from "./tdai-core.js";

// TdaiCore service facade
export { TdaiCore } from "./tdai-core.js";
// Types & interfaces
export type {
	CaptureResult,
	CompletedTurn,
	ConversationSearchParams,
	HostAdapter,
	LLMRunner,
	LLMRunnerCreateOptions,
	LLMRunnerFactory,
	LLMRunParams,
	Logger,
	MemorySearchParams,
	RecallResult,
	RuntimeContext,
} from "./types.js";
