import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scanSessionDir, sortSessions, toSessionInfo, encodeProjectDir, defaultSessionDir, parseSessionFile } from "../../src/shared/sessions";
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

	it("propagates sessionFile when present on the internal session", () => {
		const info = toSessionInfo(
			{ id: "a", name: "n", cwd: "/t", createdAt: 1, modifiedAt: 2, sessionFile: "/disk/a.jsonl" },
			0,
			"",
		);
		expect(info.sessionFile).toBe("/disk/a.jsonl");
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

describe("encodeProjectDir", () => {
	it("mirrors Pi's --<path with leading slash + slashes + colons replaced by dashes>--", () => {
		expect(encodeProjectDir("/Users/me/code")).toBe("--Users-me-code--");
		expect(encodeProjectDir("Users/me/code")).toBe("--Users-me-code--");
		expect(encodeProjectDir("/Users/me:code/proj")).toBe("--Users-me-code-proj--");
		expect(encodeProjectDir("/a/b\\c")).toBe("--a-b-c--");
	});
});

describe("defaultSessionDir", () => {
	it("joins homedir + .pi/agent/sessions + encoded cwd", () => {
		expect(defaultSessionDir("/home/u", "/Users/me/proj")).toBe(
			"/home/u/.pi/agent/sessions/--Users-me-proj--",
		);
	});
});

describe("parseSessionFile", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-session-parse-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function writeSession(name: string, lines: string[]): string {
		const filePath = join(dir, name);
		writeFileSync(filePath, lines.join("\n") + "\n");
		return filePath;
	}

	const header = (id: string, cwd = "/test", ts = "2026-06-18T10:00:00.000Z") =>
		JSON.stringify({ type: "session", id, cwd, timestamp: ts });

	const userMessage = (id: string, text: string, ts: string, parentId: string | null = "h") =>
		JSON.stringify({ type: "message", id, parentId, timestamp: ts, message: { role: "user", content: text } });

	const assistantMessage = (id: string, text: string, ts: string, parentId: string | null = "h") =>
		JSON.stringify({ type: "message", id, parentId, timestamp: ts, message: { role: "assistant", content: [{ type: "text", text }] } });

	const nameInfo = (id: string, name: string | undefined, ts: string) =>
		JSON.stringify({ type: "session_info", id, parentId: "h", timestamp: ts, name });

	it("returns null when the file does not exist", () => {
		expect(parseSessionFile(join(dir, "missing.jsonl"))).toBeNull();
	});

	it("returns null for a file with no valid header", () => {
		const file = writeSession("bad.jsonl", ["{not json}", JSON.stringify({ type: "other", id: "x" })]);
		expect(parseSessionFile(file)).toBeNull();
	});

	it("parses a session with no messages", () => {
		const file = writeSession("empty.jsonl", [header("019e-aaaa")]);
		const info = parseSessionFile(file);
		expect(info).toEqual({
			id: "019e-aaaa",
			name: "Untitled",
			cwd: "/test",
			createdAt: new Date("2026-06-18T10:00:00.000Z").getTime(),
			modifiedAt: new Date("2026-06-18T10:00:00.000Z").getTime(),
			messageCount: 0,
			firstMessage: "",
			sessionFile: file,
		});
	});

	it("uses the latest session_info name and the first user text as firstMessage", () => {
		const file = writeSession("a.jsonl", [
			header("019e-aaaa"),
			userMessage("u1", "你好", "2026-06-18T10:00:01.000Z"),
			assistantMessage("a1", "Hi", "2026-06-18T10:00:02.000Z"),
			nameInfo("n1", undefined, "2026-06-18T10:00:03.000Z"),
			nameInfo("n2", "  ", "2026-06-18T10:00:04.000Z"), // empty after trim → ignored
			nameInfo("n3", "My chat", "2026-06-18T10:00:05.000Z"),
			userMessage("u2", "follow up", "2026-06-18T10:00:06.000Z"),
		]);
		const info = parseSessionFile(file);
		expect(info?.name).toBe("My chat");
		expect(info?.firstMessage).toBe("你好");
		expect(info?.messageCount).toBe(3); // 2 user + 1 assistant
		expect(info?.modifiedAt).toBe(new Date("2026-06-18T10:00:06.000Z").getTime());
	});

	it("skips corrupt lines but keeps the rest", () => {
		const file = writeSession("a.jsonl", [
			header("019e-aaaa"),
			"this is not json",
			userMessage("u1", "hi", "2026-06-18T10:00:01.000Z"),
			"{also not json}",
		]);
		const info = parseSessionFile(file);
		expect(info?.messageCount).toBe(1);
		expect(info?.firstMessage).toBe("hi");
	});
});

describe("scanSessionDir", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-session-scan-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const writeJsonl = (name: string, lines: string[]): void => {
		writeFileSync(join(dir, name), lines.join("\n") + "\n");
	};

	const header = (id: string, ts: string) =>
		JSON.stringify({ type: "session", id, cwd: "/t", timestamp: ts });

	const userMessage = (id: string, text: string, ts: string) =>
		JSON.stringify({ type: "message", id, parentId: "h", timestamp: ts, message: { role: "user", content: text } });

	it("returns an empty array for a missing dir", () => {
		expect(scanSessionDir(join(dir, "does-not-exist"))).toEqual([]);
	});

	it("returns an empty array for an empty dir", () => {
		expect(scanSessionDir(dir)).toEqual([]);
	});

	it("returns one entry per .jsonl file, sorted by modifiedAt desc", () => {
		writeJsonl("a.jsonl", [header("a", "2026-06-18T10:00:00.000Z")]);
		writeJsonl("b.jsonl", [
			header("b", "2026-06-18T10:00:00.000Z"),
			userMessage("b1", "hello", "2026-06-18T11:00:00.000Z"),
		]);
		writeJsonl("c.jsonl", [header("c", "2026-06-17T10:00:00.000Z")]);
		// A non-jsonl file should be ignored.
		mkdirSync(join(dir, "subdir"));
		const list = scanSessionDir(dir);
		expect(list.map((s) => s.id)).toEqual(["b", "a", "c"]);
		expect(list[0]?.firstMessage).toBe("hello");
	});

	it("skips corrupt jsonl files without throwing", () => {
		writeJsonl("good.jsonl", [header("g", "2026-06-18T10:00:00.000Z")]);
		writeFileSync(join(dir, "bad.jsonl"), "not json at all\n");
		const list = scanSessionDir(dir);
		expect(list.map((s) => s.id)).toEqual(["g"]);
	});
});
