/**
 * USER.md / SOUL.md auto-loader for the Boost-me app shell.
 *
 * Mirrors the boost-me feature in
 *   ~/Downloads/boost-me/docs/spec/user_soul_spec.md
 * and the boost-me resource-loader behaviour in
 *   ~/Downloads/boost-me/packages/coding-agent/src/core/resource-loader.ts
 *   (tryLoadFromCandidates + userContextCandidates + agentSoulCandidates).
 *
 * We do NOT modify the vendored Pi code; this helper runs in the Electron
 * main process and the formatted text is passed to Pi via the existing
 * `--append-system-prompt` CLI flag, which the vendored `resource-loader`
 * already collects and `buildSystemPrompt` injects as the `appendSystemPrompt`
 * section (see `packages/coding-agent/src/core/agent-session.ts:914-915`).
 *
 * Discovery order, per the spec:
 *   1. `<agentDir>/USER.md`   (default: ~/.pi/agent/USER.md)
 *   2. `<configDirRoot>/USER.md` (default: ~/.pi/USER.md)
 *   3. same pair for SOUL.md
 *
 * Missing files are silent. Read failures emit a one-line warning via the
 * injected logger (or `console.warn` as a fallback) and the file is skipped.
 * USER.md and SOUL.md are independent — one failing does not affect the
 * other.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface UserSoulLogger {
	warn(message: string): void;
}

export interface LoadUserAndSoulOptions {
	/**
	 * Home directory. Used to resolve the default agent dir
	 * (`<homedir>/.pi/agent/`) when `agentDir` is not provided. Tests pass
	 * a tmp dir; production passes `os.homedir()`.
	 */
	homedir: string;
	/**
	 * Override the agent dir (default: `<homedir>/.pi/agent/`). The
	 * configDir root is then derived as `dirname(agentDir)`.
	 */
	agentDir?: string;
	/**
	 * Sink for "could not read USER.md / SOUL.md" warnings. Defaults to
	 * `console.warn`. Both files are read independently — a logger is
	 * shared so the tests can assert on combined output.
	 */
	logger?: UserSoulLogger;
}

export interface LoadedUserSoulFile {
	path: string;
	content: string;
}

export interface LoadUserAndSoulResult {
	/** Raw USER.md contents, or undefined if not found / unreadable. */
	userContextFile: LoadedUserSoulFile | undefined;
	/** Raw SOUL.md contents, or undefined if not found / unreadable. */
	agentSoulFile: LoadedUserSoulFile | undefined;
	/**
	 * A single string ready to pass as the value of the Pi
	 * `--append-system-prompt` flag. Empty when neither file was found.
	 * When both are present, USER block is rendered first, then SOUL,
	 * joined with one blank line.
	 */
	formattedAppend: string;
}

const DEFAULT_AGENT_DIR = ".pi/agent";
const DEFAULT_CONFIG_DIR = ".pi";

/**
 * Try each candidate path in order; return the first one that exists and
 * is readable. Per the boost-me spec, a permission error on the first
 * candidate must NOT silence a readable second candidate — fall through
 * to the next path. (If both fail to read, the *last* read failure's
 * warning wins; for a typical two-candidate setup the warning is on the
 * one we tried last.)
 */
function tryLoadFromCandidates(
	candidates: string[],
	label: string,
	logger: UserSoulLogger,
): LoadedUserSoulFile | undefined {
	let lastError: unknown = null;
	for (const candidate of candidates) {
		if (!existsSync(candidate)) continue;
		try {
			return { path: candidate, content: readFileSync(candidate, "utf-8") };
		} catch (error) {
			lastError = error;
			// Fall through to the next candidate.
		}
	}
	if (lastError !== null) {
		logger.warn(`Could not read ${label}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
	}
	return undefined;
}

function userContextCandidates(agentDir: string, configDirRoot: string): string[] {
	return [join(agentDir, "USER.md"), join(configDirRoot, "USER.md")];
}

function agentSoulCandidates(agentDir: string, configDirRoot: string): string[] {
	return [join(agentDir, "SOUL.md"), join(configDirRoot, "SOUL.md")];
}

function renderUserBlock(file: LoadedUserSoulFile): string {
	return `<user_context>

The following describes the user you are working with. Use it to personalize your responses, code style preferences, and tone.

<user_profile path="${file.path}">
${file.content}
</user_profile>

</user_context>`;
}

function renderSoulBlock(file: LoadedUserSoulFile): string {
	return `<persona>

The following describes your own persona. Adopt this voice, style, and values unless the user explicitly asks otherwise.

<agent_soul path="${file.path}">
${file.content}
</agent_soul>

</persona>`;
}

/**
 * Load USER.md / SOUL.md from the agent + config dirs and format them as
 * the two XML blocks `<user_context>` and `<persona>` joined with one
 * blank line. The output is suitable for Pi's `--append-system-prompt`
 * CLI flag — see the module docstring.
 */
export function loadUserAndSoul(options: LoadUserAndSoulOptions): LoadUserAndSoulResult {
	const { homedir } = options;
	const agentDir = options.agentDir ?? join(homedir, DEFAULT_AGENT_DIR);
	const configDirRoot = join(agentDir, "..") === agentDir
		// dirname("/") === "/" — guard the filesystem root case.
		? join(homedir, DEFAULT_CONFIG_DIR)
		: join(agentDir, "..");
	const logger = options.logger ?? {
		warn: (message: string) => {
			// eslint-disable-next-line no-console
			console.warn(message);
		},
	};

	const userContextFile = tryLoadFromCandidates(
		userContextCandidates(agentDir, configDirRoot),
		"USER.md",
		logger,
	);
	const agentSoulFile = tryLoadFromCandidates(
		agentSoulCandidates(agentDir, configDirRoot),
		"SOUL.md",
		logger,
	);

	const blocks: string[] = [];
	if (userContextFile) blocks.push(renderUserBlock(userContextFile));
	if (agentSoulFile) blocks.push(renderSoulBlock(agentSoulFile));

	return {
		userContextFile,
		agentSoulFile,
		formattedAppend: blocks.join("\n\n"),
	};
}
