import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { BoostMemoryConfig } from "../config.ts";
import type {
	MemoryCaptureResult,
	MemoryCaptureTurn,
	MemoryLayer,
	MemoryRecallResult,
	MemoryRecord,
	MemoryRuntime,
	MemoryRuntimeContext,
	MemorySearchParams,
	MemorySearchResult,
	MemoryVerifyResult,
} from "../types.ts";
import { LocalMemoryStore } from "./local-store.ts";

const LAYERS: MemoryLayer[] = ["L0", "L1", "L2", "L3"];

export class LocalMemoryRuntime implements MemoryRuntime {
	private readonly store: LocalMemoryStore;
	private readonly context: MemoryRuntimeContext;
	private readonly config: BoostMemoryConfig;

	constructor(context: MemoryRuntimeContext, config: BoostMemoryConfig) {
		this.context = context;
		this.config = config;
		this.store = new LocalMemoryStore(context.dataDir);
	}

	async initialize(): Promise<void> {
		await this.store.initialize();
	}

	async destroy(): Promise<void> {}

	async recallForPrompt(userText: string): Promise<MemoryRecallResult> {
		const result = await this.search({ query: userText, scope: "all", limit: this.config.recallLimit });
		if (result.results.length === 0) {
			return {};
		}

		const lines = result.results.map((record) => `- [${record.layer}] ${record.content}`);
		const prependContext = truncateContext(
			["<boostme_memory>", ...lines, "</boostme_memory>"].join("\n"),
			this.config,
		);
		return {
			prependContext,
			appendSystemContext: getMemorySystemSection(),
		};
	}

	async captureTurn(turn: MemoryCaptureTurn): Promise<MemoryCaptureResult> {
		const content = [`User: ${turn.userText}`, `Assistant: ${turn.assistantText}`].join("\n");
		await this.createRecord("L0", content, [], turn.sessionKey, {
			sessionId: turn.sessionId ?? "",
			source: "pi-agent-turn",
		});
		return {
			l0RecordedCount: 1,
			schedulerNotified: false,
			l0VectorsWritten: 0,
		};
	}

	async search(params: MemorySearchParams): Promise<MemorySearchResult> {
		const query = params.query.trim().toLowerCase();
		const layers = scopeToLayers(params.scope);
		const records = (await this.store.all())
			.filter((record) => layers.includes(record.layer))
			.map((record) => ({ record, score: scoreRecord(record, query) }))
			.filter(({ score }) => score > 0 || query.length === 0)
			.sort((a, b) => b.score - a.score || b.record.createdAt - a.record.createdAt)
			.slice(0, params.limit ?? this.config.recallLimit)
			.map(({ record }) => record);

		return {
			text: formatSearchText(records),
			total: records.length,
			results: records,
			strategy: "local",
		};
	}

	async remember(
		content: string,
		tags: string[] = [],
		layer: Exclude<MemoryLayer, "L0"> = "L1",
	): Promise<MemoryRecord> {
		return this.createRecord(layer, content, tags, this.context.sessionKey, { source: "memory_remember" });
	}

	async importText(content: string, metadata: Record<string, string> = {}): Promise<MemoryRecord> {
		return this.createRecord("L0", content, [], this.context.sessionKey, {
			source: "memory_pool1_import_text",
			...metadata,
		});
	}

	async importFile(filePath: string): Promise<MemoryRecord> {
		const content = await readFile(filePath, "utf8");
		return this.createRecord("L0", content, [], this.context.sessionKey, {
			source: "memory_pool1_import",
			filePath,
		});
	}

	list(layer?: MemoryLayer): Promise<MemoryRecord[]> {
		return this.store.all(layer);
	}

	get(id: string): Promise<MemoryRecord | undefined> {
		return this.store.get(id);
	}

	remove(id: string): Promise<boolean> {
		return this.store.remove(id);
	}

	async verify(): Promise<MemoryVerifyResult> {
		const counts = await countLayers(this.store);
		return {
			ok: true,
			backend: "local",
			dataDir: this.context.dataDir,
			layers: counts,
			warnings:
				this.config.backend === "tencent" ? ["Tencent runtime unavailable; using local compatibility backend"] : [],
		};
	}

	private async createRecord(
		layer: MemoryLayer,
		content: string,
		tags: string[],
		sessionKey: string,
		metadata: Record<string, string>,
	): Promise<MemoryRecord> {
		const normalized = content.trim();
		const createdAt = Date.now();
		const id = buildMemoryId(layer, normalized, createdAt);
		return this.store.append({
			id,
			layer,
			content: normalized,
			tags,
			sessionKey,
			createdAt,
			metadata,
		});
	}
}

export function getMemorySystemSection(): string {
	return [
		"<memory_layers>",
		"L0 Conversation - raw dialogue archive captured from Pi turns. Never use directly unless a node_id or record id is needed to drill into a specific log.",
		"L1 Atom - atomic durable facts extracted from L0. This is the reliable cross-session knowledge base. Use memory_search for recall.",
		"L2 Scenario - scene and workflow blocks aggregated from related L1 atoms. Use memory_search with scope=scenario for workflow patterns.",
		"L3 Persona - synthesized user profile and preferences. Treat as always-on context; do not repeatedly search for facts already present in persona context.",
		"</memory_layers>",
		"",
		"<symbolic_short_term>",
		"For long tasks, compact verbose logs into stable symbolic references. Prefer Mermaid-style node ids or memory record ids when referring back to L0 details.",
		"</symbolic_short_term>",
		"",
		"<five_stages>",
		"1. Ingestion - memory_pool1_import and memory_pool1_import_text store raw L0 material; never auto-import arbitrary files.",
		"2. Discussion - reason about the user's context before crystallizing a memory.",
		"3. Crystallization - memory_remember stores L1 atoms when the user asks to remember something.",
		"4. Application - memory_search recalls L1 by default and L2 when scope=scenario.",
		"5. Escalation to Skill - when memory cannot answer and the user teaches a workflow, memory_skill_crystallize stores it as skill-oriented L2 memory.",
		"</five_stages>",
	].join("\n");
}

function scopeToLayers(scope: MemorySearchParams["scope"]): MemoryLayer[] {
	switch (scope) {
		case "knowledge":
		case "L1":
			return ["L1"];
		case "scenario":
		case "L2":
			return ["L2"];
		case "all":
		case undefined:
			return ["L1", "L2", "L3", "L0"];
	}
}

function scoreRecord(record: MemoryRecord, query: string): number {
	const normalizedQuery = normalizeSearchText(query);
	if (!normalizedQuery) {
		return 1;
	}
	const haystack = normalizeSearchText(`${record.content} ${record.tags.join(" ")}`);
	if (haystack.includes(normalizedQuery)) {
		return normalizedQuery.length + 10;
	}
	const terms = normalizedQuery.split(/\s+/).filter(Boolean);
	return terms.reduce((score, term) => score + (haystack.includes(term) ? 1 : 0), 0);
}

function normalizeSearchText(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^\p{Letter}\p{Number}]+/gu, " ")
		.trim();
}

function formatSearchText(records: MemoryRecord[]): string {
	if (records.length === 0) {
		return "No memory found.";
	}
	return records.map((record) => `[${record.id}] ${record.content}`).join("\n");
}

function truncateContext(text: string, config: BoostMemoryConfig): string {
	return text.length > config.maxContextChars ? `${text.slice(0, config.maxContextChars)}\n...` : text;
}

function buildMemoryId(layer: MemoryLayer, content: string, createdAt: number): string {
	const digest = createHash("sha256").update(`${layer}\0${content}\0${createdAt}`).digest("hex").slice(0, 12);
	return `${layer.toLowerCase()}_${digest}`;
}

async function countLayers(store: LocalMemoryStore): Promise<Record<MemoryLayer, number>> {
	const records = await store.all();
	return LAYERS.reduce(
		(counts, layer) => {
			counts[layer] = records.filter((record) => record.layer === layer).length;
			return counts;
		},
		{ L0: 0, L1: 0, L2: 0, L3: 0 },
	);
}
