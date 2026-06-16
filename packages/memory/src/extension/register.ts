import { loadMemoryConfig, toTdaiConfig } from "../config.ts";
import { getMemorySystemSection } from "../core/local-runtime.ts";
import { DefaultPiHostAdapter, type PiMemoryContext } from "../core/pi-host-adapter.ts";
import { DefaultMemoryRuntimeFactory } from "../core/runtime-factory.ts";
import { FakeLLMRunnerFactory } from "../pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../pi/host-adapter.ts";
import { TdaiCoreRuntime } from "../runtime/tdai-core-runtime.ts";
import type { Logger } from "../tencent/core/types.ts";
import { type PiToolRegistry, registerMemoryTools } from "../tools/definitions.ts";
import { registerTdaiTools } from "../tools/tdai-definitions.ts";
import type { MemoryCaptureTurn, MemoryRecallResult, MemoryRuntime, MemoryRuntimeContext } from "../types.ts";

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

interface PiCommandContext extends PiMemoryContext {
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

export default function registerBoostMemory(pi: PiExtensionApi): void {
	const host = new DefaultPiHostAdapter();
	let runtime: MemoryRuntime | undefined;
	let runtimeSessionKey: string | undefined;
	let runtimeInitPromise: Promise<MemoryRuntime> | undefined;
	let tdaiRuntime: TdaiCoreRuntime | undefined;
	let tdaiRuntimeSessionKey: string | undefined;
	let tdaiRuntimeInitPromise: Promise<TdaiCoreRuntime> | undefined;
	let lastPrompt: CapturedPrompt | undefined;

	const getRuntime = async (ctx?: PiCommandContext): Promise<MemoryRuntime> => {
		if (!ctx && runtime) {
			return runtime;
		}
		if (!ctx) {
			throw new Error("Memory runtime is not initialized yet");
		}
		const context = host.getRuntimeContext(ctx);
		if (runtime && runtimeSessionKey === context.sessionKey) {
			return runtime;
		}
		if (runtimeInitPromise) {
			return runtimeInitPromise;
		}
		runtimeInitPromise = (async () => {
			try {
				await runtime?.destroy();
				const factory = new DefaultMemoryRuntimeFactory(host.getConfig());
				const next = factory.create(context);
				runtime = next;
				runtimeSessionKey = context.sessionKey;
				await next.initialize();
				return next;
			} finally {
				runtimeInitPromise = undefined;
			}
		})();
		return runtimeInitPromise;
	};

	const getTdaiRuntime = async (ctx: PiCommandContext): Promise<TdaiCoreRuntime> => {
		const context = host.getRuntimeContext(ctx);
		if (tdaiRuntime && tdaiRuntimeSessionKey === context.sessionKey) {
			return tdaiRuntime;
		}
		if (tdaiRuntimeInitPromise) {
			return tdaiRuntimeInitPromise;
		}
		tdaiRuntimeInitPromise = (async () => {
			try {
				await tdaiRuntime?.destroy();
				const next = createTdaiCoreRuntime(context);
				tdaiRuntime = next;
				tdaiRuntimeSessionKey = context.sessionKey;
				await next.initialize();
				return next;
			} finally {
				tdaiRuntimeInitPromise = undefined;
			}
		})();
		return tdaiRuntimeInitPromise;
	};

	registerMemoryTools(pi, () => getRuntime());
	registerTdaiTools(pi, () => getTdaiRuntime(pi as never));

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
		// Initialize the v1 LocalMemoryRuntime (for 22 tools) eagerly so that
		// the subsequent agent_end can rely on `runtime` being set.
		await getRuntime(ctx);
		const context = host.getRuntimeContext(ctx);
		lastPrompt = {
			text: event.prompt,
			startedAt: Date.now(),
			sessionKey: context.sessionKey,
			sessionId: context.sessionId,
		};
		// Recall strategy:
		// 1. Try TdaiCoreRuntime first (L1/L2/L3 pipeline; empty until L1
		//    extraction kicks in).
		// 2. If TdaiCore returns no prependContext, fall back to the v1
		//    LocalMemoryRuntime's keyword-based recall so the agent still
		//    gets useful context from freshly imported files.
		// 3. The system-context block (memory layers / symbolic short-term /
		//    five stages) is always included regardless of recall result.
		let recall: MemoryRecallResult = {};
		try {
			const tdai = await getTdaiRuntime(ctx);
			recall = await tdai.recall({ userText: event.prompt, sessionKey: context.sessionKey });
		} catch {
			// TdaiCore unavailable; rely on LocalMemoryRuntime below.
		}
		if (!recall.prependContext && !recall.appendSystemContext) {
			try {
				const activeRuntime = await getRuntime(ctx);
				recall = await activeRuntime.recallForPrompt(event.prompt, context);
			} catch {
				// Both runtimes failed; keep empty recall.
			}
		}
		const systemContext = [event.systemPrompt, getMemorySystemSection(), recall.appendSystemContext]
			.filter(Boolean)
			.join("\n\n");
		const result: BeforeAgentStartEventResult = { systemPrompt: systemContext };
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
		if (!prompt || !runtime) {
			return;
		}
		try {
			const assistantText = extractAssistantText(event.messages);
			const turn: MemoryCaptureTurn = {
				userText: prompt.text,
				assistantText,
				messages: event.messages,
				sessionKey: prompt.sessionKey,
				sessionId: prompt.sessionId,
				startedAt: prompt.startedAt,
			};
			// Capture to BOTH runtimes: LocalMemoryRuntime keeps the v1
			// 22-tool surface populated; TdaiCoreRuntime feeds the L0->L1->L2->L3
			// pipeline (so recall later benefits from extracted atoms).
			await runtime.captureTurn(turn);
			try {
				const tdai = await getTdaiRuntime(ctx);
				await tdai.captureTurn(turn);
			} catch (err) {
				ctx.ui.notify(`tdai capture failed: ${errorMessage(err)}`, "warning");
			}
		} catch (error) {
			ctx.ui.notify(`memory capture failed: ${errorMessage(error)}`, "warning");
		}
	});

	pi.on("session_shutdown", async () => {
		await Promise.allSettled([runtime?.destroy(), tdaiRuntime?.destroy()]);
		runtime = undefined;
		tdaiRuntime = undefined;
		runtimeSessionKey = undefined;
		tdaiRuntimeSessionKey = undefined;
		lastPrompt = undefined;
	});
}

function createTdaiCoreRuntime(context: MemoryRuntimeContext): TdaiCoreRuntime {
	const llmFactory = new FakeLLMRunnerFactory();
	const noopLogger: Logger = {
		debug: () => {},
		info: () => {},
		warn: (...args: unknown[]) => console.warn(...args),
		error: (...args: unknown[]) => console.error(...args),
	};
	const hostAdapter = new PiHostAdapter({
		dataDir: context.dataDir,
		llmFactory,
		logger: noopLogger,
		defaultUserId: context.userId,
	});
	const config = toTdaiConfig(loadMemoryConfig());
	return new TdaiCoreRuntime({ context, hostAdapter, llmFactory, config });
}

function extractAssistantText(messages: unknown[]): string {
	const assistants = messages.filter(isAssistantLikeMessage);
	if (assistants.length === 0) {
		return "";
	}
	return assistants
		.map((message) => extractContentText(message.content))
		.filter((text) => text.length > 0)
		.join("\n");
}

function extractContentText(content: unknown): string {
	if (typeof content === "string") {
		return content;
	}
	if (!Array.isArray(content)) {
		return "";
	}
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
