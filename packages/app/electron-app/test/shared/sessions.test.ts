import { describe, expect, it } from "vitest";
import { sortSessions, toSessionInfo } from "../../src/shared/sessions";
import type { SessionInfo } from "../../src/shared/api";

describe("toSessionInfo", () => {
	it("copies fields and computes messageCount + firstMessage", () => {
		const info = toSessionInfo(
			{ id: "a", name: "n", cwd: "/t", createdAt: 1, modifiedAt: 2 },
			5,
			"first",
		);
		expect(info).toEqual({
			id: "a",
			name: "n",
			cwd: "/t",
			createdAt: 1,
			modifiedAt: 2,
			messageCount: 5,
			firstMessage: "first",
		});
	});
});

describe("sortSessions", () => {
	it("returns a new array sorted by modifiedAt desc", () => {
		const list: SessionInfo[] = [
			{ id: "a", name: "a", cwd: "/t", createdAt: 0, modifiedAt: 1, messageCount: 0, firstMessage: "" },
			{ id: "b", name: "b", cwd: "/t", createdAt: 0, modifiedAt: 5, messageCount: 0, firstMessage: "" },
			{ id: "c", name: "c", cwd: "/t", createdAt: 0, modifiedAt: 3, messageCount: 0, firstMessage: "" },
		];
		const sorted = sortSessions(list);
		expect(sorted.map((s) => s.id)).toEqual(["b", "c", "a"]);
		// Original unchanged.
		expect(list.map((s) => s.id)).toEqual(["a", "b", "c"]);
	});

	it("returns an empty array for empty input", () => {
		expect(sortSessions([])).toEqual([]);
	});
});
