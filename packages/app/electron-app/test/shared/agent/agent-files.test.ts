// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgentFiles, resolveAgentFilePaths, writeAgentFiles, checkProjectPreflight } from "../../../src/shared/agent/agent-files";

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

describe("checkProjectPreflight (req-10 cold-start fix)", () => {
	it("returns missing-project when projectDir doesn't exist", () => {
		const r = checkProjectPreflight("/does/not/exist/anywhere");
		expect(r.ok).toBe(false);
		expect(r.error?.kind).toBe("missing-project");
	});

	it("returns missing-package-json when projectDir has no package.json", () => {
		const dir = join(homedir, "empty-project");
		mkdirSync(dir, { recursive: true });
		const r = checkProjectPreflight(dir);
		expect(r.ok).toBe(false);
		expect(r.error?.kind).toBe("missing-package-json");
	});

	it("returns missing-node_modules when package.json is present but no node_modules/", () => {
		const dir = join(homedir, "no-deps");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"x"}');
		const r = checkProjectPreflight(dir);
		expect(r.ok).toBe(false);
		expect(r.error?.kind).toBe("missing-node_modules");
		if (r.error?.kind === "missing-node-modules") {
			// installCmd is the actionable step the renderer shows.
			expect(r.error.installCmd).toContain("npm install");
			expect(r.error.installCmd).toContain(dir);
		}
	});

	it("returns ok when package.json + node_modules + no required env vars", () => {
		const dir = join(homedir, "ready");
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"x"}');
		const r = checkProjectPreflight(dir);
		expect(r.ok).toBe(true);
	});

	it("returns missing-env when no .env* file exists and requiredEnvVars is non-empty", () => {
		const dir = join(homedir, "no-env");
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"x"}');
		const r = checkProjectPreflight(dir, { requiredEnvVars: ["DATABASE_URL"] });
		expect(r.ok).toBe(false);
		expect(r.error?.kind).toBe("missing-env");
		if (r.error?.kind === "missing-env") {
			expect(r.error.requiredVars).toEqual(["DATABASE_URL"]);
		}
	});

	it("returns missing-env when .env file exists but a required var is undeclared", () => {
		const dir = join(homedir, "partial-env");
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"x"}');
		writeFileSync(join(dir, ".env"), "FOO=bar\n");
		const r = checkProjectPreflight(dir, { requiredEnvVars: ["DATABASE_URL", "API_KEY"] });
		expect(r.ok).toBe(false);
		expect(r.error?.kind).toBe("missing-env");
		if (r.error?.kind === "missing-env") {
			expect(r.error.requiredVars).toEqual(["DATABASE_URL", "API_KEY"]);
		}
	});

	it("returns ok when .env file declares every required var", () => {
		const dir = join(homedir, "full-env");
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"x"}');
		writeFileSync(join(dir, ".env.local"), "DATABASE_URL=postgres://x\nBETTER_AUTH_SECRET=abc\n");
		const r = checkProjectPreflight(dir, { requiredEnvVars: ["DATABASE_URL", "BETTER_AUTH_SECRET"] });
		expect(r.ok).toBe(true);
	});

	it("recognizes .env.production as a valid env file source", () => {
		const dir = join(homedir, "prod-env");
		mkdirSync(join(dir, "node_modules"), { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"x"}');
		writeFileSync(join(dir, ".env.production"), "DATABASE_URL=postgres://prod\n");
		const r = checkProjectPreflight(dir, { requiredEnvVars: ["DATABASE_URL"] });
		expect(r.ok).toBe(true);
	});

	it("accepts a custom installCmd override", () => {
		const dir = join(homedir, "custom-install");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "package.json"), '{"name":"x"}');
		const r = checkProjectPreflight(dir, { requiredEnvVars: [], installCmd: "pnpm install" });
		expect(r.ok).toBe(false);
		if (r.error?.kind === "missing-node-modules") {
			expect(r.error.installCmd).toBe("pnpm install");
		}
	});
});
