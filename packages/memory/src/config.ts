import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type MemoryTdaiConfig, parseConfig as parseTencentConfig } from "./tencent/config.ts";

export interface BoostMemoryConfig {
	dataDir: string;
	userId: string;
	backend: "local" | "tencent";
	recallLimit: number;
	maxContextChars: number;
	tencent: Record<string, unknown>;
}

export function resolveDefaultMemoryDataDir(agentDir?: string): string {
	return join(agentDir ?? join(homedir(), ".pi", "agent"), "memory");
}

export function loadMemoryConfig(env: NodeJS.ProcessEnv = process.env, agentDir?: string): BoostMemoryConfig {
	const backend = env.BOOSTME_MEMORY_BACKEND === "tencent" ? "tencent" : "local";
	const dataDir = resolve(env.BOOSTME_MEMORY_DIR ?? resolveDefaultMemoryDataDir(agentDir));
	const recallLimit = readPositiveInteger(env.BOOSTME_MEMORY_RECALL_LIMIT, 5);
	const maxContextChars = readPositiveInteger(env.BOOSTME_MEMORY_MAX_CONTEXT_CHARS, 4000);

	return {
		backend,
		dataDir,
		userId: env.BOOSTME_MEMORY_USER_ID?.trim() || "default_user",
		recallLimit,
		maxContextChars,
		tencent: readTencentConfig(env),
	};
}

/**
 * Translate Boost-me's env-driven config to upstream TdaiCore config.
 * Spec §4.3: BOOSTME_MEMORY_* env vars map to MemoryTdaiConfig fields.
 *
 * Strategy: start from upstream `parseConfig({})` defaults (covers ~30
 * fields with sensible values we don't want to duplicate), then overlay
 * the fields Boost-me users actually tune via env.
 */
export function toTdaiConfig(boostCfg: BoostMemoryConfig, env: NodeJS.ProcessEnv = process.env): MemoryTdaiConfig {
	const base = parseTencentConfig({});

	// Recall sizing — Boost-me's recallLimit + maxContextChars
	base.recall.maxResults = boostCfg.recallLimit;
	base.recall.maxTotalRecallChars = boostCfg.maxContextChars;

	// LLM (opt-in via env, default off — Pi provider facade is primary)
	const llmBaseUrl = env.BOOSTME_MEMORY_LLM_BASE_URL;
	base.llm.enabled = !!llmBaseUrl;
	if (llmBaseUrl) {
		base.llm.baseUrl = llmBaseUrl;
		base.llm.apiKey = env.BOOSTME_MEMORY_LLM_API_KEY ?? "";
		base.llm.model = env.BOOSTME_MEMORY_LLM_MODEL ?? "";
		base.llm.maxTokens = Number.parseInt(env.BOOSTME_MEMORY_LLM_MAX_TOKENS ?? "2048", 10);
		base.llm.timeoutMs = Number.parseInt(env.BOOSTME_MEMORY_LLM_TIMEOUT_MS ?? "120000", 10);
	}

	// Embedding (default off; enabled when provider + dim are set)
	const embeddingProvider = env.BOOSTME_MEMORY_EMBEDDING_PROVIDER ?? "none";
	const embeddingModel = env.BOOSTME_MEMORY_EMBEDDING_MODEL ?? "";
	const embeddingDimStr = env.BOOSTME_MEMORY_EMBEDDING_DIM ?? "0";
	const embeddingDim = Number.parseInt(embeddingDimStr, 10) || 0;
	base.embedding.provider = embeddingProvider;
	base.embedding.model = embeddingModel;
	base.embedding.dimensions = embeddingDim;
	base.embedding.enabled = embeddingProvider !== "none" && embeddingDim > 0;
	base.embedding.baseUrl = env.BOOSTME_MEMORY_EMBEDDING_BASE_URL ?? "";
	base.embedding.apiKey = env.BOOSTME_MEMORY_EMBEDDING_API_KEY ?? "";

	// Store backend: per spec A5, tencent flag does not enable VDB in this phase
	base.storeBackend = "sqlite";

	return base;
}

function readPositiveInteger(value: string | undefined, fallback: number): number {
	if (!value) {
		return fallback;
	}
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readTencentConfig(env: NodeJS.ProcessEnv): Record<string, unknown> {
	const config: Record<string, unknown> = {};
	if (env.TENCENTDB_VECTOR_URL) {
		config.storeBackend = "tcvdb";
		config.tcvdb = {
			url: env.TENCENTDB_VECTOR_URL,
			username: env.TENCENTDB_VECTOR_USERNAME ?? "root",
			apiKey: env.TENCENTDB_VECTOR_API_KEY ?? "",
			database: env.TENCENTDB_VECTOR_DATABASE ?? "",
			alias: env.TENCENTDB_VECTOR_ALIAS ?? "boost-me",
			embeddingModel: env.TENCENTDB_VECTOR_EMBEDDING_MODEL ?? "bge-large-zh",
		};
	}
	return config;
}

export interface PiLLMConfig {
	provider: string;
	modelId: string;
	apiKey?: string;
	maxTokens?: number;
	timeoutMs?: number;
}

/**
 * Build PiLLMRunner config from BOOSTME_MEMORY_LLM_* env vars.
 * Used by extension/register.ts when constructing the real PiLLMRunner.
 * Default provider=openai, modelId=gpt-4o-mini (per spec §4.3).
 */
export function loadPiLLMConfig(env: NodeJS.ProcessEnv = process.env): PiLLMConfig {
	const provider = env.BOOSTME_MEMORY_LLM_PROVIDER ?? "openai";
	const modelId = env.BOOSTME_MEMORY_LLM_MODEL ?? "gpt-4o-mini";
	const apiKey = env.BOOSTME_MEMORY_LLM_API_KEY?.trim() || undefined;
	const maxTokens = env.BOOSTME_MEMORY_LLM_MAX_TOKENS
		? Number.parseInt(env.BOOSTME_MEMORY_LLM_MAX_TOKENS, 10) || undefined
		: undefined;
	const timeoutMs = env.BOOSTME_MEMORY_LLM_TIMEOUT_MS
		? Number.parseInt(env.BOOSTME_MEMORY_LLM_TIMEOUT_MS, 10) || undefined
		: undefined;
	const result: PiLLMConfig = { provider, modelId };
	if (apiKey) result.apiKey = apiKey;
	if (maxTokens) result.maxTokens = maxTokens;
	if (timeoutMs) result.timeoutMs = timeoutMs;
	return result;
}
