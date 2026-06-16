import { getMemorySystemSection } from "../core/local-runtime.ts";
import { DefaultPiHostAdapter, type PiMemoryContext } from "../core/pi-host-adapter.ts";
import { DefaultMemoryRuntimeFactory } from "../core/runtime-factory.ts";
import { type PiToolRegistry, registerMemoryTools } from "../tools/definitions.ts";
import type { MemoryRuntime } from "../types.ts";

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

export default function registerBoostMemory(pi: PiExtensionApi): void {
	const host = new DefaultPiHostAdapter();
	let runtime: MemoryRuntime | undefined;
	let runtimeSessionKey: string | undefined;
	let lastPrompt: { text: string; startedAt: number; sessionKey: string; sessionId: string } | undefined;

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
		await runtime?.destroy();
		const factory = new DefaultMemoryRuntimeFactory(host.getConfig());
		runtime = factory.create(context);
		runtimeSessionKey = context.sessionKey;
		await runtime.initialize();
		return runtime;
	};

	registerMemoryTools(pi, () => getRuntime());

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
		const activeRuntime = await getRuntime(ctx);
		const context = host.getRuntimeContext(ctx);
		lastPrompt = {
			text: event.prompt,
			startedAt: Date.now(),
			sessionKey: context.sessionKey,
			sessionId: context.sessionId,
		};
		const recall = await activeRuntime.recallForPrompt(event.prompt, context);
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

	pi.on("agent_end", async (event) => {
		if (!lastPrompt || !runtime) {
			return;
		}
		const assistantText = extractAssistantText(event.messages);
		await runtime.captureTurn({
			userText: lastPrompt.text,
			assistantText,
			messages: event.messages,
			sessionKey: lastPrompt.sessionKey,
			sessionId: lastPrompt.sessionId,
			startedAt: lastPrompt.startedAt,
		});
	});

	pi.on("session_shutdown", async () => {
		await runtime?.destroy();
		runtime = undefined;
		runtimeSessionKey = undefined;
		lastPrompt = undefined;
	});
}

function extractAssistantText(messages: unknown[]): string {
	const latestAssistant = messages.filter(isAssistantLikeMessage).at(-1);
	if (!latestAssistant || !Array.isArray(latestAssistant.content)) {
		return "";
	}
	return latestAssistant.content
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
