import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import {
	type Context,
	getModel,
	type Message,
	type Model,
	streamSimple,
	type Tool,
	type ToolCall,
	type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import type { LLMRunner, LLMRunnerCreateOptions, LLMRunnerFactory, LLMRunParams } from "../tencent/core/types.ts";

export interface PiLLMRunnerOptions {
	/** Provider name passed to packages/ai's getModel (e.g. "openai", "anthropic", "google"). */
	provider: string;
	/** Model id passed to packages/ai's getModel (e.g. "gpt-4o-mini", "claude-sonnet-4-5"). */
	modelId: string;
	/** Optional explicit apiKey; if absent, packages/ai falls back to env-api-keys. */
	apiKey?: string;
	/** When true, exposes 3 sandboxed file tools and runs a tool-call loop (max 20 iterations). */
	enableTools: boolean;
	/** Max output tokens. */
	maxTokens?: number;
	/** Default timeout in ms. */
	timeoutMs?: number;
}

/** Max iterations in the tool-call loop to prevent infinite loops. */
const MAX_TOOL_ITERATIONS = 20;

// ============================
// Sandboxed file tools
// ============================

function resolveSandboxedPath(workspaceDir: string, relativePath: string): string | null {
	const resolved = resolve(workspaceDir, relativePath);
	const root = resolve(workspaceDir);
	if (resolved !== root && !resolved.startsWith(root + sep)) {
		return null;
	}
	return resolved;
}

const readFileParams = Type.Object({
	path: Type.String({ minLength: 1, description: "Relative file path inside workspace." }),
});
type ReadFileArgs = Static<typeof readFileParams>;

const writeFileParams = Type.Object({
	path: Type.String({ minLength: 1 }),
	content: Type.String(),
});
type WriteFileArgs = Static<typeof writeFileParams>;

const replaceInFileParams = Type.Object({
	path: Type.String({ minLength: 1 }),
	old_str: Type.String({ minLength: 1, description: "Exact string to find; must be non-empty." }),
	new_str: Type.String(),
});
type ReplaceInFileArgs = Static<typeof replaceInFileParams>;

/** Local extension of packages/ai.Tool that adds a client-side `execute` function. */
interface SandboxedTool {
	name: string;
	description: string;
	parameters: TSchema;
	execute(args: unknown, workspaceDir: string): Promise<string>;
}

const SANDBOXED_FILE_TOOLS: ReadonlyArray<SandboxedTool> = [
	{
		name: "read_file",
		description:
			"Read the contents of a file at the given relative path. Path must be inside the workspace directory.",
		parameters: readFileParams,
		execute: async (rawArgs, workspaceDir: string): Promise<string> => {
			const args = rawArgs as ReadFileArgs;
			const resolved = resolveSandboxedPath(workspaceDir, args.path);
			if (!resolved) return JSON.stringify({ error: `Path "${args.path}" escapes workspace boundary.` });
			try {
				return await readFile(resolved, "utf8");
			} catch (err) {
				return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
			}
		},
	},
	{
		name: "write_to_file",
		description:
			"Write content to a file at the given relative path. Creates parent directories. Overwrites if exists.",
		parameters: writeFileParams,
		execute: async (rawArgs, workspaceDir: string): Promise<string> => {
			const args = rawArgs as WriteFileArgs;
			const resolved = resolveSandboxedPath(workspaceDir, args.path);
			if (!resolved) return JSON.stringify({ error: `Path "${args.path}" escapes workspace boundary.` });
			try {
				await mkdir(dirname(resolved), { recursive: true });
				await writeFile(resolved, args.content, "utf8");
				return JSON.stringify({ success: true });
			} catch (err) {
				return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
			}
		},
	},
	{
		name: "replace_in_file",
		description: "Replace an exact substring in a file with new content.",
		parameters: replaceInFileParams,
		execute: async (rawArgs, workspaceDir: string): Promise<string> => {
			const args = rawArgs as ReplaceInFileArgs;
			const resolved = resolveSandboxedPath(workspaceDir, args.path);
			if (!resolved) return JSON.stringify({ error: `Path "${args.path}" escapes workspace boundary.` });
			if (!args.old_str) return JSON.stringify({ error: "old_str cannot be empty." });
			try {
				const existing = await readFile(resolved, "utf8");
				if (!existing.includes(args.old_str)) {
					return JSON.stringify({ error: `old_str not found in file "${args.path}".` });
				}
				await writeFile(resolved, existing.replace(args.old_str, args.new_str), "utf8");
				return JSON.stringify({ success: true });
			} catch (err) {
				return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
			}
		},
	},
];

function findTool(name: string): SandboxedTool | undefined {
	return SANDBOXED_FILE_TOOLS.find((t) => t.name === name);
}

// ============================
// PiLLMRunner
// ============================

/**
 * PiLLMRunner — TdaiCore.LLMRunner implementation that routes through
 * the Pi packages/ai facade (getModel + streamSimple).
 *
 * Replaces the previous raw fetch implementation (spec §4.2 A2 deviation
 * resolved in this phase). The packages/ai facade handles provider/model
 * lookup, auth fallback, and the actual HTTP call; we only translate
 * TdaiCore.LLMRunParams to packages/ai's (model, context, options) shape.
 *
 * When `enableTools=true`, runs a tool-call loop with 3 sandboxed file
 * tools (read_file / write_to_file / replace_in_file), max 20 iterations
 * (spec A1 follow-up resolved in this phase). Workspace path is
 * `params.workspaceDir`; tool paths that escape it return `{ isError: true }`
 * to the LLM (which may retry or finish).
 */
export class PiLLMRunner implements LLMRunner {
	private readonly opts: PiLLMRunnerOptions;

	constructor(opts: PiLLMRunnerOptions) {
		this.opts = opts;
	}

	async run(params: LLMRunParams): Promise<string> {
		const model = getModel(this.opts.provider as never, this.opts.modelId as never) as Model<never>;
		const workspaceDir = params.workspaceDir ?? process.cwd();
		const context: Context = {
			...(params.systemPrompt ? { systemPrompt: params.systemPrompt } : {}),
			messages: [{ role: "user", content: params.prompt, timestamp: Date.now() }],
			...(this.opts.enableTools
				? {
						tools: SANDBOXED_FILE_TOOLS.map(
							(t): Tool => ({ name: t.name, description: t.description, parameters: t.parameters }),
						),
					}
				: {}),
		};
		const streamOptions = {
			...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
			...(this.opts.maxTokens ? { maxTokens: this.opts.maxTokens } : {}),
			signal: AbortSignal.timeout(params.timeoutMs ?? this.opts.timeoutMs ?? 120_000),
		};

		let accumulatedText = "";
		for (let iter = 0; iter < MAX_TOOL_ITERATIONS; iter++) {
			const stream = streamSimple(model, context, streamOptions);
			const assistantMsg = await stream.result();
			// Append text from this iteration to accumulator
			for (const block of assistantMsg.content) {
				if (block.type === "text" && typeof block.text === "string") {
					accumulatedText += (accumulatedText ? "\n" : "") + block.text;
				}
			}

			// Surface stream-level errors immediately
			if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
				const msg = assistantMsg.errorMessage ?? "LLM call failed";
				throw new Error(msg);
			}

			// Collect tool calls in this iteration
			const toolCalls: ToolCall[] = assistantMsg.content.filter(
				(block): block is ToolCall => block.type === "toolCall",
			);

			// If no tool calls → LLM finished (stop / length)
			if (toolCalls.length === 0) {
				return accumulatedText;
			}

			// Execute each tool call sequentially and feed results back
			const toolResults: ToolResultMessage[] = [];
			for (const tc of toolCalls) {
				toolResults.push(await executeToolCall(tc, workspaceDir));
			}
			context.messages.push(assistantMsg as Message);
			context.messages.push(...toolResults);
		}

		// Max iterations reached; return accumulated text
		return accumulatedText;
	}
}

async function executeToolCall(tc: ToolCall, workspaceDir: string): Promise<ToolResultMessage> {
	const tool = findTool(tc.name);
	if (!tool) {
		return {
			role: "toolResult",
			toolCallId: tc.id,
			toolName: tc.name,
			content: [{ type: "text", text: JSON.stringify({ error: `Unknown tool: ${tc.name}` }) }],
			isError: true,
			timestamp: Date.now(),
		};
	}

	if (!Value.Check(tool.parameters, tc.arguments)) {
		const errors = Value.Errors(tool.parameters, tc.arguments);
		const detail = errors[0]?.message ?? "invalid arguments";
		return {
			role: "toolResult",
			toolCallId: tc.id,
			toolName: tc.name,
			content: [{ type: "text", text: JSON.stringify({ error: `Invalid arguments: ${detail}` }) }],
			isError: true,
			timestamp: Date.now(),
		};
	}

	try {
		const output = await tool.execute(tc.arguments, workspaceDir);
		// Detect sandbox/validation errors returned as JSON by the tool executor
		let isError = false;
		try {
			const parsed = JSON.parse(output) as { error?: unknown };
			if (parsed && typeof parsed === "object" && "error" in parsed) {
				isError = true;
			}
		} catch {
			// Not JSON; success
		}
		return {
			role: "toolResult",
			toolCallId: tc.id,
			toolName: tc.name,
			content: [{ type: "text", text: output }],
			isError,
			timestamp: Date.now(),
		};
	} catch (err) {
		return {
			role: "toolResult",
			toolCallId: tc.id,
			toolName: tc.name,
			content: [{ type: "text", text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) }],
			isError: true,
			timestamp: Date.now(),
		};
	}
}

export class PiLLMRunnerFactory implements LLMRunnerFactory {
	private readonly defaultOpts: Omit<PiLLMRunnerOptions, "enableTools">;

	constructor(opts: Omit<PiLLMRunnerOptions, "enableTools">) {
		this.defaultOpts = opts;
	}

	createRunner(opts?: LLMRunnerCreateOptions): LLMRunner {
		return new PiLLMRunner({
			...this.defaultOpts,
			enableTools: opts?.enableTools ?? false,
		});
	}
}
