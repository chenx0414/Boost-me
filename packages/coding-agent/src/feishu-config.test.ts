import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type FeishuConfig,
	readFeishuConfig,
	writeFeishuConfig,
} from "./feishu-config.ts";

/**
 * We redirect getAgentDir() via PI_CODING_AGENT_DIR so the test writes
 * to a temp dir, not the real ~/.pi/agent/. The env var IS the agent
 * dir itself (config.ts uses expandTildePath on the env value).
 */

let tmpDir: string;
const ENV_KEY = "PI_CODING_AGENT_DIR";
const configFile = () => join(tmpDir, "feishu.json");

beforeEach(() => {
	tmpDir = mkdtempSync(join(tmpdir(), "feishu-config-test-"));
	process.env[ENV_KEY] = tmpDir;
});

afterEach(() => {
	rmSync(tmpDir, { recursive: true, force: true });
	delete process.env[ENV_KEY];
});

describe("readFeishuConfig", () => {
	test("returns undefined when file is missing", () => {
		expect(readFeishuConfig()).toBeUndefined();
	});

	test("returns parsed config when file is well-formed", () => {
		const config: FeishuConfig = {
			appId: "cli_abc",
			appSecret: "sec_xyz",
			mainChatId: "oc_chat_1",
		};
		writeFeishuConfig(config);
		expect(readFeishuConfig()).toEqual(config);
	});

	test("returns undefined when JSON is malformed", () => {
		writeFileSync(configFile(), "{ this is not json");
		expect(readFeishuConfig()).toBeUndefined();
	});

	test("returns undefined when appId is missing", () => {
		writeFileSync(configFile(), JSON.stringify({ appSecret: "sec" }));
		expect(readFeishuConfig()).toBeUndefined();
	});

	test("returns undefined when appSecret is missing", () => {
		writeFileSync(configFile(), JSON.stringify({ appId: "cli_abc" }));
		expect(readFeishuConfig()).toBeUndefined();
	});

	test("returns undefined when appId is not a string", () => {
		writeFileSync(configFile(), JSON.stringify({ appId: 123, appSecret: "sec" }));
		expect(readFeishuConfig()).toBeUndefined();
	});

	test("filters non-string allowWriteChatIds and writerDirs", () => {
		writeFileSync(
			configFile(),
			JSON.stringify({
				appId: "a",
				appSecret: "b",
				allowWriteChatIds: ["oc_1", 42, "", null, "oc_2"],
				writerDirs: ["/tmp", 7, "", null, "/var/log"],
			}),
		);
		const cfg = readFeishuConfig();
		expect(cfg?.allowWriteChatIds).toEqual(["oc_1", "oc_2"]);
		expect(cfg?.writerDirs).toEqual(["/tmp", "/var/log"]);
	});
});

describe("writeFeishuConfig", () => {
	test("roundtrips a config object", () => {
		const cfg: FeishuConfig = {
			appId: "cli_abc",
			appSecret: "sec_xyz",
			mainChatId: "oc_chat_42",
			allowWriteChatIds: ["oc_writer_1"],
			writerDirs: ["/tmp/work"],
		};
		writeFeishuConfig(cfg);
		expect(readFeishuConfig()).toEqual(cfg);
	});

	test("creates the file with pretty-printed JSON + trailing newline", () => {
		const { readFileSync } = require("node:fs") as typeof import("node:fs");
		writeFeishuConfig({ appId: "a", appSecret: "b" });
		const raw = readFileSync(configFile(), "utf-8");
		expect(raw).toMatch(/^{\n {2}"appId"/);
		expect(raw.endsWith("\n")).toBe(true);
	});
});
