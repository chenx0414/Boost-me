import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeLLMRunnerFactory } from "../src/pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../src/pi/host-adapter.ts";
import type { Logger } from "../src/tencent/core/types.ts";

function makeLogger(): Logger {
	return {
		debug: () => {},
		info: () => {},
		warn: () => {},
		error: () => {},
	};
}

describe("PiHostAdapter (TdaiCore.HostAdapter impl)", () => {
	let dataDir: string;
	let skillDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "pi-host-adapter-"));
		skillDir = join(dataDir, "skills");
	});

	afterEach(async () => {
		await rm(dataDir, { recursive: true, force: true });
	});

	it("hostType is 'standalone' (Pi uses the standalone branch of TdaiCore.HostAdapter union)", () => {
		const adapter = new PiHostAdapter({ dataDir, llmFactory: new FakeLLMRunnerFactory(), logger: makeLogger() });
		expect(adapter.hostType).toBe("standalone");
	});

	it("getRuntimeContext returns RuntimeContext with dataDir, workspaceDir, platform='pi'", () => {
		const adapter = new PiHostAdapter({ dataDir, llmFactory: new FakeLLMRunnerFactory(), logger: makeLogger() });
		const ctx = adapter.getRuntimeContext();
		expect(ctx.dataDir).toBe(dataDir);
		expect(ctx.workspaceDir).toBe(dataDir);
		expect(ctx.platform).toBe("pi");
	});

	it("getLogger returns a Logger with all 4 levels callable", () => {
		const adapter = new PiHostAdapter({ dataDir, llmFactory: new FakeLLMRunnerFactory(), logger: makeLogger() });
		const logger = adapter.getLogger();
		expect(typeof logger.debug).toBe("function");
		expect(typeof logger.info).toBe("function");
		expect(typeof logger.warn).toBe("function");
		expect(typeof logger.error).toBe("function");
	});

	it("getLLMRunnerFactory returns the injected factory (identity)", () => {
		const factory = new FakeLLMRunnerFactory();
		const adapter = new PiHostAdapter({ dataDir, llmFactory: factory, logger: makeLogger() });
		expect(adapter.getLLMRunnerFactory()).toBe(factory);
	});

	it("readSkill returns undefined for invalid name (path traversal protection)", async () => {
		const adapter = new PiHostAdapter({ dataDir, llmFactory: new FakeLLMRunnerFactory(), logger: makeLogger() });
		const result = await adapter.readSkill("../etc/passwd");
		expect(result).toBeUndefined();
	});

	it("readSkill returns file content for valid name", async () => {
		await mkdir(skillDir, { recursive: true });
		await writeFile(join(skillDir, "my-skill.md"), "# my skill", "utf8");
		const adapter = new PiHostAdapter({ dataDir, llmFactory: new FakeLLMRunnerFactory(), logger: makeLogger() });
		const result = await adapter.readSkill("my-skill");
		expect(result).toBe("# my skill");
	});

	it("writeSkill creates the skill file", async () => {
		const adapter = new PiHostAdapter({ dataDir, llmFactory: new FakeLLMRunnerFactory(), logger: makeLogger() });
		await adapter.writeSkill("new-skill", "# new");
		const content = await adapter.readSkill("new-skill");
		expect(content).toBe("# new");
	});

	it("writeSkill refuses invalid name (path traversal)", async () => {
		const adapter = new PiHostAdapter({ dataDir, llmFactory: new FakeLLMRunnerFactory(), logger: makeLogger() });
		await expect(adapter.writeSkill("../bad", "x")).rejects.toThrow(/invalid|escape|refusing/i);
	});
});
