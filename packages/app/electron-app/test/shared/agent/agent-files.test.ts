// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgentFiles, resolveAgentFilePaths, writeAgentFiles } from "../../../src/shared/agent/agent-files";

let homedir: string;

beforeEach(() => {
	homedir = mkdtempSync(join(tmpdir(), "boost-me-agent-files-"));
});

afterEach(() => {
	rmSync(homedir, { recursive: true, force: true });
});

describe("shared/agent/agent-files", () => {
	it("resolveAgentFilePaths puts USER.md and SOUL.md under ~/.boost-me/agents/<id>/", () => {
		const paths = resolveAgentFilePaths(homedir, "agentpoker");
		expect(paths.agentDir).toBe(join(homedir, ".boost-me", "agents", "agentpoker"));
		expect(paths.userContextPath).toBe(join(paths.agentDir, "USER.md"));
		expect(paths.agentSoulPath).toBe(join(paths.agentDir, "SOUL.md"));
	});

	it("rejects agentId with path traversal characters", () => {
		expect(() => resolveAgentFilePaths(homedir, "..")).toThrow();
		expect(() => resolveAgentFilePaths(homedir, "a/b")).toThrow();
		expect(() => resolveAgentFilePaths(homedir, "a\\b")).toThrow();
		expect(() => resolveAgentFilePaths(homedir, "")).toThrow();
	});

	it("readAgentFiles returns empty content + hasFile=false when nothing on disk", () => {
		const r = readAgentFiles(homedir, "agentpoker");
		expect(r.userContextContent).toBe("");
		expect(r.agentSoulContent).toBe("");
		expect(r.status).toEqual({ hasUserContext: false, hasAgentSoul: false });
	});

	it("writeAgentFiles creates the agent dir on demand and writes the supplied tabs", () => {
		const r = writeAgentFiles(homedir, "agentpoker", {
			userContextContent: "i like tabs",
		});
		expect(existsSync(r.paths.userContextPath)).toBe(true);
		expect(existsSync(r.paths.agentSoulPath)).toBe(false);
		expect(readFileSync(r.paths.userContextPath, "utf-8")).toBe("i like tabs");
		expect(r.status).toEqual({ hasUserContext: true, hasAgentSoul: false });
	});

	it("writeAgentFiles only writes the keys present in the payload (active tab semantics)", () => {
		// Pre-seed SOUL.md so we can assert the user-soul write does NOT
		// touch it.
		const seedDir = join(homedir, ".boost-me", "agents", "agentpoker");
		const seedPath = join(seedDir, "SOUL.md");
		// Use the helper to create the dir, then write SOUL.md directly.
		writeAgentFiles(homedir, "agentpoker", { agentSoulContent: "keep me" });
		expect(readFileSync(seedPath, "utf-8")).toBe("keep me");

		// Now write only USER.md — SOUL.md must be untouched.
		writeAgentFiles(homedir, "agentpoker", { userContextContent: "user v2" });
		expect(readFileSync(seedPath, "utf-8")).toBe("keep me");
	});

	it("readAgentFiles reflects files written by writeAgentFiles (round trip)", () => {
		writeAgentFiles(homedir, "agentpoker", { userContextContent: "u", agentSoulContent: "s" });
		const r = readAgentFiles(homedir, "agentpoker");
		expect(r.userContextContent).toBe("u");
		expect(r.agentSoulContent).toBe("s");
		expect(r.status).toEqual({ hasUserContext: true, hasAgentSoul: true });
	});

	it("writeAgentFiles treats an empty string as a no-op (does not write a 0-byte file)", () => {
		const r = writeAgentFiles(homedir, "agentpoker", { userContextContent: "" });
		expect(existsSync(r.paths.userContextPath)).toBe(false);
	});
});
