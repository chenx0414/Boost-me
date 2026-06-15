import { describe, expect, test } from "vitest";
import { createInitialGatewayState, type GatewayState } from "../src/types.ts";

describe("createInitialGatewayState", () => {
	test("returns the spec section 4.3 starting shape", () => {
		const state: GatewayState = createInitialGatewayState();
		expect(state).toEqual({
			rpc: "starting",
			feishu: "disconnected",
			cron: "down",
			errors: [],
		});
	});

	test("returns a fresh errors array on each call (no shared mutation)", () => {
		const a = createInitialGatewayState();
		const b = createInitialGatewayState();
		a.errors.push({ process: "rpc", message: "boom", ts: 1 });
		expect(b.errors).toEqual([]);
	});
});
