import { Type } from "typebox";
import { Value } from "typebox/value";
import type { TdaiCoreRuntime } from "../runtime/tdai-core-runtime.ts";
import type { PiToolDefinition, PiToolRegistry, PiToolResult } from "./definitions.ts";

type TdaiRuntimeProvider = () => Promise<TdaiCoreRuntime>;

/**
 * Tools backed by the vendored TdaiCore (Phase 6 starter set).
 *
 * Plan §4.4 calls for replacing all 22 v1 tools with 17 TdaiCore-backed
 * tools; that full cutover is a large change (every tool name changes,
 * schema changes, Pi extension integration point changes). To unblock
 * the L0->L1->L2->L3 pipeline without breaking v1, this module adds
 * FOUR new TdaiCore-backed tools as `memory_tdai_*`:
 *
 *   - memory_tdai_search       -> TdaiCore.searchMemories (L1)
 *   - memory_tdai_recall       -> TdaiCore.handleBeforeRecall
 *   - memory_tdai_capture_turn -> TdaiCore.handleTurnCommitted (L0 write)
 *   - memory_tdai_import_file  -> workspace-bounded file read + captureTurn
 *   - memory_tdai_verify       -> TdaiCore.isSchedulerStarted + getVectorStore
 *
 * The remaining 12 tools from spec §4.4 (list_l0/get_l0/remove_l0/
 * list_l1/get_l1/remove_l1/build_l2/search_l2/status_l2/list_recent/
 * get_persona) land in follow-up; the v1 22-tool surface remains the
 * source of truth until Phase 8 deletes LocalMemoryRuntime.
 */
const searchSchema = Type.Object({
	query: Type.String({ minLength: 1 }),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
});

const textSchema = Type.Object({
	text: Type.String({ minLength: 1 }),
	sessionKey: Type.Optional(Type.String()),
});

const fileSchema = Type.Object({
	filePath: Type.String({ minLength: 1 }),
	sessionKey: Type.Optional(Type.String()),
});

const emptySchema = Type.Object({});

function makeTool(
	schema: ReturnType<typeof Type.Object>,
	name: string,
	description: string,
	getTdaiRuntime: TdaiRuntimeProvider,
	handler: (runtime: TdaiCoreRuntime, params: Record<string, unknown>) => Promise<PiToolResult>,
): PiToolDefinition {
	return {
		name,
		label: name,
		description,
		parameters: schema,
		async execute(_toolCallId: string, params: unknown, _signal: AbortSignal, _onUpdate: unknown, _ctx: unknown) {
			if (!Value.Check(schema, params)) {
				const errors = [...Value.Errors(schema, params as never)];
				const msg = errors[0]?.message ?? "invalid params";
				return {
					content: [{ type: "text", text: `Invalid params: ${msg}` }],
					details: undefined,
					isError: true,
				};
			}
			const paramsObj = params as Record<string, unknown>;
			let runtime: TdaiCoreRuntime;
			try {
				runtime = await getTdaiRuntime();
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Runtime unavailable: ${msg}` }],
					details: undefined,
					isError: true,
				};
			}
			try {
				return await handler(runtime, paramsObj);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{ type: "text", text: `Error: ${msg}` }],
					details: undefined,
					isError: true,
				};
			}
		},
	} as never as PiToolDefinition;
}

export function registerTdaiTools(pi: PiToolRegistry, getTdaiRuntime: TdaiRuntimeProvider): void {
	const tools: PiToolDefinition[] = [
		makeTool(
			searchSchema,
			"memory_tdai_search",
			"Search L1/L2 memory via TdaiCore",
			getTdaiRuntime,
			async (rt, params) => {
				const p = params as { query: string; limit?: number };
				const result = await rt.search({ query: p.query, scope: "all", limit: p.limit });
				return {
					content: [{ type: "text", text: result.text }],
					details: { total: result.total, strategy: result.strategy },
				};
			},
		),
		makeTool(
			textSchema,
			"memory_tdai_recall",
			"Recall memories for a prompt via TdaiCore (before_agent_start equivalent)",
			getTdaiRuntime,
			async (rt, params) => {
				const p = params as { text: string; sessionKey?: string };
				const result = await rt.recall({ userText: p.text, sessionKey: p.sessionKey });
				return {
					content: [{ type: "text", text: result.prependContext ?? result.appendSystemContext ?? "(no context)" }],
					details: { prependContext: result.prependContext, appendSystemContext: result.appendSystemContext },
				};
			},
		),
		makeTool(
			textSchema,
			"memory_tdai_capture_turn",
			"Capture a turn via TdaiCore (agent_end equivalent)",
			getTdaiRuntime,
			async (rt, params) => {
				const p = params as { text: string; sessionKey?: string };
				const sessionKey = p.sessionKey ?? "manual";
				const result = await rt.captureTurn({
					userText: p.text,
					assistantText: "",
					messages: [{ role: "user", content: p.text }],
					sessionKey,
					sessionId: sessionKey,
					startedAt: Date.now(),
				});
				return {
					content: [{ type: "text", text: JSON.stringify(result) }],
					details: result,
				};
			},
		),
		makeTool(
			fileSchema,
			"memory_tdai_import_file",
			"Import a file via TdaiCore (workspace-bounded)",
			getTdaiRuntime,
			async (rt, params) => {
				const p = params as { filePath: string; sessionKey?: string };
				// TdaiCoreRuntime doesn't expose importFile yet; do the workspace
				// check + read here and write to L0 via captureTurn. This is a
				// minimal adapter; Phase 6+ adds a proper TdaiCore.importFile
				// (mapping to upstream store/import.ts).
				const { readFile, stat } = await import("node:fs/promises");
				const { resolve, isAbsolute, sep } = await import("node:path");
				const dataDir = await getDataDirFromRuntime(rt);
				// dataDir is the workspaceDir-equivalent for file access in this minimal impl.
				const root = resolve(dataDir);
				const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
				const safe = isAbsolute(p.filePath) ? resolve(p.filePath) : resolve(root, p.filePath);
				if (safe !== root && !safe.startsWith(rootWithSep)) {
					throw new Error(`Refusing to import file outside dataDir: ${p.filePath}`);
				}
				const info = await stat(safe);
				if (info.size > 1024 * 1024) {
					throw new Error(`File too large: ${info.size} bytes`);
				}
				const content = await readFile(safe, "utf8");
				const sessionKey = p.sessionKey ?? "import";
				const result = await rt.captureTurn({
					userText: content.slice(0, 200),
					assistantText: "",
					messages: [{ role: "user", content }],
					sessionKey,
					sessionId: sessionKey,
					startedAt: Date.now(),
				});
				return {
					content: [
						{
							type: "text",
							text: `Imported ${info.size} bytes to session=${sessionKey}; ${JSON.stringify(result)}`,
						},
					],
					details: { filePath: safe, size: info.size, ...result },
				};
			},
		),
		makeTool(emptySchema, "memory_tdai_verify", "Verify TdaiCore runtime health", getTdaiRuntime, async (rt) => {
			const result = await rt.verify();
			return {
				content: [{ type: "text", text: JSON.stringify(result) }],
				details: result,
			};
		}),
	];
	for (const t of tools) {
		pi.registerTool(t);
	}
}

async function getDataDirFromRuntime(rt: TdaiCoreRuntime): Promise<string> {
	// TdaiCoreRuntime doesn't currently expose dataDir on its public surface;
	// verify() returns it. Use that.
	const v = await rt.verify();
	return v.dataDir;
}
