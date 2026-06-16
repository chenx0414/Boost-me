import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMemoryConfig, resolveDefaultMemoryDataDir } from "../src/config.ts";
import { LocalMemoryStore } from "../src/core/local-store.ts";
import { DefaultMemoryRuntimeFactory } from "../src/core/runtime-factory.ts";
import { getSessionId, type MemorySessionSource, mapSessionToMemoryKey } from "../src/core/session-mapper.ts";

let dataDir = "";

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "pi-memory-config-"));
});

afterEach(async () => {
	await rm(dataDir, { recursive: true, force: true });
});

describe("memory config and runtime helpers", () => {
	it("loads local defaults and normalizes numeric env values", () => {
		const config = loadMemoryConfig(
			{
				BOOSTME_MEMORY_DIR: dataDir,
				BOOSTME_MEMORY_RECALL_LIMIT: "7",
				BOOSTME_MEMORY_MAX_CONTEXT_CHARS: "12",
				BOOSTME_MEMORY_USER_ID: "alice",
			},
			"/agent",
		);

		expect(config).toMatchObject({
			backend: "local",
			dataDir,
			recallLimit: 7,
			maxContextChars: 12,
			userId: "alice",
		});
		expect(resolveDefaultMemoryDataDir("/agent")).toBe(join("/agent", "memory"));
	});

	it("falls back for invalid numeric env and blank user id", () => {
		const config = loadMemoryConfig({
			BOOSTME_MEMORY_DIR: dataDir,
			BOOSTME_MEMORY_RECALL_LIMIT: "bad",
			BOOSTME_MEMORY_MAX_CONTEXT_CHARS: "-1",
			BOOSTME_MEMORY_USER_ID: " ",
		});

		expect(config.recallLimit).toBe(5);
		expect(config.maxContextChars).toBe(4000);
		expect(config.userId).toBe("default_user");
		expect(config.tencent).toEqual({});
	});

	it("loads TencentDB env into compatibility config", () => {
		const config = loadMemoryConfig({
			BOOSTME_MEMORY_BACKEND: "tencent",
			BOOSTME_MEMORY_DIR: dataDir,
			TENCENTDB_VECTOR_URL: "https://tcvdb.example",
			TENCENTDB_VECTOR_API_KEY: "secret",
			TENCENTDB_VECTOR_DATABASE: "boost",
		});

		expect(config.backend).toBe("tencent");
		expect(config.tencent).toMatchObject({
			storeBackend: "tcvdb",
			tcvdb: {
				url: "https://tcvdb.example",
				apiKey: "secret",
				database: "boost",
			},
		});
	});

	it("maps Pi session files to stable memory keys", () => {
		const manager = {
			getSessionFile: () => join(dataDir, "sessions", "demo.jsonl"),
			getSessionId: () => "session-id",
		} satisfies MemorySessionSource;

		expect(mapSessionToMemoryKey(manager, dataDir)).toMatch(/^pi_[a-f0-9]{16}$/);
		expect(getSessionId(manager)).toBe("session-id");
	});

	it("maps in-memory Pi sessions by session id", () => {
		const manager = {
			getSessionFile: () => undefined,
			getSessionId: () => "memory-only-session",
		} satisfies MemorySessionSource;

		expect(mapSessionToMemoryKey(manager, dataDir)).toMatch(/^pi_[a-f0-9]{16}$/);
	});

	it("falls back to session id when session file lives outside cwd", () => {
		const outsideCwd = join(dataDir, "..", "external-session.jsonl");
		const manager = {
			getSessionFile: () => outsideCwd,
			getSessionId: () => "stable-fallback",
		} satisfies MemorySessionSource;

		const idOnlyManager = {
			getSessionFile: () => undefined,
			getSessionId: () => "stable-fallback",
		} satisfies MemorySessionSource;

		expect(mapSessionToMemoryKey(manager, dataDir)).toBe(mapSessionToMemoryKey(idOnlyManager, dataDir));
	});

	it("creates a LocalMemoryRuntime even when backend=tencent (spec A5: shim removed)", () => {
		const config = loadMemoryConfig({
			BOOSTME_MEMORY_BACKEND: "tencent",
			BOOSTME_MEMORY_DIR: dataDir,
		});
		const runtime = new DefaultMemoryRuntimeFactory(config).create({
			userId: "test",
			sessionId: "session",
			sessionKey: "key",
			workspaceDir: dataDir,
			dataDir,
		});

		// Spec A5: the Tencent-compatible shim was removed. Both 'local' and
		// 'tencent' backends go through LocalMemoryRuntime now; the TdaiCore
		// integration lives in TdaiCoreRuntime (Phase 4) and is invoked
		// independently by the Pi extension.
		expect(runtime.constructor.name).toBe("LocalMemoryRuntime");
	});

	it("reports corrupted store files instead of silently dropping records", async () => {
		const store = new LocalMemoryStore(dataDir);
		await store.initialize();
		await writeFile(join(dataDir, "memory-records.json"), "{", "utf8");

		await expect(store.all()).rejects.toMatchObject({ name: "MemoryStoreCorruptedError" });
		await store.deleteStore();
		await expect(store.all()).resolves.toEqual([]);
	});
});
