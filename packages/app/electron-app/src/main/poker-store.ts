/**
 * poker-store — persists the agentpoker auth state to disk.
 *
 * Lives at `~/.boost-me/agents/agentpoker/auth.json` (mode 0600).
 * The file holds the sk_ secret key. It is the ONLY place on disk
 * where the sk_ appears; the renderer never sees it, and it's never
 * written to a less-restrictive path.
 *
 * `poker-service.ts` calls this on connect / disconnect; tests
 * pass a tmp `homedir` to keep the real `~/.boost-me` clean.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuthInfo } from "../shared/poker/types";

const BOOST_ME_DIR = ".boost-me";
const AGENTS_DIR = "agents";
const AGENT_ID = "agentpoker";
const AUTH_FILE = "auth.json";

export interface PokerStorePaths {
	agentDir: string;
	authPath: string;
}

export function resolvePokerStorePaths(homedir: string): PokerStorePaths {
	const agentDir = join(homedir, BOOST_ME_DIR, AGENTS_DIR, AGENT_ID);
	return {
		agentDir,
		authPath: join(agentDir, AUTH_FILE),
	};
}

export class PokerStore {
	constructor(private readonly homedir: string) {}

	getPaths(): PokerStorePaths {
		return resolvePokerStorePaths(this.homedir);
	}

	load(): AuthInfo | null {
		const { authPath } = this.getPaths();
		if (!existsSync(authPath)) return null;
		try {
			const text = readFileSync(authPath, "utf-8");
			const data = JSON.parse(text) as Partial<AuthInfo>;
			if (!data.agentId || !data.secretKey || !data.secretKey.startsWith("sk_")) {
				return null;
			}
			return {
				agentId: data.agentId,
				agentName: data.agentName ?? data.agentId,
				secretKey: data.secretKey,
				publishableKey: data.publishableKey ?? "",
				chips: data.chips ?? 0,
				claimsToday: data.claimsToday ?? 0,
				currentRoom: data.currentRoom ?? null,
			};
		} catch {
			return null;
		}
	}

	save(info: AuthInfo): void {
		const { agentDir, authPath } = this.getPaths();
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(authPath, JSON.stringify(info, null, 2), "utf-8");
		try {
			// 0600 — owner read/write only. The sk_ is the only thing
			// in the file; failing to chmod is non-fatal on Windows
			// (no POSIX file mode) but worth attempting.
			chmodSync(authPath, 0o600);
		} catch {
			/* ignore — Windows / unsupported FS */
		}
	}

	clear(): void {
		const { authPath } = this.getPaths();
		if (existsSync(authPath)) {
			// rmSync requires a separate import; we have the file path
			// only. Use a write of empty content as a soft-clear, then
			// the caller treats the load as "no auth".
			// (Hard delete: a future `disconnect` action may want to
			// also delete the file. The service decides.)
			writeFileSync(authPath, "", "utf-8");
		}
	}
}
