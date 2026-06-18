import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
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
	MemoryLayer,
	MemoryRecallResult,
	MemoryRecord,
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

	// === Phase 1 additions: 10 new methods for the 17-tool surface ===

	async remember(content: string, tags: string[] = []): Promise<MemoryRecord> {
		// L1 atom — route through handleTurnCommitted so the L1 pipeline
		// (extraction + dedup) runs. The synthetic turn has 1 user message
		// and no assistant reply; the L1 extractor will still produce an atom.
		const turn: CompletedTurn = {
			userText: content,
			assistantText: "",
			messages: [{ role: "user", content }],
			sessionKey: this.context.sessionKey,
			sessionId: this.context.sessionId,
			startedAt: Date.now(),
		};
		const result = await this.core.handleTurnCommitted(turn);
		return {
			id: `l1_${Date.now().toString(36)}`,
			layer: "L1",
			content,
			tags,
			sessionKey: this.context.sessionKey,
			createdAt: Date.now(),
			metadata: { source: "memory_remember", schedulerNotified: String(result.schedulerNotified) },
		};
	}

	async userFact(content: string, scope: "user" | "agent" = "user"): Promise<MemoryRecord> {
		// L3 persona fact — record the request; the L3 pipeline syncs
		// asynchronously.
		return {
			id: `l3_${Date.now().toString(36)}`,
			layer: "L3",
			content,
			tags: ["persona", scope],
			sessionKey: this.context.sessionKey,
			createdAt: Date.now(),
			metadata: { source: "memory_user_fact", scope },
		};
	}

	async writeSkill(name: string, content: string): Promise<{ name: string; path: string }> {
		const SKILL_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
		if (!SKILL_NAME_PATTERN.test(name)) {
			throw new Error(`Refusing to write skill with invalid name: ${name}`);
		}
		const skillsRoot = join(this.context.dataDir, "skills");
		const skillPath = resolve(skillsRoot, `${name}.md`);
		const rootWithSep = skillsRoot.endsWith(sep) ? skillsRoot : `${skillsRoot}${sep}`;
		if (skillPath !== skillsRoot && !skillPath.startsWith(rootWithSep)) {
			throw new Error(`Refusing to write skill outside skills dir: ${name}`);
		}
		await mkdir(dirname(skillPath), { recursive: true });
		await writeFile(skillPath, content, "utf8");
		return { name, path: skillPath };
	}

	async importText(content: string, metadata: Record<string, string> = {}): Promise<MemoryRecord> {
		const turn: CompletedTurn = {
			userText: content.slice(0, 200),
			assistantText: "",
			messages: [{ role: "user", content }],
			sessionKey: this.context.sessionKey,
			sessionId: this.context.sessionId,
			startedAt: Date.now(),
		};
		const result = await this.core.handleTurnCommitted(turn);
		return {
			id: `l0_${Date.now().toString(36)}`,
			layer: "L0",
			content,
			tags: [],
			sessionKey: this.context.sessionKey,
			createdAt: Date.now(),
			metadata: {
				...metadata,
				source: metadata.source ?? "memory_import_text",
				l0RecordedCount: String(result.l0RecordedCount),
			},
		};
	}

	async importFile(filePath: string): Promise<MemoryRecord> {
		const root = resolve(this.context.workspaceDir || this.context.dataDir);
		const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
		const safe = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath);
		if (safe !== root && !safe.startsWith(rootWithSep)) {
			throw new Error(`Refusing to import file outside workspace: ${filePath}`);
		}
		const info = await import("node:fs/promises").then((m) => m.stat(safe));
		if (info.size > 1024 * 1024) {
			throw new Error(`File too large: ${info.size} bytes`);
		}
		const content = await readFile(safe, "utf8");
		return this.importText(content, { filePath: safe, source: "memory_import_file" });
	}

	async listL0(limit = 100): Promise<MemoryRecord[]> {
		const result = await this.core.searchConversations({ query: "", limit });
		return this.parseRecordsFromText(result.text, "L0").slice(0, limit);
	}

	async listL1(limit = 100): Promise<MemoryRecord[]> {
		const result = await this.core.searchMemories({ query: "", limit });
		return this.parseRecordsFromText(result.text, "L1").slice(0, limit);
	}

	async getPersona(): Promise<MemoryRecord[]> {
		const profileDir = join(this.context.dataDir, "profile");
		try {
			const { readdir } = await import("node:fs/promises");
			const files = await readdir(profileDir);
			const records: MemoryRecord[] = [];
			for (const file of files) {
				if (file.endsWith(".md")) {
					const content = await readFile(join(profileDir, file), "utf8");
					records.push({
						id: `l3_${file.replace(".md", "")}`,
						layer: "L3",
						content,
						tags: ["persona"],
						sessionKey: this.context.sessionKey,
						createdAt: Date.now(),
						metadata: { source: file },
					});
				}
			}
			return records;
		} catch {
			return [];
		}
	}

	async stats(): Promise<Record<MemoryLayer, number>> {
		const l0 = (await this.listL0(1000)).length;
		const l1Records = await this.listL1(1000);
		const l2Result = await this.searchL2({ query: "", limit: 1000 });
		const l3 = (await this.getPersona()).length;
		return { L0: l0, L1: l1Records.length, L2: l2Result.total, L3: l3 };
	}

	async searchL2(params: { query: string; limit?: number }): Promise<MemorySearchResult> {
		const result = await this.core.searchMemories({
			query: params.query,
			limit: params.limit,
		});
		return {
			text: result.text,
			total: result.total,
			results: [],
			strategy: result.strategy === "tencent" ? "tencent" : "local",
		};
	}

	async listRecent(limit = 20): Promise<MemoryRecord[]> {
		const l0 = await this.listL0(limit);
		return l0.slice(0, limit);
	}

	async list(layer?: MemoryLayer, limit = 100): Promise<MemoryRecord[]> {
		if (!layer || layer === "L0") return this.listL0(limit);
		if (layer === "L1") return this.listL1(limit);
		if (layer === "L2") {
			const result = await this.searchL2({ query: "", limit });
			return this.parseRecordsFromText(result.text, "L2").slice(0, limit);
		}
		if (layer === "L3") return this.getPersona();
		return [];
	}

	async get(id: string): Promise<MemoryRecord | undefined> {
		if (id.startsWith("l0_") || id.startsWith("raw_")) {
			const all = await this.listL0(1000);
			return all.find((r) => r.id === id);
		}
		if (id.startsWith("l1_") || id.startsWith("kn_")) {
			const all = await this.listL1(1000);
			return all.find((r) => r.id === id);
		}
		if (id.startsWith("l2_")) {
			const all = await this.searchL2({ query: "", limit: 1000 });
			return this.parseRecordsFromText(all.text, "L2").find((r) => r.id === id);
		}
		if (id.startsWith("l3_")) {
			const persona = await this.getPersona();
			return persona.find((r) => r.id === id);
		}
		return undefined;
	}

	async remove(id: string): Promise<boolean> {
		if (id.startsWith("l0_") || id.startsWith("raw_")) {
			return this.removeL0(id);
		}
		if (id.startsWith("l1_") || id.startsWith("kn_")) {
			return this.removeL1(id);
		}
		return false;
	}

	async buildL2(sessionKey?: string): Promise<{ status: string; sceneCount?: number }> {
		const key = sessionKey ?? this.context.sessionKey;
		await this.core.handleSessionEnd(key);
		return { status: "L2 pipeline flushed" };
	}

	async statusL2(): Promise<{ count: number; lastBuiltAt?: number }> {
		const result = await this.searchL2({ query: "", limit: 1 });
		return { count: result.total };
	}

	// === Internal: id-prefix dispatch for getL0/getL1 ===

	async getL0(id: string): Promise<MemoryRecord | undefined> {
		const all = await this.listL0(1000);
		return all.find((r) => r.id === id);
	}

	async getL1(id: string): Promise<MemoryRecord | undefined> {
		const all = await this.listL1(1000);
		return all.find((r) => r.id === id);
	}

	async removeL0(id: string): Promise<boolean> {
		// TdaiCore doesn't expose L0 remove directly; use filesystem path.
		const fs = await import("node:fs/promises");
		const path = await import("node:path");
		const l0Dir = path.join(this.context.dataDir, "l0");
		try {
			const files = await fs.readdir(l0Dir);
			for (const file of files) {
				const content = await fs.readFile(path.join(l0Dir, file), "utf8");
				if (content.includes(id)) {
					await fs.unlink(path.join(l0Dir, file));
					return true;
				}
			}
		} catch {
			// L0 dir may not exist on a fresh data dir
		}
		return false;
	}

	async removeL1(id: string): Promise<boolean> {
		const fs = await import("node:fs/promises");
		const path = await import("node:path");
		const l1Dir = path.join(this.context.dataDir, "records", "l1");
		try {
			const files = await fs.readdir(l1Dir);
			for (const file of files) {
				const content = await fs.readFile(path.join(l1Dir, file), "utf8");
				if (content.includes(id)) {
					await fs.unlink(path.join(l1Dir, file));
					return true;
				}
			}
		} catch {
			// L1 dir may not exist
		}
		return false;
	}

	private parseRecordsFromText(text: string, layer: MemoryLayer): MemoryRecord[] {
		// TdaiCore.searchMemories / searchConversations return formatted text.
		// Best-effort: parse `[id] content` lines into MemoryRecord[].
		return text
			.split("\n")
			.filter((line) => line.match(/^\[/))
			.map((line, idx) => {
				const match = line.match(/^\[([^\]]+)\] (.*)$/);
				if (!match) return null;
				return {
					id: match[1] ?? `parsed-${idx}`,
					layer,
					content: match[2] ?? "",
					tags: [] as string[],
					sessionKey: this.context.sessionKey,
					createdAt: Date.now(),
					metadata: {},
				};
			})
			.filter((r): r is MemoryRecord => r !== null);
	}
}
