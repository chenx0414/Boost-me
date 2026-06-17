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
 *
 * Schema (matches vendored Pi, see
 * `packages/coding-agent/src/core/auth-storage.ts` `AuthStorageData`):
 *   { "anthropic": { "type": "api_key", "key": "..." }, ... }
 * — i.e. a flat `Record<provider, AuthCredential>`. There is NO
 * `credentials` wrapper at the top level. The earlier draft of this
 * module assumed a nested `{ credentials: {...} }` shape, which
 * diverged from upstream and caused ping to short-circuit to
 * `missing_auth` even when `auth.json` had a perfectly valid key
 * (see `docs/log.md` for the post-mortem).
 *
 * For backwards-compatibility (some early users may already have a
 * nested-shape file from the buggy draft), `readAuthJson` also
 * recognises the legacy nested shape and flattens it on read; the
 * writer always emits the canonical flat shape, so a single reload
 * normalises the file to what Pi expects.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type AuthCredential =
	| { type: "api_key"; key: string }
	| { type: "oauth"; refresh: string; access: string; expires: number };

/** On-disk shape of `auth.json` — flat provider → credential map.
 *  Matches vendored Pi's `AuthStorageData = Record<string, AuthCredential>`. */
export type AuthJson = Record<string, AuthCredential>;

/** Resolve the on-disk path of `auth.json` for the given agent dir. */
export const authJsonPath = (agentDir: string): string => join(agentDir, "auth.json");

/** Read auth.json. Returns `{}` when missing, unparseable, or
 *  structurally invalid. Accepts both the canonical flat shape
 *  (Pi's native format) and the legacy nested `{ credentials: ... }`
 *  shape (transitional only — newer code should write the flat shape). */
export function readAuthJson(agentDir: string): AuthJson {
	const file = authJsonPath(agentDir);
	if (!existsSync(file)) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return {};
	}
	if (typeof parsed !== "object" || parsed === null) return {};
	const obj = parsed as Record<string, unknown>;
	// Legacy nested shape: `{ "credentials": { "anthropic": { ... } } }`.
	// The wrapper is only recognised when it is the *only* top-level
	// key AND its value is a plain object. Any other top-level key
	// means this is the canonical flat shape with a provider that
	// happens to be named "credentials" (extremely unusual but legal
	// under Pi's schema — providers are just string keys). Returning
	// the raw map in that case lets the downstream `cred.type ===
	// "api_key"` guard skip the bogus entry.
	const keys = Object.keys(obj);
	if (
		keys.length === 1 &&
		keys[0] === "credentials" &&
		typeof obj.credentials === "object" &&
		obj.credentials !== null &&
		!Array.isArray(obj.credentials)
	) {
		return obj.credentials as AuthJson;
	}
	// Canonical flat shape: provider keys are top-level. We do not
	// validate each entry's `type` discriminator here — non-credential
	// values are simply not `AuthCredential` and downstream code
	// (`resolveApiKey`'s `cred.type === "api_key"` guard) skips them.
	return obj as AuthJson;
}

/** Atomic write of the full auth.json in the canonical flat shape.
 *  Mode 0600. */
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
	const existing = current[provider];
	if (existing && existing.type === "oauth") {
		throw new Error(
			`setApiKey: cannot overwrite existing OAuth credential for "${provider}". ` +
				`Run \`pi /login\` to manage OAuth, or use a different provider name.`,
		);
	}
	const next: AuthJson = {
		...current,
		[provider]: { type: "api_key", key },
	};
	writeAuthJsonAtomic(agentDir, next);
}

/** Delete an `api_key` credential. No-op for OAuth entries (managed
 *  by `pi /login`) and for credentials that do not exist. */
export function deleteApiKey(agentDir: string, provider: string): void {
	const current = readAuthJson(agentDir);
	const existing = current[provider];
	if (!existing) return;
	if (existing.type === "oauth") {
		// OAuth credentials are managed by `pi /login`. Don't touch.
		return;
	}
	const next: AuthJson = { ...current };
	delete next[provider];
	writeAuthJsonAtomic(agentDir, next);
}
