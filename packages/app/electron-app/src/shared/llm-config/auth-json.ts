/**
 * Read / write the `api_key` field of `~/.pi/agent/auth.json` (req-9).
 *
 * The app-shell never touches OAuth entries — they belong to `pi /login`
 * and carry refresh tokens that this code path is not entitled to mutate.
 * `setApiKey` refuses to overwrite an OAuth entry; `deleteApiKey` is a
 * no-op for OAuth. Other credential shapes we do not know about are
 * preserved as-is in the read result (loose typing) so a future Pi
 * release that adds a new credential type does not silently drop it.
 *
 * File mode: 0600. The file contains API keys; we lock it down to
 * owner-only read/write. The atomic-write helper still uses tmp +
 * rename, then chmod 0600 on the new file (POSIX semantics: the
 * rename preserves the source mode, so the tmp file must be 0600
 * from the start).
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type AuthCredential =
	| { type: "api_key"; key: string }
	| { type: "oauth"; refresh: string; access: string; expires: number };

export interface AuthJson {
	credentials: Record<string, AuthCredential>;
}

/** Resolve the on-disk path of `auth.json` for the given agent dir. */
export const authJsonPath = (agentDir: string): string => join(agentDir, "auth.json");

/** Read auth.json. Returns `{ credentials: {} }` when missing, unparseable,
 *  or structurally invalid. OAuth entries are preserved as-is. */
export function readAuthJson(agentDir: string): AuthJson {
	const file = authJsonPath(agentDir);
	if (!existsSync(file)) return { credentials: {} };
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return { credentials: {} };
	}
	if (typeof parsed !== "object" || parsed === null) return { credentials: {} };
	const credentials = (parsed as { credentials?: unknown }).credentials;
	if (typeof credentials !== "object" || credentials === null) return { credentials: {} };
	return { credentials: credentials as Record<string, AuthCredential> };
}

/** Atomic write of the full auth.json. Mode 0600. The caller is
 *  responsible for assembling the full AuthJson; this helper exists
 *  so both `setApiKey` and `deleteApiKey` use the same write path. */
function writeAuthJsonAtomic(agentDir: string, content: AuthJson): void {
	const file = authJsonPath(agentDir);
	const tmpFile = `${file}.tmp-${process.pid}-${Date.now()}`;
	writeFileSync(tmpFile, JSON.stringify(content, null, 2), { mode: 0o600 });
	renameSync(tmpFile, file);
}

/** Set an `api_key` credential for `provider`. Refuses to overwrite an
 *  existing OAuth entry (the user must run `pi /login` to manage OAuth). */
export function setApiKey(agentDir: string, provider: string, key: string): void {
	const current = readAuthJson(agentDir);
	const existing = current.credentials[provider];
	if (existing && existing.type === "oauth") {
		throw new Error(
			`setApiKey: cannot overwrite existing OAuth credential for "${provider}". ` +
				`Run \`pi /login\` to manage OAuth, or use a different provider name.`,
		);
	}
	const next: AuthJson = {
		credentials: {
			...current.credentials,
			[provider]: { type: "api_key", key },
		},
	};
	writeAuthJsonAtomic(agentDir, next);
}

/** Delete an `api_key` credential. No-op for OAuth entries (managed
 *  by `pi /login`) and for credentials that do not exist. */
export function deleteApiKey(agentDir: string, provider: string): void {
	const current = readAuthJson(agentDir);
	const existing = current.credentials[provider];
	if (!existing) return;
	if (existing.type === "oauth") {
		// OAuth credentials are managed by `pi /login`. Don't touch.
		return;
	}
	const next: AuthJson = { credentials: { ...current.credentials } };
	delete next.credentials[provider];
	writeAuthJsonAtomic(agentDir, next);
}
