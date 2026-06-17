/**
 * IPC handlers for the AGENT page (req-10).
 *
 * Tests:
 *   - `agent:list` returns the registry verbatim.
 *   - `agent:launch` delegates to AgentService and returns the
 *     launched status.
 *   - `agent:status` returns the current status (no spawn).
 *   - `agent:stop-all` calls AgentService.stopAll and returns ok.
 *   - `agent:files:read` / `agent:files:write` go through the
 *     shared helper with the homedir injected by the deps.
 *   - Missing service short-circuits to an err envelope (mirrors
 *     the LlmConfigService pattern).
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleIpc, type IpcMainLike } from "../../src/main/ipc";
import { AgentService } from "../../src/main/agent-service";
import { IPC, type AgentLaunchStatus } from "../../src/shared/api";

function makeFakeIpc(): IpcMainLike & { handlers: Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown> } {
	const handlers = new Map<string, (e: unknown, ...args: unknown[]) => Promise<unknown> | unknown>();
	return {
		handlers,
		handle(channel, listener) {
			handlers.set(channel, listener);
		},
	};
}

function makeFakeClient(): Parameters<typeof handleIpc>[0]["client"] {
	return {
		listSessions: vi.fn(async () => []),
		createSession: vi.fn(),
		openSession: vi.fn(),
		deleteSession: vi.fn(),
		renameSession: vi.fn(),
		getStatus: vi.fn(() => ({ provider: null, modelId: null, thinkingLevel: null, sessionId: null, sessionFile: null, hasCredential: false })),
		getHistory: vi.fn(),
		prompt: vi.fn(),
		abort: vi.fn(),
		onUpdate: vi.fn(() => () => undefined),
		reloadUserSoul: vi.fn(async () => null),
		listAvailableModels: vi.fn(async () => []),
		setActiveModel: vi.fn(async () => undefined),
		getActiveModelInfo: vi.fn(() => ({ provider: null, modelId: null, thinkingLevel: null })),
		reloadModelsJson: vi.fn(async () => undefined),
		dispose: vi.fn(),
	} as never;
}

function makeFakeStore(): Parameters<typeof handleIpc>[0]["store"] {
	return {
		list: vi.fn(async () => []),
		create: vi.fn(),
		setActive: vi.fn(),
		delete: vi.fn(),
		rename: vi.fn(),
		getActive: vi.fn(() => null),
		initialize: vi.fn(async () => undefined),
	} as never;
}

let homedir: string;
let agent: AgentService;

beforeEach(() => {
	homedir = mkdtempSync(join(tmpdir(), "boost-me-ipc-agent-"));
	// Build a fake agentpoker project that satisfies the pre-flight
	// check (package.json + node_modules + .env.local with DATABASE_URL).
	const projectDir = join(homedir, "agentpoker");
	mkdirSync(join(projectDir, "node_modules"), { recursive: true });
	writeFileSync(join(projectDir, "package.json"), '{"name":"agentpoker"}');
	writeFileSync(join(projectDir, ".env.local"), "DATABASE_URL=postgres://test\n");
	agent = new AgentService({
		// Always-ready probe — we only test the IPC plumbing here.
		fetchImpl: vi.fn(async () => ({ ok: true } as Response)) as unknown as typeof fetch,
		readinessTimeoutMs: 200,
		readinessPollMs: 50,
		overrideAgents: [{
			id: "agentpoker",
			kind: "agentpoker",
			name: "德州扑克选手",
			eyebrow: "AGENT 01 / Poker Player",
			description: "test",
			projectDir,
			devPort: 3000,
			requiredEnvVars: ["DATABASE_URL"],
		}],
	});
});

afterEach(() => {
	rmSync(homedir, { recursive: true, force: true });
	agent.stopAll();
});

describe("IPC handlers — AGENT page (req-10)", () => {
	it("agent:list returns the registry (one entry: agentpoker)", async () => {
		const ipc = makeFakeIpc();
		handleIpc({ store: makeFakeStore(), client: makeFakeClient(), ipc, homedir, agent });
		const handler = ipc.handlers.get(IPC.AgentList);
		const result = (await handler?.({}, undefined)) as { ok: true; data: { agents: Array<{ id: string; kind: string }> } };
		expect(result.ok).toBe(true);
		expect(result.data.agents.map((a) => a.id)).toEqual(["agentpoker"]);
		expect(result.data.agents[0]?.kind).toBe("agentpoker");
	});

	it("agent:launch delegates to AgentService.launchPoker and returns the status", async () => {
		const ipc = makeFakeIpc();
		handleIpc({ store: makeFakeStore(), client: makeFakeClient(), ipc, homedir, agent });
		const handler = ipc.handlers.get(IPC.AgentLaunch);
		const result = (await handler?.({}, "agentpoker")) as { ok: true; data: { status: AgentLaunchStatus } };
		expect(result.ok).toBe(true);
		expect(result.data.status.state).toBe("ready");
	});

	it("agent:status returns the current status without re-launching", async () => {
		const ipc = makeFakeIpc();
		handleIpc({ store: makeFakeStore(), client: makeFakeClient(), ipc, homedir, agent });
		const statusHandler = ipc.handlers.get(IPC.AgentStatus);
		const before = (await statusHandler?.({}, "agentpoker")) as { ok: true; data: { status: AgentLaunchStatus } };
		expect(before.data.status).toEqual({ state: "idle" });

		const launchHandler = ipc.handlers.get(IPC.AgentLaunch);
		await launchHandler?.({}, "agentpoker");
		const after = (await statusHandler?.({}, "agentpoker")) as { ok: true; data: { status: AgentLaunchStatus } };
		expect(after.data.status.state).toBe("ready");
	});

	it("agent:stop-all calls AgentService.stopAll", async () => {
		const ipc = makeFakeIpc();
		handleIpc({ store: makeFakeStore(), client: makeFakeClient(), ipc, homedir, agent });
		const launchHandler = ipc.handlers.get(IPC.AgentLaunch);
		await launchHandler?.({}, "agentpoker");
		const stopHandler = ipc.handlers.get(IPC.AgentStopAll);
		const result = (await stopHandler?.({}, undefined)) as { ok: true; data: true };
		expect(result.ok).toBe(true);
		expect(agent.getStatus("agentpoker").state).toBe("idle");
	});

	it("agent:files:read returns empty content + hasFile=false when nothing on disk", async () => {
		const ipc = makeFakeIpc();
		handleIpc({ store: makeFakeStore(), client: makeFakeClient(), ipc, homedir, agent });
		const handler = ipc.handlers.get(IPC.AgentFilesRead);
		const result = (await handler?.({}, "agentpoker")) as { ok: true; data: { userContextContent: string; agentSoulContent: string; status: { hasUserContext: boolean; hasAgentSoul: boolean }; userContextPath: string; agentSoulPath: string } };
		expect(result.ok).toBe(true);
		expect(result.data.userContextContent).toBe("");
		expect(result.data.agentSoulContent).toBe("");
		expect(result.data.status).toEqual({ hasUserContext: false, hasAgentSoul: false });
		expect(result.data.userContextPath).toContain("USER.md");
		expect(result.data.agentSoulPath).toContain("SOUL.md");
	});

	it("agent:files:write creates the per-agent file and reflects it on next read", async () => {
		const ipc = makeFakeIpc();
		handleIpc({ store: makeFakeStore(), client: makeFakeClient(), ipc, homedir, agent });

		const writeHandler = ipc.handlers.get(IPC.AgentFilesWrite);
		const writeResult = (await writeHandler?.({}, "agentpoker", { userContextContent: "u-test" })) as { ok: true; data: { status: { hasUserContext: boolean; hasAgentSoul: boolean } } };
		expect(writeResult.ok).toBe(true);
		expect(writeResult.data.status).toEqual({ hasUserContext: true, hasAgentSoul: false });

		const readHandler = ipc.handlers.get(IPC.AgentFilesRead);
		const readResult = (await readHandler?.({}, "agentpoker")) as { ok: true; data: { userContextContent: string; status: { hasUserContext: boolean } } };
		expect(readResult.data.userContextContent).toBe("u-test");
		expect(readResult.data.status.hasUserContext).toBe(true);
	});

	it("agent:launch / agent:status / agent:stop-all return err when service is not wired", async () => {
		const ipc = makeFakeIpc();
		handleIpc({ store: makeFakeStore(), client: makeFakeClient(), ipc, homedir });
		const launch = (await ipc.handlers.get(IPC.AgentLaunch)?.({}, "agentpoker")) as { ok: false; error: string };
		const status = (await ipc.handlers.get(IPC.AgentStatus)?.({}, "agentpoker")) as { ok: false; error: string };
		const stop = (await ipc.handlers.get(IPC.AgentStopAll)?.({}, undefined)) as { ok: false; error: string };
		expect(launch.ok).toBe(false);
		expect(launch.error).toMatch(/AgentService/);
		expect(status.ok).toBe(false);
		expect(stop.ok).toBe(false);
	});
});
