import { describe, expect, it } from "vitest";
import { isAssistant, makeAssistantMessage, makeUserMessage, newId } from "../../src/shared/messages";

describe("message helpers", () => {
	it("newId returns an 8-char hex string", () => {
		const id = newId();
		expect(id).toMatch(/^[0-9a-f]{8}$/);
	});

	it("makeUserMessage builds a user message", () => {
		const m = makeUserMessage("hi", 100);
		expect(m.role).toBe("user");
		expect(m.content).toBe("hi");
		expect(m.createdAt).toBe(100);
		expect(m.id).toMatch(/^[0-9a-f]{8}$/);
	});

	it("makeAssistantMessage includes optional tool calls", () => {
		const m = makeAssistantMessage("reply", {
			id: "x",
			toolCalls: [{ id: "t1", name: "read", arguments: { path: "/a" } }],
			now: 200,
		});
		expect(m.id).toBe("x");
		expect(m.role).toBe("assistant");
		expect(m.toolCalls).toHaveLength(1);
		expect(m.createdAt).toBe(200);
	});

	it("isAssistant", () => {
		expect(isAssistant("assistant")).toBe(true);
		expect(isAssistant("user")).toBe(false);
	});
});
