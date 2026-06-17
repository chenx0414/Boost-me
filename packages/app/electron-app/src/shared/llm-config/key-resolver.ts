/**
 * Resolve a real API key for a given provider (req-9 P1 backlog #1).
 *
 * The renderer never sees a real API key — it only knows the
 * `hasCredential` boolean. The ping path needs the actual key to
 * build a real probe, so the main-process service resolves it
 * here before calling `buildProbe`.
 *
 * Priority:
 *   1. `auth.json.credentials[<provider>]` of type `api_key` → its `key`
 *   2. `models.json.providers[<provider>].apiKey` → literal value
 *   3. undefined (caller short-circuits to `missing_auth`)
 *
 * OAuth entries are deliberately **not** used as a key fallback —
 * OAuth providers require `pi /login`, and the UI surfaces that
 * via the OAuth hint overlay (`LlmConfigView`'s
 * "此 provider 走 OAuth 订阅"), not via a pingable bearer token.
 *
 * Empty string keys (`.length === 0`) are treated as missing so a
 * corrupted `auth.json` with `""` does not produce a `Bearer `
 * header that the provider would reject as malformed.
 */

import { readAuthJson } from "./auth-json";
import type { ModelsJson } from "./models-json";

/** Resolve the API key for a provider from on-disk state. Returns
 *  `undefined` when neither `auth.json` nor `models.json` has a
 *  non-empty key — the caller is expected to short-circuit to
 *  `kind: "missing_auth"` in that case. */
export function resolveApiKey(
	homedir: string,
	provider: string,
	modelsJson: ModelsJson,
): string | undefined {
	const auth = readAuthJson(homedir);
	const cred = auth.credentials[provider];
	if (cred && cred.type === "api_key" && cred.key.length > 0) {
		return cred.key;
	}
	const modelsKey = modelsJson.providers[provider]?.apiKey;
	if (modelsKey && modelsKey.length > 0) {
		return modelsKey;
	}
	return undefined;
}
