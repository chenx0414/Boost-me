import { type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import type { MemoryLayer, MemoryRuntime, MemorySearchScope } from "../types.ts";

type RuntimeProvider = () => Promise<MemoryRuntime>;

export interface PiToolRegistry {
	registerTool(tool: PiToolDefinition): void;
}

export interface PiToolDefinition {
	name: string;
	label: string;
	description: string;
	parameters: TSchema;
	execute(
		toolCallId: string,
		params: unknown,
		signal: AbortSignal,
		onUpdate: unknown,
		ctx: unknown,
	): Promise<PiToolResult>;
}

export interface PiToolResult {
	content: Array<{ type: "text"; text: string }>;
	details: unknown;
	isError?: boolean;
}

export function registerMemoryTools(pi: PiToolRegistry, getRuntime: RuntimeProvider): void {
	for (const tool of createMemoryTools(getRuntime)) {
		pi.registerTool(tool);
	}
}

export function createMemoryTools(getRuntime: RuntimeProvider): PiToolDefinition[] {
	return [
		tool("memory_search", "Search Memory", "Search Boost-me L1/L2/L3 memory.", searchSchema(), async (params) => {
			const input = params as { query: string; scope?: MemorySearchScope; limit?: number };
			const result = await (await getRuntime()).search(input);
			return textResult(result.text, result);
		}),
		tool("memory_remember", "Remember", "Store a durable L1 memory atom.", rememberSchema(), async (params) => {
			const input = params as { content: string; tags?: string[] };
			const record = await (await getRuntime()).remember(input.content, input.tags);
			return textResult(`Remembered ${record.id}`, record);
		}),
		tool(
			"memory_skill_crystallize",
			"Crystallize Skill",
			"Store a learned workflow as L2 skill memory.",
			skillSchema(),
			async (params) => {
				const input = params as { name: string; content: string };
				const record = await (await getRuntime()).remember(`# ${input.name}\n\n${input.content}`, ["skill"], "L2");
				return textResult(`Crystallized skill ${record.id}`, record);
			},
		),
		tool(
			"memory_user_fact",
			"Remember User Fact",
			"Store a durable L3 user/persona fact.",
			rememberSchema(),
			async (params) => {
				const input = params as { content: string; tags?: string[] };
				const record = await (await getRuntime()).remember(input.content, input.tags, "L3");
				return textResult(`Remembered user fact ${record.id}`, record);
			},
		),
		tool("memory_pool1_import", "Import File", "Import a UTF-8 text file into L0.", fileSchema(), async (params) => {
			const input = params as { filePath: string };
			const record = await (await getRuntime()).importFile(input.filePath);
			return textResult(`Imported ${record.id}`, record);
		}),
		tool(
			"memory_pool1_import_text",
			"Import Text",
			"Import raw text into L0.",
			importTextSchema(),
			async (params) => {
				const input = params as { content: string; source?: string };
				const metadata = input.source ? { source: input.source } : undefined;
				const record = await (await getRuntime()).importText(input.content, metadata);
				return textResult(`Imported ${record.id}`, record);
			},
		),
		tool(
			"memory_pool1_watch",
			"Watch L0",
			"Record a watched text snapshot into L0.",
			importTextSchema(),
			async (params) => {
				const input = params as { content: string; source?: string };
				const record = await (await getRuntime()).importText(input.content, { source: input.source ?? "watch" });
				return textResult(`Watched ${record.id}`, record);
			},
		),
		tool("memory_pool1_list", "List L0", "List L0 conversation records.", layerListSchema(), async () =>
			listLayer(getRuntime, "L0"),
		),
		tool("memory_pool1_get", "Get L0", "Get a memory record by id.", idSchema(), async (params) =>
			getRecord(getRuntime, (params as { id: string }).id),
		),
		tool("memory_pool1_rm", "Remove L0", "Remove a memory record by id.", idSchema(), async (params) =>
			removeRecord(getRuntime, (params as { id: string }).id),
		),
		tool("memory_pool1_stats", "L0 Stats", "Report L0 record count.", emptySchema(), async () =>
			layerStats(getRuntime, "L0"),
		),
		tool(
			"memory_pool2_remember",
			"Remember L1",
			"Store a structured L1 memory atom.",
			rememberSchema(),
			async (params) => {
				const input = params as { content: string; tags?: string[] };
				const record = await (await getRuntime()).remember(input.content, input.tags, "L1");
				return textResult(`Remembered ${record.id}`, record);
			},
		),
		tool("memory_pool2_list", "List L1", "List L1 memory atoms.", layerListSchema(), async () =>
			listLayer(getRuntime, "L1"),
		),
		tool("memory_pool2_get", "Get L1", "Get a memory record by id.", idSchema(), async (params) =>
			getRecord(getRuntime, (params as { id: string }).id),
		),
		tool("memory_pool2_rm", "Remove L1", "Remove a memory record by id.", idSchema(), async (params) =>
			removeRecord(getRuntime, (params as { id: string }).id),
		),
		tool(
			"memory_pool2_graph_build",
			"Build L2 Graph",
			"Build an L2 scenario summary from L1 atoms.",
			emptySchema(),
			async () => {
				const runtime = await getRuntime();
				const atoms = await runtime.list("L1");
				const content = atoms.map((record) => `- ${record.content}`).join("\n") || "No L1 atoms available.";
				const record = await runtime.remember(content, ["graph"], "L2");
				return textResult(`Built graph ${record.id}`, record);
			},
		),
		tool(
			"memory_pool2_graph_query",
			"Query L2 Graph",
			"Search L2 scenario memory.",
			searchSchema(),
			async (params) => {
				const input = params as { query: string; limit?: number };
				const result = await (await getRuntime()).search({
					query: input.query,
					scope: "scenario",
					limit: input.limit,
				});
				return textResult(result.text, result);
			},
		),
		tool("memory_pool2_graph_status", "Graph Status", "Report L2 scenario graph status.", emptySchema(), async () =>
			layerStats(getRuntime, "L2"),
		),
		tool("memory_persona_get", "Get Persona", "List L3 persona facts.", layerListSchema(), async () =>
			listLayer(getRuntime, "L3"),
		),
		tool("memory_persona_set", "Set Persona", "Store an L3 persona fact.", rememberSchema(), async (params) => {
			const input = params as { content: string; tags?: string[] };
			const record = await (await getRuntime()).remember(input.content, input.tags, "L3");
			return textResult(`Updated persona ${record.id}`, record);
		}),
		tool(
			"memory_recent",
			"Recent Memory",
			"List recent memory records from all layers.",
			recentSchema(),
			async (params) => {
				const input = params as { limit?: number };
				const records = (await (await getRuntime()).list())
					.sort((a, b) => b.createdAt - a.createdAt)
					.slice(0, input.limit ?? 10);
				return textResult(formatRecords(records), records);
			},
		),
		tool("memory_verify", "Verify Memory", "Verify Boost-me memory runtime health.", emptySchema(), async () => {
			const result = await (await getRuntime()).verify();
			return textResult(JSON.stringify(result, null, 2), result, !result.ok);
		}),
	];
}

function tool(
	name: string,
	label: string,
	description: string,
	parameters: TSchema,
	execute: (params: unknown) => Promise<PiToolResult>,
): PiToolDefinition {
	return {
		name,
		label,
		description,
		parameters,
		execute: async (_toolCallId, params) => {
			if (!Value.Check(parameters, params ?? {})) {
				const errors = Value.Errors(parameters, params ?? {});
				const detail = errors[0]?.message ?? "invalid parameters";
				return textResult(`Invalid parameters for ${name}: ${detail}`, { errors }, true);
			}
			return execute(params);
		},
	};
}

async function listLayer(getRuntime: RuntimeProvider, layer: MemoryLayer): Promise<PiToolResult> {
	const records = await (await getRuntime()).list(layer);
	return textResult(formatRecords(records), records);
}

async function layerStats(getRuntime: RuntimeProvider, layer: MemoryLayer): Promise<PiToolResult> {
	const records = await (await getRuntime()).list(layer);
	return textResult(`${layer} records: ${records.length}`, { layer, records: records.length });
}

async function getRecord(getRuntime: RuntimeProvider, id: string): Promise<PiToolResult> {
	const record = await (await getRuntime()).get(id);
	return record ? textResult(record.content, record) : textResult(`Memory not found: ${id}`, { id }, true);
}

async function removeRecord(getRuntime: RuntimeProvider, id: string): Promise<PiToolResult> {
	const removed = await (await getRuntime()).remove(id);
	return textResult(removed ? `Removed ${id}` : `Memory not found: ${id}`, { id, removed }, !removed);
}

function formatRecords(records: Array<{ id: string; layer: string; content: string }>): string {
	return records.map((record) => `[${record.layer}] ${record.id}: ${record.content}`).join("\n") || "No memory found.";
}

function textResult(text: string, details: unknown, isError = false): PiToolResult {
	return {
		content: [{ type: "text", text }],
		details,
		...(isError ? { isError } : {}),
	};
}

function emptySchema(): TSchema {
	return Type.Object({});
}

function idSchema(): TSchema {
	return Type.Object({ id: Type.String() });
}

function fileSchema(): TSchema {
	return Type.Object({ filePath: Type.String({ minLength: 1 }) });
}

function importTextSchema(): TSchema {
	return Type.Object({ content: Type.String(), source: Type.Optional(Type.String()) });
}

function rememberSchema(): TSchema {
	return Type.Object({
		content: Type.String({ minLength: 1 }),
		tags: Type.Optional(Type.Array(Type.String())),
	});
}

function skillSchema(): TSchema {
	return Type.Object({
		name: Type.String({ minLength: 1 }),
		content: Type.String(),
	});
}

function layerListSchema(): TSchema {
	return Type.Object({
		limit: Type.Optional(Type.Number({ minimum: 1, maximum: 100 })),
	});
}

function recentSchema(): TSchema {
	return Type.Object({
		limit: Type.Optional(Type.Number({ minimum: 1, maximum: 50 })),
	});
}

function searchSchema(): TSchema {
	return Type.Object({
		query: Type.String({ description: "Search query" }),
		scope: Type.Optional(
			Type.Union([
				Type.Literal("knowledge"),
				Type.Literal("scenario"),
				Type.Literal("all"),
				Type.Literal("L1"),
				Type.Literal("L2"),
			]),
		),
		limit: Type.Optional(Type.Number({ minimum: 1, maximum: 20 })),
	});
}
