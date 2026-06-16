import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PiMemoryContext } from "../src/core/pi-host-adapter.ts";
import { DefaultPiHostAdapter } from "../src/core/pi-host-adapter.ts";

let dataDir = "";
let adapter: DefaultPiHostAdapter;
let previousMemoryDir: string | undefined;

beforeEach(async () => {
	dataDir = await mkdtemp(join(tmpdir(), "pi-memory-host-"));
	previousMemoryDir = process.env.BOOSTME_MEMORY_DIR;
	process.env.BOOSTME_MEMORY_DIR = dataDir;
	adapter = new DefaultPiHostAdapter({ ...process.env, BOOSTME_MEMORY_DIR: dataDir });
});

afterEach(async () => {
	if (previousMemoryDir === undefined) {
		delete process.env.BOOSTME_MEMORY_DIR;
	} else {
		process.env.BOOSTME_MEMORY_DIR = previousMemoryDir;
	}
	await rm(dataDir, { recursive: true, force: true });
});

function makeContext(): PiMemoryContext {
	return {
		cwd: dataDir,
		sessionManager: {
			getSessionFile: () => join(dataDir, "agent", "sessions", "session.jsonl"),
			getSessionId: () => "session-id",
		},
	};
}

describe("DefaultPiHostAdapter skill operations", () => {
	it("writes and reads back a valid skill name", async () => {
		const ctx = makeContext();
		await adapter.writeSkill(ctx, "weather", "# Weather\n\nForecast notes");

		const read = await adapter.readSkill(ctx, "weather");
		expect(read).toBe("# Weather\n\nForecast notes");
	});

	it("rejects skill names containing path separators", async () => {
		const ctx = makeContext();
		await expect(adapter.writeSkill(ctx, "../etc/passwd", "pwn")).rejects.toThrow(/invalid name/i);
		expect(await adapter.readSkill(ctx, "../etc/passwd")).toBeUndefined();
	});

	it("rejects skill names containing nested segments", async () => {
		const ctx = makeContext();
		await expect(adapter.writeSkill(ctx, "skills/foo", "pwn")).rejects.toThrow(/invalid name/i);
	});

	it("rejects empty or whitespace-only skill names", async () => {
		const ctx = makeContext();
		await expect(adapter.writeSkill(ctx, "", "x")).rejects.toThrow(/invalid name/i);
		await expect(adapter.writeSkill(ctx, " ", "x")).rejects.toThrow(/invalid name/i);
	});

	it("readSkill returns undefined for missing skills", async () => {
		const ctx = makeContext();
		expect(await adapter.readSkill(ctx, "missing-skill")).toBeUndefined();
	});
});

describe("DefaultPiHostAdapter runtime context", () => {
	it("builds a runtime context from the Pi memory context", () => {
		const ctx = makeContext();
		const runtimeCtx = adapter.getRuntimeContext(ctx);

		expect(runtimeCtx.sessionId).toBe("session-id");
		expect(runtimeCtx.workspaceDir).toBe(dataDir);
		expect(runtimeCtx.dataDir).toBe(dataDir);
	});

	it("falls back to ~/.pi/agent when session file is missing", async () => {
		const adapterWithFallback = new DefaultPiHostAdapter({
			...process.env,
			BOOSTME_MEMORY_DIR: dataDir,
			HOME: dataDir,
		});
		const ctx: PiMemoryContext = {
			cwd: dataDir,
			sessionManager: {
				getSessionFile: () => undefined,
				getSessionId: () => "session-id-no-file",
			},
		};
		const userContext = await adapterWithFallback.readUserContext(ctx);
		expect(userContext).toBe("");
	});

	it("reads USER.md and SOUL.md from the inferred agentDir", async () => {
		const agentDir = join(dataDir, "agent");
		await mkdir(agentDir, { recursive: true });
		await writeFile(join(agentDir, "USER.md"), "user info", "utf8");
		await writeFile(join(agentDir, "SOUL.md"), "soul info", "utf8");

		const ctx = makeContext();
		const userContext = await adapter.readUserContext(ctx);
		expect(userContext).toContain("user info");
		expect(userContext).toContain("soul info");
	});

	it("returns the current time and timezone", () => {
		const now = adapter.getCurrentTime();
		expect(now).toBeInstanceOf(Date);
		expect(typeof adapter.getTimeZone()).toBe("string");
	});

	it("runLLM is a placeholder that returns the prompt", async () => {
		expect(await adapter.runLLM("hello")).toBe("hello");
	});
});
