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
