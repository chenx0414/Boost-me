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
