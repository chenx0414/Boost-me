import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import registerBoostMemory from "../src/extension/register.ts";
import type { PiToolDefinition } from "../src/tools/definitions.ts";

interface TestContext {
	cwd: string;
	sessionManager: {
		getSessionFile(): string;
		getSessionId(): string;
	};
	ui: {
		notify(message: string): void;
	};
}

interface TestCommand {
	handler(args: string, ctx: TestContext): Promise<void>;
}

type Handler = (event: unknown, ctx: TestContext) => Promise<unknown> | unknown;

let dataDir = "";
let previousMemoryDir: string | undefined;

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "pi-memory-extension-"));
	previousMemoryDir = process.env.BOOSTME_MEMORY_DIR;
	process.env.BOOSTME_MEMORY_DIR = dataDir;
});

afterEach(async () => {
	if (previousMemoryDir === undefined) {
		delete process.env.BOOSTME_MEMORY_DIR;
	} else {
		process.env.BOOSTME_MEMORY_DIR = previousMemoryDir;
	}
	await rm(dataDir, { recursive: true, force: true });
});

describe("Boost-me memory extension", () => {
	it("registers tools, injects memory context, captures turns, and cleans up", async () => {
		const handlers = new Map<string, Handler[]>();
		const tools: PiToolDefinition[] = [];
		const commands = new Map<string, TestCommand>();
		const notifications: string[] = [];
		const pi = {
			on: (event: string, handler: Handler) => {
				handlers.set(event, [...(handlers.get(event) ?? []), handler]);
			},
			registerTool: (tool: PiToolDefinition) => {
				tools.push(tool);
			},
			registerCommand: (name: string, command: TestCommand) => {
				commands.set(name, command);
			},
		};
		const ctx = {
			cwd: dataDir,
			sessionManager: {
				getSessionFile: () => join(dataDir, "agent", "sessions", "session.jsonl"),
				getSessionId: () => "session-id",
			},
			ui: {
				notify: (message: string) => {
					notifications.push(message);
				},
			},
		};

		registerBoostMemory(pi as unknown as Parameters<typeof registerBoostMemory>[0]);

		expect(tools.map((tool) => tool.name)).toContain("memory_search");
		expect(commands.has("memory")).toBe(true);

		const beforeAgentStart = handlers.get("before_agent_start")?.[0];
		const agentEnd = handlers.get("agent_end")?.[0];
		const sessionShutdown = handlers.get("session_shutdown")?.[0];
		expect(beforeAgentStart).toBeDefined();
		expect(agentEnd).toBeDefined();
		expect(sessionShutdown).toBeDefined();

		const firstRecall = await beforeAgentStart?.(
			{ prompt: "Remember codename amber.", systemPrompt: "base", systemPromptOptions: {} },
			ctx,
		);
		expect(firstRecall).toMatchObject({ systemPrompt: expect.stringContaining("<memory_layers>") });

		const messages: unknown[] = [
			{
				role: "assistant",
				content: [{ type: "text", text: "Noted codename amber." }],
				timestamp: Date.now(),
			},
		];
		await agentEnd?.({ messages }, ctx);

		const secondRecall = await beforeAgentStart?.(
			{ prompt: "What was amber?", systemPrompt: "base", systemPromptOptions: {} },
			ctx,
		);
		expect(secondRecall).toMatchObject({
			message: {
				customType: "boostme-memory",
				content: expect.stringContaining("codename amber"),
			},
		});

		await commands.get("memory")?.handler("", ctx);
		expect(notifications[0]).toContain("memory ok");

		await sessionShutdown?.({ reason: "quit" }, ctx);
	});
});
