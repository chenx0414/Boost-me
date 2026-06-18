import { loadMemoryConfig, loadPiLLMConfig, toTdaiConfig } from "../config.ts";
import { getSessionId, mapSessionToMemoryKey } from "../core/session-mapper.ts";
import { FakeLLMRunnerFactory } from "../pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../pi/host-adapter.ts";
import { PiLLMRunnerFactory } from "../pi/llm-runner.ts";
import { TdaiCoreRuntime } from "../runtime/tdai-core-runtime.ts";
import type { Logger } from "../tencent/core/types.ts";
import { type PiToolRegistry, registerMemoryTools } from "../tools/definitions.ts";
import type { MemoryCaptureTurn, MemoryRuntimeContext, TdaiCoreRuntimeLike } from "../types.ts";

interface BeforeAgentStartEvent {
	prompt: string;
	systemPrompt: string;
}

interface AgentEndEvent {
	messages: unknown[];
}

interface BeforeAgentStartEventResult {
	systemPrompt?: string;
	message?: {
		customType: string;
		content: string;
		display: boolean;
	};
}

interface PiCommandContext {
	cwd: string;
	sessionManager: {
		getSessionFile(): string | undefined;
		getSessionId(): string;
	};
	ui: {
		notify(message: string, type?: "info" | "warning" | "error"): void;
	};
}

interface PiExtensionApi extends PiToolRegistry {
	registerCommand(
		name: string,
		options: {
			description?: string;
			handler(args: string, ctx: PiCommandContext): Promise<void>;
		},
	): void;
	on(
		event: "before_agent_start",
		handler: (event: BeforeAgentStartEvent, ctx: PiCommandContext) => Promise<BeforeAgentStartEventResult>,
	): void;
	on(event: "agent_end", handler: (event: AgentEndEvent, ctx: PiCommandContext) => Promise<void>): void;
	on(event: "session_shutdown", handler: (event: unknown, ctx: PiCommandContext) => Promise<void>): void;
}

interface TextPart {
	type: "text";
	text: string;
}

interface AssistantLikeMessage {
	role?: string;
	content?: unknown;
}

interface CapturedPrompt {
	text: string;
	startedAt: number;
	sessionKey: string;
	sessionId: string;
}

const NOOP_LOGGER: Logger = {
	debug: () => {},
	info: () => {},
	warn: (...args: unknown[]) => console.warn(...args),
	error: (...args: unknown[]) => console.error(...args),
};

/**
 * registerBoostMemory — Pi extension entry point.
 *
 * Single TdaiCore runtime per session. The v1 dual-runtime bridge
 * (LocalMemoryRuntime + TdaiCoreRuntime) was a Phase 5 transition aid;
 * once TdaiCore covers all 17 tool methods, single runtime is the
 * source of truth.
 *
 * Safety mechanisms (carried forward from the round-2 subagent review,
 * see docs/d-reports/2026-06-16-memory-runtime-review.html):
 * - Concurrent before_agent_start yields one runtime (in-flight dedup)
 * - lastPrompt cleanup on agent_end (no stale userText into next turn)
 * - PiHostAdapter skill I/O [A-Za-z0-9._-]+ name whitelist
 * - mapSessionToMemoryKey Windows fallback to sessionId
 */
export default function registerBoostMemory(pi: PiExtensionApi): void {
	const runtimes = new Map<string, TdaiCoreRuntime>();
	const inflight = new Map<string, Promise<TdaiCoreRuntime>>();
	let lastPrompt: CapturedPrompt | undefined;

	const getRuntime = async (ctx: PiCommandContext): Promise<TdaiCoreRuntime> => {
		const sessionKey = mapSessionToMemoryKey(ctx.sessionManager, ctx.cwd);
		const existing = runtimes.get(sessionKey);
		if (existing) return existing;
		const inflightPromise = inflight.get(sessionKey);
		if (inflightPromise) return inflightPromise;

		const config = loadMemoryConfig();
		const sessionId = getSessionId(ctx.sessionManager);
		const context: MemoryRuntimeContext = {
			userId: config.userId,
			sessionId,
			sessionKey,
			workspaceDir: ctx.cwd,
			dataDir: config.dataDir,
		};
		const llmConfig = loadPiLLMConfig();
		const llmFactory = new PiLLMRunnerFactory({
			provider: llmConfig.provider,
			modelId: llmConfig.modelId,
			...(llmConfig.apiKey ? { apiKey: llmConfig.apiKey } : {}),
			...(llmConfig.maxTokens ? { maxTokens: llmConfig.maxTokens } : {}),
			...(llmConfig.timeoutMs ? { timeoutMs: llmConfig.timeoutMs } : {}),
		});
		const hostAdapter = new PiHostAdapter({
			dataDir: context.dataDir,
			llmFactory,
			logger: NOOP_LOGGER,
			defaultUserId: context.userId,
		});
		const runtime = new TdaiCoreRuntime({
			context,
			hostAdapter,
			llmFactory,
			config: toTdaiConfig(config),
		});
		const promise = runtime.initialize().then(() => {
			runtimes.set(sessionKey, runtime);
			inflight.delete(sessionKey);
			return runtime;
		});
		inflight.set(sessionKey, promise);
		return promise;
	};

	registerMemoryTools(pi, async () => (await getRuntime(pi as never)) as TdaiCoreRuntimeLike);

	pi.registerCommand("memory", {
		description: "Inspect Boost-me memory status",
		handler: async (_args, ctx) => {
			const activeRuntime = await getRuntime(ctx);
			const result = await activeRuntime.verify();
			ctx.ui.notify(
				`memory ${result.ok ? "ok" : "error"}: ${result.backend} ${result.dataDir}`,
				result.ok ? "info" : "error",
			);
		},
	});

	pi.on("before_agent_start", async (event, ctx) => {
		const runtime = await getRuntime(ctx);
		const sessionKey = mapSessionToMemoryKey(ctx.sessionManager, ctx.cwd);
		const sessionId = getSessionId(ctx.sessionManager);
		lastPrompt = {
			text: event.prompt,
			startedAt: Date.now(),
			sessionKey,
			sessionId,
		};
		const recall = await runtime.recall({ userText: event.prompt, sessionKey });
		const systemContext = [event.systemPrompt, recall.appendSystemContext].filter(Boolean).join("\n\n");
		const result: BeforeAgentStartEventResult = { systemPrompt: systemContext || undefined };
		if (recall.prependContext) {
			result.message = {
				customType: "boostme-memory",
				content: recall.prependContext,
				display: true,
			};
		}
		return result;
	});

	pi.on("agent_end", async (event, ctx) => {
		const prompt = lastPrompt;
		lastPrompt = undefined;
		if (!prompt) return;
		try {
			const runtime = runtimes.get(prompt.sessionKey) ?? (await getRuntime(ctx));
			const assistantText = extractAssistantText(event.messages);
			const turn: MemoryCaptureTurn = {
				userText: prompt.text,
				assistantText,
				messages: event.messages,
				sessionKey: prompt.sessionKey,
				sessionId: prompt.sessionId,
				startedAt: prompt.startedAt,
			};
			await runtime.captureTurn(turn);
		} catch (err) {
			ctx.ui.notify(`memory capture failed: ${errorMessage(err)}`, "warning");
		}
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const sessionKey = mapSessionToMemoryKey(ctx.sessionManager, ctx.cwd);
		const runtime = runtimes.get(sessionKey);
		if (runtime) {
			await runtime.destroy();
			runtimes.delete(sessionKey);
		}
	});
}

function extractAssistantText(messages: unknown[]): string {
	const assistants = messages.filter(isAssistantLikeMessage);
	if (assistants.length === 0) return "";
	return assistants
		.map((message) => extractContentText(message.content))
		.filter((text) => text.length > 0)
		.join("\n");
}

function extractContentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter(isTextPart)
		.map((part) => part.text)
		.join("\n");
}

function isAssistantLikeMessage(message: unknown): message is AssistantLikeMessage {
	return typeof message === "object" && message !== null && (message as { role?: unknown }).role === "assistant";
}

function isTextPart(part: unknown): part is TextPart {
	return (
		typeof part === "object" &&
		part !== null &&
		(part as { type?: unknown }).type === "text" &&
		typeof (part as { text?: unknown }).text === "string"
	);
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

// Re-export FakeLLMRunnerFactory for tests that need a no-LLM factory.
export { FakeLLMRunnerFactory };
