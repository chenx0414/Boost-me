/**
 * Tests for the USER.md / SOUL.md auto-loader.
 *
 * Mirrors the boost-me spec at
 *   ~/Downloads/boost-me/docs/spec/user_soul_spec.md
 * and the boost-me test cases in
 *   ~/Downloads/boost-me/packages/coding-agent/test/resource-loader.test.ts
 * (describe block "discoverUserAndSoulFiles"), adapted to the app-shell
 * scope (vendored Pi is not modified; the helper runs in the Electron main
 * process and feeds Pi's existing `--append-system-prompt` flag).
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadUserAndSoul, readUserAndSoulFiles, writeUserAndSoulFiles } from "../../src/shared/user-soul";

describe("loadUserAndSoul", () => {
	let tempDir: string;
	let agentDir: string;
	let configDirRoot: string;
	let warnings: string[];

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "user-soul-test-"));
		// Layout:
		//   <tempDir>/.pi/agent/   <- agentDir
		//   <tempDir>/.pi/         <- configDirRoot
		// Mirrors ~/.pi/agent/ and ~/.pi/ on a real machine.
		agentDir = join(tempDir, ".pi", "agent");
		configDirRoot = join(tempDir, ".pi");
		mkdirSync(agentDir, { recursive: true });
		warnings = [];
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	function load() {
		return loadUserAndSoul({
			homedir: tempDir,
			agentDir,
			logger: { warn: (msg) => warnings.push(msg) },
		});
	}

	it("returns empty result when neither USER.md nor SOUL.md exist", () => {
		const result = load();
		expect(result.userContextFile).toBeUndefined();
		expect(result.agentSoulFile).toBeUndefined();
		expect(result.formattedAppend).toBe("");
		expect(warnings).toEqual([]);
	});

	it("loads USER.md from agentDir (preferred location)", () => {
		writeFileSync(join(agentDir, "USER.md"), "User profile: prefers TypeScript.");
		const result = load();
		expect(result.userContextFile).toBeDefined();
		expect(result.userContextFile?.content).toBe("User profile: prefers TypeScript.");
		expect(result.userContextFile?.path).toBe(join(agentDir, "USER.md"));
		expect(result.formattedAppend).toContain("<user_context>");
		expect(result.formattedAppend).toContain("User profile: prefers TypeScript.");
		expect(result.formattedAppend).not.toContain("<persona>");
	});

	it("loads USER.md from configDirRoot when agentDir has none", () => {
		writeFileSync(join(configDirRoot, "USER.md"), "User from ~/.pi/USER.md");
		const result = load();
		expect(result.userContextFile).toBeDefined();
		expect(result.userContextFile?.content).toBe("User from ~/.pi/USER.md");
		expect(result.userContextFile?.path).toBe(join(configDirRoot, "USER.md"));
	});

	it("prefers agentDir USER.md when both locations have one", () => {
		writeFileSync(join(agentDir, "USER.md"), "From agentDir");
		writeFileSync(join(configDirRoot, "USER.md"), "From configDir root");
		const result = load();
		expect(result.userContextFile?.content).toBe("From agentDir");
	});

	it("loads SOUL.md from agentDir (preferred location)", () => {
		writeFileSync(join(agentDir, "SOUL.md"), "Pi persona: terse, direct.");
		const result = load();
		expect(result.agentSoulFile).toBeDefined();
		expect(result.agentSoulFile?.content).toBe("Pi persona: terse, direct.");
		expect(result.agentSoulFile?.path).toBe(join(agentDir, "SOUL.md"));
		expect(result.formattedAppend).toContain("<persona>");
		expect(result.formattedAppend).toContain("Pi persona: terse, direct.");
		expect(result.formattedAppend).not.toContain("<user_context>");
	});

	it("loads SOUL.md from configDirRoot when agentDir has none", () => {
		writeFileSync(join(configDirRoot, "SOUL.md"), "Soul from ~/.pi/SOUL.md");
		const result = load();
		expect(result.agentSoulFile).toBeDefined();
		expect(result.agentSoulFile?.content).toBe("Soul from ~/.pi/SOUL.md");
		expect(result.agentSoulFile?.path).toBe(join(configDirRoot, "SOUL.md"));
	});

	it("prefers agentDir SOUL.md when both locations have one", () => {
		writeFileSync(join(agentDir, "SOUL.md"), "From agentDir");
		writeFileSync(join(configDirRoot, "SOUL.md"), "From configDir root");
		const result = load();
		expect(result.agentSoulFile?.content).toBe("From agentDir");
	});

	it("USER.md and SOUL.md are independent — one failing does not affect the other", () => {
		// Make USER.md unreadable; SOUL.md is fine.
		const userPath = join(agentDir, "USER.md");
		writeFileSync(userPath, "User private content.");
		try {
			chmodSync(userPath, 0o000);
		} catch {
			// On Windows / running as root chmod 000 is a no-op; skip the
			// negative path in that environment and rely on the next
			// assertion that exercises the read-error code path.
		}
		writeFileSync(join(agentDir, "SOUL.md"), "Soul content.");
		const result = load();
		expect(result.agentSoulFile?.content).toBe("Soul content.");
		// USER.md is either undefined (chmod honoured) or still readable
		// (chmod no-op on root/Windows) — we only assert independence.
		if (result.userContextFile === undefined) {
			expect(warnings.length).toBeGreaterThan(0);
		}
	});

	it("emits a warning and skips when USER.md exists but read throws", () => {
		// Use a directory at the USER.md path to force a read error
		// (readFileSync on a directory yields EISDIR on POSIX).
		mkdirSync(join(agentDir, "USER.md"));
		const result = load();
		expect(result.userContextFile).toBeUndefined();
		expect(warnings.length).toBe(1);
		expect(warnings[0]).toMatch(/USER\.md/);
	});

	it("emits a warning and skips when SOUL.md exists but read throws", () => {
		mkdirSync(join(agentDir, "SOUL.md"));
		const result = load();
		expect(result.agentSoulFile).toBeUndefined();
		expect(warnings.length).toBe(1);
		expect(warnings[0]).toMatch(/SOUL\.md/);
	});

	it("joins USER and SOUL blocks with exactly one \\n\\n separator, USER before SOUL", () => {
		writeFileSync(join(agentDir, "USER.md"), "U");
		writeFileSync(join(agentDir, "SOUL.md"), "S");
		const result = load();
		const idxUser = result.formattedAppend.indexOf("<user_context>");
		const idxSoul = result.formattedAppend.indexOf("<persona>");
		expect(idxUser).toBeGreaterThanOrEqual(0);
		expect(idxSoul).toBeGreaterThan(idxUser);
		// The boundary between the two blocks is exactly one blank line:
		// the render produces "...</user_context>\n\n<persona>...". The
		// slice from end of </user_context> to start of <persona> should
		// be exactly "\n\n".
		const endUser = result.formattedAppend.indexOf("</user_context>") + "</user_context>".length;
		const startSoul = result.formattedAppend.indexOf("<persona>");
		const between = result.formattedAppend.slice(endUser, startSoul);
		expect(between).toBe("\n\n");
	});

	it("uses default agentDir (~/.pi/agent/) when option is omitted", () => {
		// Fake $HOME to the tempDir, then write USER.md at the
		// conventional ~/.pi/agent/USER.md path.
		writeFileSync(join(tempDir, ".pi", "agent", "USER.md"), "Defaulted USER.md");
		const result = loadUserAndSoul({
			homedir: tempDir,
			logger: { warn: () => undefined },
		});
		expect(result.userContextFile?.content).toBe("Defaulted USER.md");
	});

	it("does not throw when logger is omitted (uses console.warn fallback)", () => {
		mkdirSync(join(agentDir, "USER.md")); // force read error
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			const result = loadUserAndSoul({ homedir: tempDir, agentDir });
			expect(result.userContextFile).toBeUndefined();
			expect(warnSpy).toHaveBeenCalled();
		} finally {
			warnSpy.mockRestore();
		}
	});
});

/**
 * Editor support (req-8): the renderer needs to read the raw file
 * content (for pre-filling the textareas) and write the user's edits
 * back to disk. These are pure helpers in the same shape as
 * `loadUserAndSoul` — agentDir-derived, no spawn, no process state.
 */
describe("readUserAndSoulFiles", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "user-soul-read-"));
		agentDir = join(tempDir, ".pi", "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("returns empty content + resolved path when both files are absent", () => {
		const result = readUserAndSoulFiles({ homedir: tempDir, agentDir });
		expect(result.userContextPath).toBe(join(agentDir, "USER.md"));
		expect(result.agentSoulPath).toBe(join(agentDir, "SOUL.md"));
		expect(result.userContextContent).toBe("");
		expect(result.agentSoulContent).toBe("");
	});

	it("returns the raw file content (no XML wrapping) for an existing USER.md", () => {
		writeFileSync(join(agentDir, "USER.md"), "User profile content.");
		const result = readUserAndSoulFiles({ homedir: tempDir, agentDir });
		expect(result.userContextContent).toBe("User profile content.");
		expect(result.agentSoulContent).toBe("");
	});

	it("returns the raw file content for an existing SOUL.md", () => {
		writeFileSync(join(agentDir, "SOUL.md"), "Soul content.");
		const result = readUserAndSoulFiles({ homedir: tempDir, agentDir });
		expect(result.userContextContent).toBe("");
		expect(result.agentSoulContent).toBe("Soul content.");
	});

	it("uses ~/.pi/agent/ as the default agentDir when option is omitted", () => {
		writeFileSync(join(agentDir, "USER.md"), "Defaulted user.");
		const result = readUserAndSoulFiles({ homedir: tempDir });
		expect(result.userContextContent).toBe("Defaulted user.");
		expect(result.userContextPath).toBe(join(tempDir, ".pi", "agent", "USER.md"));
	});

	it("returns empty content (not throws) when the file is unreadable", () => {
		// EISDIR trick: a directory at the file path makes readFileSync throw.
		mkdirSync(join(agentDir, "USER.md"));
		const result = readUserAndSoulFiles({ homedir: tempDir, agentDir });
		expect(result.userContextContent).toBe("");
		expect(result.agentSoulContent).toBe("");
	});
});

describe("writeUserAndSoulFiles", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "user-soul-write-"));
		agentDir = join(tempDir, ".pi", "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("creates USER.md at the resolved path when it does not exist", () => {
		const result = writeUserAndSoulFiles({
			homedir: tempDir,
			agentDir,
			userContextContent: "Hello, world.\n",
		});
		expect(result.userContextPath).toBe(join(agentDir, "USER.md"));
		expect(existsSync(result.userContextPath)).toBe(true);
		expect(readFileSync(result.userContextPath, "utf-8")).toBe("Hello, world.\n");
	});

	it("creates SOUL.md at the resolved path when it does not exist", () => {
		const result = writeUserAndSoulFiles({
			homedir: tempDir,
			agentDir,
			agentSoulContent: "Be terse.\n",
		});
		expect(existsSync(result.agentSoulPath)).toBe(true);
		expect(readFileSync(result.agentSoulPath, "utf-8")).toBe("Be terse.\n");
	});

	it("overwrites an existing USER.md and SOUL.md with the new content", () => {
		writeFileSync(join(agentDir, "USER.md"), "old user");
		writeFileSync(join(agentDir, "SOUL.md"), "old soul");
		const result = writeUserAndSoulFiles({
			homedir: tempDir,
			agentDir,
			userContextContent: "new user",
			agentSoulContent: "new soul",
		});
		expect(readFileSync(result.userContextPath, "utf-8")).toBe("new user");
		expect(readFileSync(result.agentSoulPath, "utf-8")).toBe("new soul");
	});

	it("writes only the file the caller passes (other file is left untouched)", () => {
		writeFileSync(join(agentDir, "SOUL.md"), "untouched");
		const result = writeUserAndSoulFiles({
			homedir: tempDir,
			agentDir,
			userContextContent: "user only",
		});
		expect(readFileSync(result.userContextPath, "utf-8")).toBe("user only");
		expect(readFileSync(result.agentSoulPath, "utf-8")).toBe("untouched");
	});

	it("creates the agent dir when it does not exist", () => {
		const freshDir = join(tempDir, "fresh", ".pi", "agent");
		expect(existsSync(freshDir)).toBe(false);
		const result = writeUserAndSoulFiles({
			homedir: tempDir,
			agentDir: freshDir,
			userContextContent: "hello",
		});
		expect(existsSync(freshDir)).toBe(true);
		expect(readFileSync(result.userContextPath, "utf-8")).toBe("hello");
	});

	it("writes the empty string as a zero-byte file (caller controls the content)", () => {
		const result = writeUserAndSoulFiles({
			homedir: tempDir,
			agentDir,
			userContextContent: "",
		});
		expect(existsSync(result.userContextPath)).toBe(true);
		expect(readFileSync(result.userContextPath, "utf-8")).toBe("");
	});

	it("returns the resolved paths even when neither file is written", () => {
		const result = writeUserAndSoulFiles({ homedir: tempDir, agentDir });
		expect(result.userContextPath).toBe(join(agentDir, "USER.md"));
		expect(result.agentSoulPath).toBe(join(agentDir, "SOUL.md"));
		expect(existsSync(result.userContextPath)).toBe(false);
		expect(existsSync(result.agentSoulPath)).toBe(false);
	});

	it("uses ~/.pi/agent/ as the default agentDir when option is omitted", () => {
		const result = writeUserAndSoulFiles({
			homedir: tempDir,
			userContextContent: "defaulted write",
		});
		expect(result.userContextPath).toBe(join(tempDir, ".pi", "agent", "USER.md"));
		expect(readFileSync(result.userContextPath, "utf-8")).toBe("defaulted write");
	});
});
