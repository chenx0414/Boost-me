/**
 * Per-AGENT USER.md / SOUL.md path resolution.
 *
 * The global USER.md / SOUL.md (loaded by `loadUserAndSoul` from
 * `<homedir>/.pi/agent/`) feed into Pi's system prompt. The per-AGENT
 * files (this module) live in `<homedir>/.boost-me/agents/<agentId>/`
 * and are visible to the user as part of the AGENT detail view —
 * a way to customize the persona of a specific preset agent without
 * touching the global Pi config.
 *
 * Example paths:
 *   - /Users/xzc/.boost-me/agents/agentpoker/USER.md
 *   - /Users/xzc/.boost-me/agents/agentpoker/SOUL.md
 *
 * The user can edit both. Reads tolerate missing files (returns
 * empty content + a `hasFile: false` flag). Writes create the
 * parent directory on demand. The on-disk contract is intentionally
 * a tiny read/write helper — not a service — so the renderer and
 * main can both use it without ceremony.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Where per-AGENT files live. `~/.boost-me/agents/<agentId>/`. */
const BOOST_ME_DIR = ".boost-me";
const AGENTS_DIR = "agents";

export interface AgentFilePaths {
	agentDir: string;
	userContextPath: string;
	agentSoulPath: string;
}

export function resolveAgentFilePaths(homedir: string, agentId: string): AgentFilePaths {
	// Validate agentId is filesystem-safe (no `..`, no path separator).
	if (agentId.length === 0 || agentId.includes("..") || agentId.includes("/") || agentId.includes("\\")) {
		throw new Error(`非法 agentId: ${agentId}`);
	}
	const agentDir = join(homedir, BOOST_ME_DIR, AGENTS_DIR, agentId);
	return {
		agentDir,
		userContextPath: join(agentDir, "USER.md"),
		agentSoulPath: join(agentDir, "SOUL.md"),
	};
}

export interface ReadAgentFilesResult {
	paths: AgentFilePaths;
	userContextContent: string;
	agentSoulContent: string;
	status: { hasUserContext: boolean; hasAgentSoul: boolean };
}

export function readAgentFiles(homedir: string, agentId: string): ReadAgentFilesResult {
	const paths = resolveAgentFilePaths(homedir, agentId);
	const userContextContent = readIfExists(paths.userContextPath);
	const agentSoulContent = readIfExists(paths.agentSoulPath);
	return {
		paths,
		userContextContent,
		agentSoulContent,
		status: {
			hasUserContext: userContextContent.length > 0,
			hasAgentSoul: agentSoulContent.length > 0,
		},
	};
}

export interface WriteAgentFilesInput {
	userContextContent?: string;
	agentSoulContent?: string;
}

export interface WriteAgentFilesResult {
	paths: AgentFilePaths;
	status: { hasUserContext: boolean; hasAgentSoul: boolean };
}

/**
 * Atomically write the active file(s) to disk. Creates the agent dir
 * on demand. Empty string for a file is treated as "do not write this
 * file" — the editor only sends a key for the tab the user edited.
 */
export function writeAgentFiles(
	homedir: string,
	agentId: string,
	input: WriteAgentFilesInput,
): WriteAgentFilesResult {
	const paths = resolveAgentFilePaths(homedir, agentId);
	mkdirSync(paths.agentDir, { recursive: true });
	if (typeof input.userContextContent === "string" && input.userContextContent.length > 0) {
		writeFileSync(paths.userContextPath, input.userContextContent, "utf-8");
	}
	if (typeof input.agentSoulContent === "string" && input.agentSoulContent.length > 0) {
		writeFileSync(paths.agentSoulPath, input.agentSoulContent, "utf-8");
	}
	const status = {
		hasUserContext: existsSync(paths.userContextPath),
		hasAgentSoul: existsSync(paths.agentSoulPath),
	};
	return { paths, status };
}

function readIfExists(path: string): string {
	if (!existsSync(path)) return "";
	try {
		return readFileSync(path, "utf-8");
	} catch {
		return "";
	}
}

// ============================================================================
// Project pre-flight check (req-10 backlog P1: better cold-start errors)
// ============================================================================

/**
 * Reason an AGENT cannot launch yet. Distinct from `AgentLaunchStatus`
 * "failed" so the renderer can show actionable steps ("请先运行 npm
 * install") instead of an opaque "exit code 127".
 */
export type ProjectPreflightError =
	| { kind: "missing-project"; projectDir: string }
	| { kind: "missing-package-json"; projectDir: string }
	| { kind: "missing-node_modules"; projectDir: string; installCmd: string }
	| { kind: "missing-env"; projectDir: string; requiredVars: string[]; envExample: string };

export interface ProjectPreflightResult {
	ok: boolean;
	error?: ProjectPreflightError;
}

const ENV_EXAMPLE_FILES = [".env.local", ".env", ".env.production", ".env.local.example"];

/**
 * Verify the agent's project is launch-ready:
 *   1. project dir exists
 *   2. `package.json` is present
 *   3. `node_modules/` is present (deps installed)
 *   4. At least one of the env files exists AND declares the
 *      `requiredVars` the project's entrypoint needs.
 *
 * Returns a structured `ProjectPreflightError` so the renderer can
 * render a numbered list of remediation steps.
 */
export function checkProjectPreflight(
	projectDir: string,
	opts: { requiredEnvVars: readonly string[]; installCmd?: string } = { requiredEnvVars: [] },
): ProjectPreflightResult {
	// 1. Project dir exists
	if (!existsSync(projectDir)) {
		return { ok: false, error: { kind: "missing-project", projectDir } };
	}
	// 2. package.json present
	const pkgPath = join(projectDir, "package.json");
	if (!existsSync(pkgPath)) {
		return { ok: false, error: { kind: "missing-package-json", projectDir } };
	}
	// 3. node_modules present
	const nmPath = join(projectDir, "node_modules");
	if (!existsSync(nmPath)) {
		return {
			ok: false,
			error: {
				kind: "missing-node_modules",
				projectDir,
				installCmd: opts.installCmd ?? `cd "${projectDir}" && npm install`,
			},
		};
	}
	// 4. Required env vars
	if (opts.requiredEnvVars.length > 0) {
		const envFile = findReadableEnv(projectDir);
		if (!envFile) {
			return {
				ok: false,
				error: {
					kind: "missing-env",
					projectDir,
					requiredVars: [...opts.requiredEnvVars],
					envExample: ENV_EXAMPLE_FILES[0] ?? ".env.local",
				},
			};
		}
		const content = readFileSync(envFile, "utf-8");
		const missing = opts.requiredEnvVars.filter((name) => !new RegExp(`^${escapeRegExp(name)}=`, "m").test(content));
		if (missing.length > 0) {
			return {
				ok: false,
				error: {
					kind: "missing-env",
					projectDir,
					requiredVars: missing,
					envExample: envFile,
				},
			};
		}
	}
	return { ok: true };
}

function findReadableEnv(projectDir: string): string | null {
	for (const name of ENV_EXAMPLE_FILES) {
		const p = join(projectDir, name);
		if (existsSync(p)) return p;
	}
	return null;
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
