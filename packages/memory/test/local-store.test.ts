import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalMemoryStore, MemoryStoreCorruptedError } from "../src/core/local-store.ts";

let dataDir = "";

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "pi-memory-store-"));
});

afterEach(async () => {
	await rm(dataDir, { recursive: true, force: true });
});

function makeRecord(id: string, layer: "L0" | "L1" | "L2" | "L3" = "L1") {
	return {
		id,
		layer,
		content: `content of ${id}`,
		tags: [],
		sessionKey: "k",
		createdAt: 1,
		metadata: {},
	};
}

describe("LocalMemoryStore", () => {
	it("returns the existing record when appending a duplicate id", async () => {
		const store = new LocalMemoryStore(dataDir);
		await store.initialize();

		const first = await store.append(makeRecord("l1_dup"));
		const second = await store.append(makeRecord("l1_dup"));

		expect(second).toEqual(first);
		expect(await store.all()).toHaveLength(1);
	});

	it("serializes concurrent appends so no record is lost", async () => {
		const store = new LocalMemoryStore(dataDir);
		await store.initialize();

		const records = Array.from({ length: 25 }, (_, i) => makeRecord(`l1_${i.toString().padStart(2, "0")}`));
		await Promise.all(records.map((record) => store.append(record)));

		const all = await store.all();
		expect(all).toHaveLength(25);
		const ids = new Set(all.map((record) => record.id));
		expect(ids.size).toBe(25);
	});

	it("serializes concurrent append and remove operations", async () => {
		const store = new LocalMemoryStore(dataDir);
		await store.initialize();
		const initial = Array.from({ length: 10 }, (_, i) => makeRecord(`l1_${i.toString().padStart(2, "0")}`));
		await Promise.all(initial.map((record) => store.append(record)));

		await Promise.all([store.remove(initial[0]?.id ?? ""), store.append(makeRecord("l1_new"))]);

		const all = await store.all();
		expect(all).toHaveLength(10);
		expect(all.find((r) => r.id === "l1_new")).toBeDefined();
		expect(all.find((r) => r.id === initial[0]?.id)).toBeUndefined();
	});

	it("throws MemoryStoreCorruptedError when the store file is invalid JSON", async () => {
		const store = new LocalMemoryStore(dataDir);
		await store.initialize();
		await writeFile(join(dataDir, "memory-records.json"), "not json", "utf8");

		await expect(store.all()).rejects.toBeInstanceOf(MemoryStoreCorruptedError);
	});

	it("initializes a missing store as an empty store", async () => {
		const store = new LocalMemoryStore(dataDir);
		await store.initialize();

		expect(await store.all()).toEqual([]);
	});

	it("deleteStore is idempotent and does not throw on missing file", async () => {
		const store = new LocalMemoryStore(dataDir);
		await store.initialize();

		await expect(store.deleteStore()).resolves.toBeUndefined();
		await expect(store.deleteStore()).resolves.toBeUndefined();
	});
});
