import { homedir } from "node:os";
import { join, resolve } from "node:path";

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
