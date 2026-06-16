import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { MemoryLayer, MemoryRecord } from "../types.ts";

interface StoreFile {
	records: MemoryRecord[];
}

const STORE_FILE_NAME = "memory-records.json";
const EMPTY_STORE: StoreFile = { records: [] };

export class LocalMemoryStore {
	private readonly filePath: string;
	private readonly dataDir: string;

	constructor(dataDir: string) {
		this.dataDir = dataDir;
		this.filePath = join(dataDir, STORE_FILE_NAME);
	}

	async initialize(): Promise<void> {
		await mkdir(this.dataDir, { recursive: true });
		try {
			await readFile(this.filePath, "utf8");
		} catch {
			await this.writeStore(EMPTY_STORE);
		}
	}

	async append(record: MemoryRecord): Promise<MemoryRecord> {
		const store = await this.readStore();
		store.records.push(record);
		await this.writeStore(store);
		return record;
	}

	async all(layer?: MemoryLayer): Promise<MemoryRecord[]> {
		const store = await this.readStore();
		return layer ? store.records.filter((record) => record.layer === layer) : store.records;
	}

	async get(id: string): Promise<MemoryRecord | undefined> {
		const store = await this.readStore();
		return store.records.find((record) => record.id === id);
	}

	async remove(id: string): Promise<boolean> {
		const store = await this.readStore();
		const next = store.records.filter((record) => record.id !== id);
		if (next.length === store.records.length) {
			return false;
		}
		await this.writeStore({ records: next });
		return true;
	}

	async replace(records: MemoryRecord[]): Promise<void> {
		await this.writeStore({ records });
	}

	async deleteStore(): Promise<void> {
		await unlink(this.filePath);
	}

	private async readStore(): Promise<StoreFile> {
		try {
			const raw = await readFile(this.filePath, "utf8");
			const parsed = JSON.parse(raw) as Partial<StoreFile>;
			return { records: Array.isArray(parsed.records) ? parsed.records : [] };
		} catch {
			return { records: [] };
		}
	}

	private async writeStore(store: StoreFile): Promise<void> {
		await mkdir(this.dataDir, { recursive: true });
		const tmpPath = join(this.dataDir, `${basename(this.filePath)}.tmp`);
		await writeFile(tmpPath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
		await rename(tmpPath, this.filePath);
	}
}
