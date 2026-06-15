import { describe, expect, test } from "vitest";
import { parseArgs } from "./args.ts";

describe("parseArgs --mode", () => {
	test("accepts `text`, `json`, `rpc`", () => {
		expect(parseArgs(["--mode", "text"]).mode).toBe("text");
		expect(parseArgs(["--mode", "json"]).mode).toBe("json");
		expect(parseArgs(["--mode", "rpc"]).mode).toBe("rpc");
	});

	test("accepts the new `feishu-chat-bot` mode", () => {
		expect(parseArgs(["--mode", "feishu-chat-bot"]).mode).toBe("feishu-chat-bot");
	});

	test("silently ignores an unknown mode (existing behavior, intentional)", () => {
		const parsed = parseArgs(["--mode", "bogus"]);
		expect(parsed.mode).toBeUndefined();
	});
});
