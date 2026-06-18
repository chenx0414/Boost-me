import type { AssistantMessage, Model, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { streamSimpleMock, getModelMock } = vi.hoisted(() => ({
	streamSimpleMock: vi.fn(),
	getModelMock: vi.fn(),
}));

vi.mock("@earendil-works/pi-ai", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@earendil-works/pi-ai")>();
	return {
		...actual,
		streamSimple: streamSimpleMock,
		getModel: getModelMock,
	};
});

import { FakeLLMRunner } from "../src/pi/fake-llm-runner.ts";
import { PiLLMRunner } from "../src/pi/llm-runner.ts";

function makeModel(): Model<"openai-completions"> {
	return {
		id: "gpt-4o-mini",
		name: "GPT-4o mini",
		api: "openai-completions",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 16384,
	};
}

function makeAssistantMessage(opts: {
	text: string;
	toolCalls?: ToolCall[];
	stopReason: "stop" | "length" | "toolUse" | "error" | "aborted";
}): AssistantMessage {
	return {
		role: "assistant",
		content: [
			...((opts.text ? [{ type: "text", text: opts.text } as const] : []) as Array<{ type: "text"; text: string }>),
			...(opts.toolCalls ?? []),
		] as AssistantMessage["content"],
		api: "openai-completions",
		provider: "openai",
		model: "gpt-4o-mini",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: opts.stopReason,
		timestamp: Date.now(),
	};
}

/**
 * Build a fake stream object with a `.result()` method.
 * PiLLMRunner uses `streamSimple(...).result()` to get the final AssistantMessage
 * (matching `completeSimple` pattern in packages/ai).
 */
function fakeStream(message: AssistantMessage): { result: () => Promise<AssistantMessage> } {
	return { result: () => Promise.resolve(message) };
}

function textStream(text: string, stopReason: "stop" | "length" = "stop"): { result: () => Promise<AssistantMessage> } {
	return fakeStream(makeAssistantMessage({ text, stopReason }));
}

function toolUseStream(text: string, toolCalls: ToolCall[]): { result: () => Promise<AssistantMessage> } {
	return fakeStream(makeAssistantMessage({ text, toolCalls, stopReason: "toolUse" }));
}

function errorStream(message: string): { result: () => Promise<AssistantMessage> } {
	return { result: () => Promise.reject(new Error(message)) };
}

/** Build a stream where AssistantMessage.stopReason === "error" but result() resolves. */
function errorStopReasonStream(errorMessage: string | undefined): { result: () => Promise<AssistantMessage> } {
	const message = makeAssistantMessage({ text: "", stopReason: "error" });
	if (errorMessage !== undefined) {
		message.errorMessage = errorMessage;
	}
	return { result: () => Promise.resolve(message) };
}

function makeRunner(opts: Partial<ConstructorParameters<typeof PiLLMRunner>[0]> = {}): PiLLMRunner {
	return new PiLLMRunner({
		provider: "openai",
		modelId: "gpt-4o-mini",
		apiKey: "sk-test",
		enableTools: false,
		...opts,
	});
}

describe("PiLLMRunner (packages/ai facade + tool-call loop)", () => {
	beforeEach(() => {
		streamSimpleMock.mockReset();
		getModelMock.mockReset();
		getModelMock.mockReturnValue(makeModel());
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("enableTools=false (refactored path)", () => {
		it("constructs without throwing", () => {
			expect(makeRunner()).toBeDefined();
		});

		it("run() returns concatenated text from streamSimple", async () => {
			streamSimpleMock.mockReturnValueOnce(textStream("hello from packages/ai"));
			const runner = makeRunner();
			const result = await runner.run({ prompt: "test prompt", taskId: "t1" });
			expect(result).toBe("hello from packages/ai");
		});

		it("run() calls getModel with the configured provider and modelId", async () => {
			streamSimpleMock.mockReturnValueOnce(textStream("ok"));
			const runner = makeRunner({ provider: "anthropic", modelId: "claude-sonnet-4-5" });
			await runner.run({ prompt: "x", taskId: "t1" });
			expect(getModelMock).toHaveBeenCalledWith("anthropic", "claude-sonnet-4-5");
		});

		it("run() throws when streamSimple rejects", async () => {
			streamSimpleMock.mockReturnValueOnce(errorStream("network down"));
			const runner = makeRunner();
			await expect(runner.run({ prompt: "x", taskId: "t1" })).rejects.toThrow(/network down/);
		});

		it("run() passes apiKey override to streamSimple options", async () => {
			streamSimpleMock.mockReturnValueOnce(textStream("ok"));
			const runner = makeRunner({ apiKey: "sk-explicit" });
			await runner.run({ prompt: "x", taskId: "t1" });
			const opts = streamSimpleMock.mock.calls[0]?.[2] as { apiKey?: string } | undefined;
			expect(opts).toMatchObject({ apiKey: "sk-explicit" });
		});

		it("run() with no apiKey does not pass apiKey option (env fallback)", async () => {
			streamSimpleMock.mockReturnValueOnce(textStream("ok"));
			const runner = makeRunner({ apiKey: undefined });
			await runner.run({ prompt: "x", taskId: "t1" });
			const opts = streamSimpleMock.mock.calls[0]?.[2] as { apiKey?: string } | undefined;
			expect(opts).not.toHaveProperty("apiKey");
		});

		it("run() with systemPrompt uses Context.systemPrompt field (not 'system')", async () => {
			streamSimpleMock.mockReturnValueOnce(textStream("ok"));
			const runner = makeRunner();
			await runner.run({ prompt: "user prompt", systemPrompt: "you are helpful", taskId: "t1" });
			const ctx = streamSimpleMock.mock.calls[0]?.[1] as {
				systemPrompt?: string;
				system?: string;
				messages: unknown[];
			};
			expect(ctx).toHaveProperty("systemPrompt", "you are helpful");
			expect(ctx).not.toHaveProperty("system");
			expect(ctx.messages).toEqual([{ role: "user", content: "user prompt", timestamp: expect.any(Number) }]);
		});

		it("run() with enableTools=false does not pass tools in context", async () => {
			streamSimpleMock.mockReturnValueOnce(textStream("ok"));
			const runner = makeRunner({ enableTools: false });
			await runner.run({ prompt: "x", taskId: "t1" });
			const ctx = streamSimpleMock.mock.calls[0]?.[1] as { tools?: unknown };
			expect(ctx.tools).toBeUndefined();
		});
	});

	describe("enableTools=true (tool-call loop)", () => {
		const readFileCall: ToolCall = {
			type: "toolCall",
			id: "tc-1",
			name: "read_file",
			arguments: { path: "config.json" },
		};

		it("happy path: single read_file tool call → result fed back → final text", async () => {
			streamSimpleMock
				.mockReturnValueOnce(toolUseStream("", [readFileCall]))
				.mockReturnValueOnce(textStream("file says X"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "read config", taskId: "t1", workspaceDir: "/tmp" });
			expect(result).toBe("file says X");
			expect(streamSimpleMock).toHaveBeenCalledTimes(2);

			// second call's context.messages should contain user + assistant + toolResult
			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as {
				messages: Array<{ role: string; content?: unknown; toolCallId?: string }>;
			};
			expect(secondCtx.messages.length).toBeGreaterThanOrEqual(3);
			expect(secondCtx.messages[0]?.role).toBe("user");
			expect(secondCtx.messages[1]?.role).toBe("assistant");
			expect(secondCtx.messages[2]?.role).toBe("toolResult");
			expect(secondCtx.messages[2]?.toolCallId).toBe("tc-1");
		});

		it("multi-step: 2 sequential tool calls then final text", async () => {
			const tc1: ToolCall = { type: "toolCall", id: "tc-1", name: "read_file", arguments: { path: "a.txt" } };
			const tc2: ToolCall = {
				type: "toolCall",
				id: "tc-2",
				name: "write_to_file",
				arguments: { path: "b.txt", content: "hello" },
			};
			streamSimpleMock
				.mockReturnValueOnce(toolUseStream("", [tc1]))
				.mockReturnValueOnce(toolUseStream("", [tc2]))
				.mockReturnValueOnce(textStream("done"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" });
			expect(result).toBe("done");
			expect(streamSimpleMock).toHaveBeenCalledTimes(3);
		});

		it("sandbox violation: read_file with ../etc/passwd → isError result fed back", async () => {
			const badPath: ToolCall = {
				type: "toolCall",
				id: "tc-1",
				name: "read_file",
				arguments: { path: "../etc/passwd" },
			};
			streamSimpleMock
				.mockReturnValueOnce(toolUseStream("", [badPath]))
				.mockReturnValueOnce(textStream("I can't read that."));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp/workspace" });
			expect(result).toBe("I can't read that.");

			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as { messages: Array<ToolResultMessage> };
			const toolResult = secondCtx.messages[2] as ToolResultMessage;
			expect(toolResult.role).toBe("toolResult");
			expect(toolResult.isError).toBe(true);
		});

		it("argument validation: write_to_file with non-string path → isError result", async () => {
			const badArgs: ToolCall = {
				type: "toolCall",
				id: "tc-1",
				name: "write_to_file",
				arguments: { path: 123, content: "x" } as unknown as Record<string, unknown>,
			};
			streamSimpleMock.mockReturnValueOnce(toolUseStream("", [badArgs])).mockReturnValueOnce(textStream("ok"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" });
			expect(result).toBe("ok");

			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as { messages: Array<ToolResultMessage> };
			expect(secondCtx.messages[2]?.isError).toBe(true);
		});

		it("max iterations exceeded: LLM keeps calling tools → silent finish with accumulated text", async () => {
			const tc: ToolCall = { type: "toolCall", id: "tc-loop", name: "read_file", arguments: { path: "x" } };
			// streamSimple returns 20+ tool-use responses, then we verify loop exits at 20
			for (let i = 0; i < 21; i++) {
				streamSimpleMock.mockReturnValueOnce(toolUseStream(`step ${i} `, [tc]));
			}

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" });
			expect(streamSimpleMock).toHaveBeenCalledTimes(20); // MAX_TOOL_ITERATIONS
			expect(result).toContain("step");
		});

		it("stream error: streamSimple rejects → throws", async () => {
			streamSimpleMock.mockReturnValueOnce(errorStream("connection reset"));

			const runner = makeRunner({ enableTools: true });
			await expect(runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" })).rejects.toThrow(
				/connection reset/,
			);
		});

		it("stream error: AssistantMessage with stopReason=error and errorMessage → throws", async () => {
			streamSimpleMock.mockReturnValueOnce(errorStopReasonStream("upstream timeout"));

			const runner = makeRunner({ enableTools: true });
			await expect(runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" })).rejects.toThrow(
				/upstream timeout/,
			);
		});

		it("stream error: AssistantMessage with stopReason=error but no errorMessage → throws default message", async () => {
			streamSimpleMock.mockReturnValueOnce(errorStopReasonStream(undefined));

			const runner = makeRunner({ enableTools: true });
			await expect(runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" })).rejects.toThrow(
				/LLM call failed/,
			);
		});

		it("no tool calls: LLM responds with text only → returns text immediately", async () => {
			streamSimpleMock.mockReturnValueOnce(textStream("just text"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" });
			expect(result).toBe("just text");
			expect(streamSimpleMock).toHaveBeenCalledTimes(1);
		});

		it("read_file actually reads workspace file (real fs in workspaceDir)", async () => {
			const { mkdtempSync, writeFileSync } = await import("node:fs");
			const { tmpdir } = await import("node:os");
			const { join } = await import("node:path");
			const ws = mkdtempSync(join(tmpdir(), "llm-runner-test-"));
			writeFileSync(join(ws, "data.txt"), "real file content");

			const readCall: ToolCall = {
				type: "toolCall",
				id: "tc-1",
				name: "read_file",
				arguments: { path: "data.txt" },
			};
			streamSimpleMock.mockReturnValueOnce(toolUseStream("", [readCall])).mockReturnValueOnce(textStream("got it"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: ws });
			expect(result).toBe("got it");

			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as { messages: Array<ToolResultMessage> };
			const tr = secondCtx.messages[2] as ToolResultMessage;
			expect(tr.isError).toBeFalsy();
			const text = (tr.content[0] as { type: "text"; text: string }).text;
			expect(text).toBe("real file content");
		});

		it("read_file file not found → JSON error → isError: true", async () => {
			const { mkdtempSync } = await import("node:fs");
			const { tmpdir } = await import("node:os");
			const { join } = await import("node:path");
			const ws = mkdtempSync(join(tmpdir(), "llm-runner-test-"));

			const readCall: ToolCall = {
				type: "toolCall",
				id: "tc-1",
				name: "read_file",
				arguments: { path: "missing.txt" },
			};
			streamSimpleMock.mockReturnValueOnce(toolUseStream("", [readCall])).mockReturnValueOnce(textStream("ok"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: ws });
			expect(result).toBe("ok");

			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as { messages: Array<ToolResultMessage> };
			const tr = secondCtx.messages[2] as ToolResultMessage;
			expect(tr.isError).toBe(true);
			const text = (tr.content[0] as { type: "text"; text: string }).text;
			const parsed = JSON.parse(text) as { error: string };
			expect(parsed.error).toMatch(/ENOENT|no such file/i);
		});

		it("unknown tool name → isError: true with 'Unknown tool' message", async () => {
			const unknownCall: ToolCall = { type: "toolCall", id: "tc-1", name: "dangerous_tool", arguments: {} };
			streamSimpleMock.mockReturnValueOnce(toolUseStream("", [unknownCall])).mockReturnValueOnce(textStream("ok"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" });
			expect(result).toBe("ok");

			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as { messages: Array<ToolResultMessage> };
			const tr = secondCtx.messages[2] as ToolResultMessage;
			expect(tr.isError).toBe(true);
			expect((tr.content[0] as { type: "text"; text: string }).text).toContain("Unknown tool");
		});

		it("replace_in_file with non-existent old_str → isError: true", async () => {
			const { mkdtempSync, writeFileSync } = await import("node:fs");
			const { tmpdir } = await import("node:os");
			const { join } = await import("node:path");
			const ws = mkdtempSync(join(tmpdir(), "llm-runner-test-"));
			writeFileSync(join(ws, "f.txt"), "hello");

			const replaceCall: ToolCall = {
				type: "toolCall",
				id: "tc-1",
				name: "replace_in_file",
				arguments: { path: "f.txt", old_str: "NONEXISTENT", new_str: "X" },
			};
			streamSimpleMock.mockReturnValueOnce(toolUseStream("", [replaceCall])).mockReturnValueOnce(textStream("ok"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: ws });
			expect(result).toBe("ok");

			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as { messages: Array<ToolResultMessage> };
			const tr = secondCtx.messages[2] as ToolResultMessage;
			expect(tr.isError).toBe(true);
		});

		it("replace_in_file with empty old_str → isError: true (caught by schema validation)", async () => {
			const replaceCall: ToolCall = {
				type: "toolCall",
				id: "tc-1",
				name: "replace_in_file",
				arguments: { path: "f.txt", old_str: "", new_str: "X" },
			};
			streamSimpleMock.mockReturnValueOnce(toolUseStream("", [replaceCall])).mockReturnValueOnce(textStream("ok"));

			const runner = makeRunner({ enableTools: true });
			const result = await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" });
			expect(result).toBe("ok");

			const secondCtx = streamSimpleMock.mock.calls[1]?.[1] as { messages: Array<ToolResultMessage> };
			const tr = secondCtx.messages[2] as ToolResultMessage;
			expect(tr.isError).toBe(true);
		});
	});
});

describe("PiLLMRunnerFactory", () => {
	beforeEach(() => {
		streamSimpleMock.mockReset();
		getModelMock.mockReset();
		getModelMock.mockReturnValue(makeModel());
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("createRunner() defaults enableTools to false", async () => {
		const { PiLLMRunnerFactory } = await import("../src/pi/llm-runner.ts");
		const factory = new PiLLMRunnerFactory({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
		});
		const runner = factory.createRunner();
		expect(runner).toBeDefined();
	});

	it("createRunner({ enableTools: true }) preserves default opts and exposes tools", async () => {
		streamSimpleMock.mockReturnValueOnce(textStream("ok"));
		const { PiLLMRunnerFactory } = await import("../src/pi/llm-runner.ts");
		const factory = new PiLLMRunnerFactory({
			provider: "anthropic",
			modelId: "claude-sonnet-4-5",
			apiKey: "sk-anthropic",
		});
		const runner = factory.createRunner({ enableTools: true });
		await runner.run({ prompt: "x", taskId: "t1", workspaceDir: "/tmp" });
		expect(getModelMock).toHaveBeenCalledWith("anthropic", "claude-sonnet-4-5");
		const ctx = streamSimpleMock.mock.calls[0]?.[1] as { tools?: unknown };
		expect(ctx.tools).toBeDefined();
	});
});

describe("FakeLLMRunner (unchanged)", () => {
	it("returns configured string", async () => {
		const runner = new FakeLLMRunner("hello");
		expect(await runner.run({ prompt: "x", taskId: "t1" })).toBe("hello");
	});
});
