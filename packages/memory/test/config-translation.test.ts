import { describe, expect, it } from "vitest";
import { toTdaiConfig } from "../src/config.ts";

describe("toTdaiConfig", () => {
	it("translates BOOSTME_MEMORY_DATA_DIR to MemoryTdaiConfig shape", () => {
		const result = toTdaiConfig({
			dataDir: "/tmp/pi-memory",
			userId: "u1",
			backend: "local",
			recallLimit: 5,
			maxContextChars: 4000,
			tencent: {},
		});
		expect(result).toBeDefined();
	});

	it("maps BOOSTME_MEMORY_RECALL_LIMIT to recall.maxResults", () => {
		const result = toTdaiConfig({
			dataDir: "/tmp/x",
			userId: "u1",
			backend: "local",
			recallLimit: 10,
			maxContextChars: 4000,
			tencent: {},
		});
		expect(result.recall.maxResults).toBe(10);
	});

	it("maps BOOSTME_MEMORY_BACKEND=tencent to storeBackend=sqlite (placeholder for future VDB)", () => {
		const result = toTdaiConfig({
			dataDir: "/tmp/x",
			userId: "u1",
			backend: "tencent",
			recallLimit: 5,
			maxContextChars: 4000,
			tencent: {},
		});
		// Spec A5: we don't actually upload to Tencent VDB in this phase.
		// The runtime uses sqlite; the `tencent` flag is recorded in metadata.
		expect(result.storeBackend).toBe("sqlite");
	});

	it("includes LLM config when BOOSTME_MEMORY_LLM_* env is provided", () => {
		const result = toTdaiConfig(
			{
				dataDir: "/tmp/x",
				userId: "u1",
				backend: "local",
				recallLimit: 5,
				maxContextChars: 4000,
				tencent: {},
			},
			{
				BOOSTME_MEMORY_LLM_BASE_URL: "https://api.openai.com/v1",
				BOOSTME_MEMORY_LLM_API_KEY: "sk-test",
				BOOSTME_MEMORY_LLM_MODEL: "gpt-4o",
			},
		);
		expect(result.llm.enabled).toBe(true);
		expect(result.llm.baseUrl).toBe("https://api.openai.com/v1");
		expect(result.llm.model).toBe("gpt-4o");
	});

	it("disables LLM by default (uses Pi provider facade instead)", () => {
		const result = toTdaiConfig({
			dataDir: "/tmp/x",
			userId: "u1",
			backend: "local",
			recallLimit: 5,
			maxContextChars: 4000,
			tencent: {},
		});
		expect(result.llm.enabled).toBe(false);
	});

	it("maps BOOSTME_MEMORY_EMBEDDING_PROVIDER=openai to embedding.provider=openai", () => {
		const result = toTdaiConfig(
			{
				dataDir: "/tmp/x",
				userId: "u1",
				backend: "local",
				recallLimit: 5,
				maxContextChars: 4000,
				tencent: {},
			},
			{
				BOOSTME_MEMORY_EMBEDDING_PROVIDER: "openai",
				BOOSTME_MEMORY_EMBEDDING_MODEL: "text-embedding-3-small",
				BOOSTME_MEMORY_EMBEDDING_DIM: "1536",
			},
		);
		expect(result.embedding.provider).toBe("openai");
		expect(result.embedding.model).toBe("text-embedding-3-small");
		expect(result.embedding.dimensions).toBe(1536);
	});

	it("defaults embedding.provider to 'none' (keyword-only recall)", () => {
		const result = toTdaiConfig({
			dataDir: "/tmp/x",
			userId: "u1",
			backend: "local",
			recallLimit: 5,
			maxContextChars: 4000,
			tencent: {},
		});
		expect(result.embedding.provider).toBe("none");
	});
});

import { loadMemoryConfig, loadPiLLMConfig } from "../src/config.ts";

describe("loadPiLLMConfig", () => {
	it("returns default openai / gpt-4o-mini when no env set", () => {
		const result = loadPiLLMConfig({});
		expect(result.provider).toBe("openai");
		expect(result.modelId).toBe("gpt-4o-mini");
		expect(result.apiKey).toBeUndefined();
	});

	it("reads BOOSTME_MEMORY_LLM_PROVIDER env", () => {
		const result = loadPiLLMConfig({ BOOSTME_MEMORY_LLM_PROVIDER: "anthropic" });
		expect(result.provider).toBe("anthropic");
	});

	it("reads BOOSTME_MEMORY_LLM_MODEL env", () => {
		const result = loadPiLLMConfig({ BOOSTME_MEMORY_LLM_MODEL: "claude-sonnet-4-5" });
		expect(result.modelId).toBe("claude-sonnet-4-5");
	});

	it("reads BOOSTME_MEMORY_LLM_API_KEY env (trimmed)", () => {
		const result = loadPiLLMConfig({ BOOSTME_MEMORY_LLM_API_KEY: "  sk-test  " });
		expect(result.apiKey).toBe("sk-test");
	});

	it("ignores empty / whitespace-only API key", () => {
		const result = loadPiLLMConfig({ BOOSTME_MEMORY_LLM_API_KEY: "   " });
		expect(result.apiKey).toBeUndefined();
	});

	it("parses BOOSTME_MEMORY_LLM_MAX_TOKENS and TIMEOUT_MS as integers", () => {
		const result = loadPiLLMConfig({
			BOOSTME_MEMORY_LLM_MAX_TOKENS: "4096",
			BOOSTME_MEMORY_LLM_TIMEOUT_MS: "60000",
		});
		expect(result.maxTokens).toBe(4096);
		expect(result.timeoutMs).toBe(60000);
	});

	it("falls back to undefined for non-numeric MAX_TOKENS / TIMEOUT_MS", () => {
		const result = loadPiLLMConfig({
			BOOSTME_MEMORY_LLM_MAX_TOKENS: "abc",
			BOOSTME_MEMORY_LLM_TIMEOUT_MS: "xyz",
		});
		expect(result.maxTokens).toBeUndefined();
		expect(result.timeoutMs).toBeUndefined();
	});
});

describe("loadMemoryConfig (env mapping)", () => {
	it("defaults backend to local when BOOSTME_MEMORY_BACKEND is not tencent", () => {
		const result = loadMemoryConfig({});
		expect(result.backend).toBe("local");
	});

	it("sets backend=tencent when BOOSTME_MEMORY_BACKEND=tencent", () => {
		const result = loadMemoryConfig({ BOOSTME_MEMORY_BACKEND: "tencent" });
		expect(result.backend).toBe("tencent");
	});

	it("uses BOOSTME_MEMORY_DIR when set", () => {
		const result = loadMemoryConfig({ BOOSTME_MEMORY_DIR: "/custom/path" });
		expect(result.dataDir).toBe("/custom/path");
	});

	it("uses default user when BOOSTME_MEMORY_USER_ID is empty", () => {
		const result = loadMemoryConfig({ BOOSTME_MEMORY_USER_ID: "" });
		expect(result.userId).toBe("default_user");
	});

	it("falls back to default recallLimit when env is invalid", () => {
		const result = loadMemoryConfig({ BOOSTME_MEMORY_RECALL_LIMIT: "abc" });
		expect(result.recallLimit).toBe(5);
	});

	it("falls back to default maxContextChars when env is zero", () => {
		const result = loadMemoryConfig({ BOOSTME_MEMORY_MAX_CONTEXT_CHARS: "0" });
		expect(result.maxContextChars).toBe(4000);
	});

	it("reads TENCENTDB_VECTOR_URL into tencent config", () => {
		const result = loadMemoryConfig({
			TENCENTDB_VECTOR_URL: "https://example.com",
			TENCENTDB_VECTOR_DATABASE: "db1",
		});
		expect(result.tencent.storeBackend).toBe("tcvdb");
	});
});
