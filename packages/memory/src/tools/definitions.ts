import { type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import type { MemoryLayer, MemorySearchResult, TdaiCoreRuntimeLike } from "../types.ts";

type RuntimeProvider = () => Promise<TdaiCoreRuntimeLike>;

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
		// L1/L2/L3 search
		tool(
			"memory_search",
			"Search Memory",
			"Search L1/L2/L3 memories via TdaiCore.",
			searchSchema(),
			async (params) => {
				const input = params as { query: string; scope?: string; limit?: number };
				const result = await (await getRuntime()).search(input);
				return textResult(result.text, result);
			},
		),

		// L0 search
		tool(
			"memory_search_conversations",
			"Search L0",
			"Search L0 raw conversations.",
			searchSchema(),
			async (params) => {
				const input = params as { query: string; limit?: number };
				const rt = await getRuntime();
				const result = await rt.searchConversations({
					query: input.query,
					limit: input.limit,
				});
				return textResult(result.text, result);
			},
		),

		// L1 write
		tool("memory_remember", "Remember", "Capture an L1 atom.", rememberSchema(), async (params) => {
			const input = params as { content: string; tags?: string[] };
			const record = await (await getRuntime()).remember(input.content, input.tags);
			return textResult(`Remembered ${record.id}`, record);
		}),

		// L3 write
		tool(
			"memory_user_fact",
			"Remember User Fact",
			"Capture an L3 persona fact.",
			rememberSchema(),
			async (params) => {
				const input = params as { content: string };
				const record = await (await getRuntime()).userFact(input.content, undefined);
				return textResult(`Recorded persona fact ${record.id}`, record);
			},
		),

		// L2 skill
		tool(
			"memory_skill_crystallize",
			"Crystallize Skill",
			"Write an L2 skill file.",
			skillSchema(),
			async (params) => {
				const input = params as { name: string; content: string };
				const result = await (await getRuntime()).writeSkill(input.name, input.content);
				return textResult(`Wrote skill ${result.name} -> ${result.path}`, result);
			},
		),

		// L0 file import
		tool(
			"memory_import_file",
			"Import File",
			"Import a UTF-8 file into L0 (workspace-bounded, 1 MiB cap).",
			fileSchema(),
			async (params) => {
				const input = params as { filePath: string };
				const record = await (await getRuntime()).importFile(input.filePath);
				return textResult(`Imported ${record.id}`, record);
			},
		),

		// L0 text import
		tool("memory_import_text", "Import Text", "Import raw text into L0.", textSchema(), async (params) => {
			const input = params as { content: string; source?: string };
			const record = await (await getRuntime()).importText(
				input.content,
				input.source ? { source: input.source } : undefined,
			);
			return textResult(`Imported ${record.id}`, record);
		}),

		// L0 list/get/remove
		tool("memory_list_l0", "List L0", "List L0 conversation records.", limitSchema(), async (params) => {
			const input = params as { limit?: number };
			const records = await (await getRuntime()).listL0(input.limit ?? 100);
			return textResult(formatRecords(records), records);
		}),
		tool("memory_get_l0", "Get L0", "Get an L0 record by id.", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const record = await (await getRuntime()).getL0(id);
			return record ? textResult(record.content, record) : textResult(`Not found: ${id}`, undefined, true);
		}),
		tool("memory_remove_l0", "Remove L0", "Remove an L0 record by id.", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const removed = await (await getRuntime()).removeL0(id);
			return textResult(removed ? `Removed ${id}` : `Not found: ${id}`, { id, removed }, !removed);
		}),

		// L1 list/get/remove
		tool("memory_list_l1", "List L1", "List L1 atom records.", limitSchema(), async (params) => {
			const input = params as { limit?: number };
			const records = await (await getRuntime()).listL1(input.limit ?? 100);
			return textResult(formatRecords(records), records);
		}),
		tool("memory_get_l1", "Get L1", "Get an L1 atom by id.", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const record = await (await getRuntime()).getL1(id);
			return record ? textResult(record.content, record) : textResult(`Not found: ${id}`, undefined, true);
		}),
		tool("memory_remove_l1", "Remove L1", "Remove an L1 atom by id.", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const removed = await (await getRuntime()).removeL1(id);
			return textResult(removed ? `Removed ${id}` : `Not found: ${id}`, { id, removed }, !removed);
		}),

		// L2 build/search/status
		tool(
			"memory_build_l2",
			"Build L2",
			"Trigger L2 scene block aggregation for current session.",
			emptySchema(),
			async () => {
				const result = await (await getRuntime()).buildL2();
				return textResult(`L2: ${result.status}`, result);
			},
		),
		tool("memory_search_l2", "Search L2", "Search L2 scene blocks.", searchSchema(), async (params) => {
			const input = params as { query: string; limit?: number };
			const result = await (await getRuntime()).searchL2({ query: input.query, limit: input.limit });
			return textResult(result.text, result as unknown as MemorySearchResult);
		}),
		tool(
			"memory_status_l2",
			"L2 Status",
			"Show L2 scene block count and last build time.",
			emptySchema(),
			async () => {
				const status = await (await getRuntime()).statusL2();
				return textResult(JSON.stringify(status), status);
			},
		),

		// Recent / dynamic
		tool(
			"memory_list_recent",
			"Recent Memory",
			"List recent records across all layers.",
			limitSchema(),
			async (params) => {
				const input = params as { limit?: number };
				const records = await (await getRuntime()).listRecent(input.limit ?? 20);
				return textResult(formatRecords(records), records);
			},
		),

		tool("memory_list", "List", "List records, optionally filtered by layer.", layerLimitSchema(), async (params) => {
			const input = params as { layer?: MemoryLayer; limit?: number };
			const records = await (await getRuntime()).list(input.layer, input.limit);
			return textResult(formatRecords(records), records);
		}),

		tool("memory_get", "Get", "Get a record by id (dispatches by id prefix).", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const record = await (await getRuntime()).get(id);
			return record ? textResult(record.content, record) : textResult(`Not found: ${id}`, undefined, true);
		}),

		tool(
			"memory_remove",
			"Remove",
			"Remove a record by id (dispatches by id prefix).",
			idSchema(),
			async (params) => {
				const id = (params as { id: string }).id;
				const removed = await (await getRuntime()).remove(id);
				return textResult(removed ? `Removed ${id}` : `Not found: ${id}`, { id, removed }, !removed);
			},
		),

		// Stats / persona / verify
		tool("memory_stats", "Stats", "Show L0/L1/L2/L3 record counts.", emptySchema(), async () => {
			const counts = await (await getRuntime()).stats();
			return textResult(JSON.stringify(counts), counts);
		}),
		tool("memory_get_persona", "Get Persona", "List L3 persona records.", emptySchema(), async () => {
			const records = await (await getRuntime()).getPersona();
			return textResult(formatRecords(records), records);
		}),
		tool("memory_verify", "Verify", "Verify TdaiCore runtime health.", emptySchema(), async () => {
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
			try {
				return await execute(params);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return textResult(`${name} failed: ${msg}`, undefined, true);
			}
		},
	};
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
	return Type.Object({ id: Type.String({ minLength: 1 }) });
}

function searchSchema(): TSchema {
	return Type.Object({
		query: Type.String({ minLength: 1 }),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		scope: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("L1"), Type.Literal("L2")])),
	});
}

function rememberSchema(): TSchema {
	return Type.Object({
		content: Type.String({ minLength: 1 }),
		tags: Type.Optional(Type.Array(Type.String())),
	});
}

function textSchema(): TSchema {
	return Type.Object({
		content: Type.String({ minLength: 1 }),
		source: Type.Optional(Type.String()),
	});
}

function fileSchema(): TSchema {
	return Type.Object({
		filePath: Type.String({ minLength: 1 }),
	});
}

function skillSchema(): TSchema {
	return Type.Object({
		name: Type.String({ pattern: "^[A-Za-z0-9._-]+$" }),
		content: Type.String(),
	});
}

function limitSchema(): TSchema {
	return Type.Object({
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	});
}

function layerLimitSchema(): TSchema {
	return Type.Object({
		layer: Type.Optional(
			Type.Union([Type.Literal("L0"), Type.Literal("L1"), Type.Literal("L2"), Type.Literal("L3")]),
		),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	});
}
