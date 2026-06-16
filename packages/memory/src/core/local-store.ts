import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { MemoryLayer, MemoryRecord } from "../types.ts";

interface StoreFile {
	records: MemoryRecord[];
}

const STORE_FILE_NAME = "memory-records.json";
const EMPTY_STORE: StoreFile = { records: [] };

/**
 * Custom error thrown when the on-disk store file exists but cannot be parsed.
 * Used to distinguish a missing file (expected on first run) from corruption or
 * partial writes, so callers can recover without silently destroying records.
 */
export class MemoryStoreCorruptedError extends Error {
	readonly filePath: string;
	readonly cause: unknown;

	constructor(filePath: string, cause: unknown) {
		super(`Memory store at ${filePath} is corrupted: ${String(cause)}`);
		this.name = "MemoryStoreCorruptedError";
		this.filePath = filePath;
		this.cause = cause;
	}
}

export class LocalMemoryStore {
	private readonly filePath: string;
	private readonly dataDir: string;
	private writeChain: Promise<void> = Promise.resolve();

	constructor(dataDir: string) {
		this.dataDir = dataDir;
		this.filePath = join(dataDir, STORE_FILE_NAME);
	}

	async initialize(): Promise<void> {
		await mkdir(this.dataDir, { recursive: true });
		try {
			await readFile(this.filePath, "utf8");
		} catch (error) {
			if (isMissingFileError(error)) {
				await this.writeStore(EMPTY_STORE);
				return;
			}
			throw new MemoryStoreCorruptedError(this.filePath, error);
		}
	}

	async append(record: MemoryRecord): Promise<MemoryRecord> {
		return this.runExclusive(async () => {
			const store = await this.readStore();
			const existing = store.records.find((candidate) => candidate.id === record.id);
			if (existing) {
				return existing;
			}
			store.records.push(record);
			await this.writeStore(store);
			return record;
		});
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
		return this.runExclusive(async () => {
			const store = await this.readStore();
			const next = store.records.filter((record) => record.id !== id);
			if (next.length === store.records.length) {
				return false;
			}
			await this.writeStore({ records: next });
			return true;
		});
	}

	async replace(records: MemoryRecord[]): Promise<void> {
		return this.runExclusive(async () => {
			await this.writeStore({ records });
		});
	}

	async deleteStore(): Promise<void> {
		await this.runExclusive(async () => {
			try {
				await unlink(this.filePath);
			} catch (error) {
				if (!isMissingFileError(error)) {
					throw error;
				}
			}
		});
	}

	private async runExclusive<T>(task: () => Promise<T>): Promise<T> {
		const previous = this.writeChain;
		let release!: () => void;
		this.writeChain = new Promise<void>((resolve) => {
			release = resolve;
		});
		try {
			await previous;
			return await task();
		} finally {
			release();
		}
	}

	private async readStore(): Promise<StoreFile> {
		let raw: string;
		try {
			raw = await readFile(this.filePath, "utf8");
		} catch (error) {
			if (isMissingFileError(error)) {
				return { records: [] };
			}
			throw new MemoryStoreCorruptedError(this.filePath, error);
		}
		try {
			const parsed = JSON.parse(raw) as Partial<StoreFile>;
			return { records: Array.isArray(parsed.records) ? parsed.records : [] };
		} catch (error) {
			throw new MemoryStoreCorruptedError(this.filePath, error);
		}
	}

	private async writeStore(store: StoreFile): Promise<void> {
		await mkdir(this.dataDir, { recursive: true });
		const tmpPath = join(this.dataDir, `${basename(this.filePath)}.tmp`);
		await writeFile(tmpPath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
		try {
			await rename(tmpPath, this.filePath);
		} catch (error) {
			try {
				await unlink(tmpPath);
			} catch {
				// Best-effort cleanup; original rename failure still surfaces.
			}
			throw error;
		}
	}
}

function isMissingFileError(error: unknown): boolean {
	return (
		typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "ENOENT"
	);
}
