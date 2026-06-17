import { describe, expect, test } from "vitest";
import { CliUsageError, USAGE, parseCli } from "../src/cli-parse.ts";

describe("parseCli", () => {
	test("parses `start`", () => {
		expect(parseCli(["start"])).toEqual({ flags: {}, command: { kind: "start" } });
	});

	test("parses `stop`", () => {
		expect(parseCli(["stop"])).toEqual({ flags: {}, command: { kind: "stop" } });
	});

	test("parses `status`", () => {
		expect(parseCli(["status"])).toEqual({ flags: {}, command: { kind: "status" } });
	});

	test("parses `restart rpc`", () => {
		expect(parseCli(["restart", "rpc"])).toEqual({
			flags: {},
			command: { kind: "restart", process: "rpc" },
		});
	});

	test("parses `restart feishu` and `restart cron`", () => {
		expect(parseCli(["restart", "feishu"])).toEqual({
			flags: {},
			command: { kind: "restart", process: "feishu" },
		});
		expect(parseCli(["restart", "cron"])).toEqual({
			flags: {},
			command: { kind: "restart", process: "cron" },
		});
	});

	test("flags are picked up before the verb", () => {
		const parsed = parseCli(["--cwd", "/tmp/boost", "--pi-binary", "/usr/local/bin/pi", "start"]);
		expect(parsed.flags.cwd).toBe("/tmp/boost");
		expect(parsed.flags.piBinary).toBe("/usr/local/bin/pi");
		expect(parsed.command).toEqual({ kind: "start" });
	});

	test("flags are picked up after the verb", () => {
		const parsed = parseCli(["start", "--cwd", "/tmp/boost"]);
		expect(parsed.flags.cwd).toBe("/tmp/boost");
		expect(parsed.command).toEqual({ kind: "start" });
	});

	test("--stagger and --grace parse as integers", () => {
		const parsed = parseCli(["--stagger", "2000", "--grace", "7500", "start"]);
		expect(parsed.flags.staggerMs).toBe(2000);
		expect(parsed.flags.graceMs).toBe(7500);
	});

	test("empty args → CliUsageError", () => {
		expect(() => parseCli([])).toThrow(CliUsageError);
	});

	test("unknown verb → CliUsageError", () => {
		expect(() => parseCli(["frobnicate"])).toThrow(/Unknown command/);
	});

	test("restart with missing process → CliUsageError", () => {
		expect(() => parseCli(["restart"])).toThrow(/requires a process name/);
	});

	test("restart with bogus process → CliUsageError", () => {
		expect(() => parseCli(["restart", "websocket"])).toThrow(/Unknown process for restart/);
	});

	test("--stagger with non-integer → CliUsageError", () => {
		expect(() => parseCli(["--stagger", "1.5", "start"])).toThrow(/--stagger/);
	});

	test("unknown flag → CliUsageError", () => {
		expect(() => parseCli(["--bogus", "start"])).toThrow(/Unknown flag/);
	});

	test("USAGE contains all four verbs", () => {
		expect(USAGE).toContain("start");
		expect(USAGE).toContain("stop");
		expect(USAGE).toContain("status");
		expect(USAGE).toContain("restart");
	});
});
