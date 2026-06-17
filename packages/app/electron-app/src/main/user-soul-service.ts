/**
 * UserSoulService — main-process owner of the USER.md / SOUL.md editor
 * pipeline (req-8).
 *
 * Responsibilities:
 *   1. Resolve the file paths from the same `userSoulConfig` the
 *      PiRpcClient uses (so the editor's pre-fill and the spawn-time
 *      `--append-system-prompt` see the same on-disk content).
 *   2. Read the raw file content (no XML wrapping) for editor pre-fill.
 *   3. Write the editor's drafts back to disk (creates the agent dir
 *      on demand; never touches files the caller didn't pass).
 *   4. Refresh the `userSoulStatus` cache after every read or write so
 *      `PiStatus.userSoulStatus` reflects what's on disk right now.
 *   5. Trigger a Pi subprocess reload — kill the current RPC proc,
 *      drop the in-flight `pending` map, and re-spawn on the next
 *      `rpc()` call. The PiRpcClient owns the actual restart; the
 *      service just plumbs the call through.
 *
 * The service does NOT directly access Pi's RPC proc — that lives on
 * PiRpcClient. It exposes a `reloadHook` that the bootstrap in
 * `src/main/index.ts` wires to the client. Tests can inject a mock
 * hook (a vi.fn()) to assert the reload was requested without booting
 * the real client.
 */

import {
	loadUserAndSoul,
	readUserAndSoulFiles,
	resolveAgentDir,
	resolveUserSoulPaths,
	writeUserAndSoulFiles,
	type LoadUserAndSoulOptions,
	type ReadUserAndSoulResult,
	type WriteUserAndSoulResult,
} from "../shared/user-soul";
import type { UserSoulReadResult } from "../shared/api";

export interface UserSoulServiceOptions extends LoadUserAndSoulOptions {
	/**
	 * Hook that performs the actual Pi subprocess reload. Defaults to a
	 * no-op so the service is usable in tests / contexts where no
	 * PiRpcClient is wired (e.g. unit-testing the service itself). The
	 * production wiring in `src/main/index.ts` injects a callback that
	 * delegates to `PiRpcClient.reloadUserSoul()`.
	 */
	reloadHook?: () => Promise<void>;
}

export interface UserSoulStatus {
	hasUserContext: boolean;
	hasAgentSoul: boolean;
}

export class UserSoulService {
	private readonly homedir: string;
	private readonly agentDir: string;
	private readonly reloadHook: () => Promise<void>;
	private userSoulStatus: UserSoulStatus;
	private readonly userContextPath: string;
	private readonly agentSoulPath: string;

	constructor(options: UserSoulServiceOptions) {
		this.homedir = options.homedir;
		this.agentDir = resolveAgentDir(options.homedir, options.agentDir);
		this.reloadHook = options.reloadHook ?? (async () => undefined);
		const paths = resolveUserSoulPaths({ homedir: options.homedir, agentDir: options.agentDir });
		this.userContextPath = paths.userContextPath;
		this.agentSoulPath = paths.agentSoulPath;
		// Compute the initial status from the same loader the spawn path
		// uses, so the editor's "已加载" badges match what the next
		// prompt's system prompt will see.
		const initial = loadUserAndSoul({ homedir: options.homedir, agentDir: options.agentDir });
		this.userSoulStatus = {
			hasUserContext: initial.userContextFile !== undefined,
			hasAgentSoul: initial.agentSoulFile !== undefined,
		};
	}

	/** Absolute path to USER.md (lives at `<agentDir>/USER.md`). */
	getUserContextPath(): string {
		return this.userContextPath;
	}

	/** Absolute path to SOUL.md (lives at `<agentDir>/SOUL.md`). */
	getAgentSoulPath(): string {
		return this.agentSoulPath;
	}

	/** Cached status — the renderer's "USER.md loaded" badges read this. */
	getStatus(): UserSoulStatus {
		return this.userSoulStatus;
	}

	/**
	 * Read the raw file content for editor pre-fill. Refreshes the
	 * cached status so the returned `userSoulStatus` reflects what the
	 * editor is about to display (a previously-`undefined` file might
	 * now exist if another tool wrote it between mounts).
	 */
	async read(): Promise<UserSoulReadResult> {
		const result: ReadUserAndSoulResult = readUserAndSoulFiles({
			homedir: this.homedir,
			agentDir: this.agentDir,
		});
		this.userSoulStatus = this.computeStatus();
		return {
			userContextPath: result.userContextPath,
			userContextContent: result.userContextContent,
			agentSoulPath: result.agentSoulPath,
			agentSoulContent: result.agentSoulContent,
			userSoulStatus: this.userSoulStatus,
		};
	}

	/**
	 * Persist the editor's drafts to disk. The `userContextContent` and
	 * `agentSoulContent` fields are both optional — when omitted, the
	 * corresponding file is left untouched. After the write completes,
	 * the cached status is refreshed.
	 */
	async write(input: { userContextContent?: string; agentSoulContent?: string }): Promise<UserSoulStatus> {
		const result: WriteUserAndSoulResult = writeUserAndSoulFiles({
			homedir: this.homedir,
			agentDir: this.agentDir,
			userContextContent: input.userContextContent,
			agentSoulContent: input.agentSoulContent,
		});
		// Discard the result — the editor already knows the resolved paths
		// from the read() call. We only need to refresh the status cache.
		void result;
		this.userSoulStatus = this.computeStatus();
		return this.userSoulStatus;
	}

	/**
	 * Reload the Pi subprocess so the next prompt picks up the new
	 * USER.md / SOUL.md content via a fresh `--append-system-prompt`.
	 * The hook is best-effort: a hook failure does not propagate (the
	 * user can always restart the app to recover), but the failure is
	 * surfaced via a logged warning so the developer console shows
	 * what went wrong.
	 */
	async reload(): Promise<UserSoulStatus> {
		try {
			await this.reloadHook();
		} catch (error) {
			// eslint-disable-next-line no-console
			console.warn(
				`UserSoulService.reload: hook failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		// Status doesn't change on reload (the files haven't changed since
		// the last write), but we re-derive it from disk so the renderer
		// sees the most recent truth.
		this.userSoulStatus = this.computeStatus();
		return this.userSoulStatus;
	}

	private computeStatus(): UserSoulStatus {
		// Re-derive from the same loader the spawn path uses; the cost is
		// two `existsSync` + two optional `readFileSync` calls, which is
		// negligible and keeps the editor's "已加载" badges in lockstep
		// with the spawn-time `loadUserAndSoul` output.
		const loaded = loadUserAndSoul({ homedir: this.homedir, agentDir: this.agentDir });
		return {
			hasUserContext: loaded.userContextFile !== undefined,
			hasAgentSoul: loaded.agentSoulFile !== undefined,
		};
	}
}
