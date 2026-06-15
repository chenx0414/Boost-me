/**
 * Cross-platform "kill the child and everything it spawned" helper.
 *
 * Copies the pattern from packages/coding-agent/src/utils/shell.ts
 * (killProcessTree) verbatim. We can't import that file because
 * gateway-runner is intentionally independent of coding-agent
 * (spec section 4.1, no cycle).
 *
 * Linux/macOS: send SIGKILL to the process group (-pid) so all
 *   descendants die. Fall back to a direct kill if the group kill
 *   fails (ESRCH means already dead; anything else is best-effort).
 * Windows: shell out to `taskkill /F /T /PID <pid>` which walks the
 *   process tree and force-kills it.
 *
 * Errors are swallowed: this function is best-effort during shutdown.
 */

import { spawn } from "node:child_process";

export function killProcessTree(handle: { pid?: number }): void {
	const pid = handle.pid;
	if (!pid || typeof pid !== "number") return;
	if (process.platform === "win32") {
		try {
			spawn("taskkill", ["/F", "/T", "/PID", String(pid)], {
				stdio: "ignore",
				detached: true,
				windowsHide: true,
			});
		} catch {
			// Ignore: best-effort shutdown.
		}
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Process already dead (ESRCH) or no permission. Nothing to do.
		}
	}
}
