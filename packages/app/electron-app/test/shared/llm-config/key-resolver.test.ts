/**
 * Tests for `resolveApiKey` — the main-process key resolver that
 * backs the ping path (req-9 P1 backlog #1).
 *
 * The resolver is the only place in the app-shell that knows the
 * priority order: `auth.json` api_key wins, then `models.json`
 * `providers[provider].apiKey` is the fallback, and OAuth entries
 * are deliberately ignored (the OAuth hint UI handles those
 * providers — the renderer must never see a real key).
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveApiKey } from "../../../src/shared/llm-config/key-resolver";
import type { ModelsJson } from "../../../src/shared/llm-config/models-json";

let tmp: string;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "boost-me-key-resolver-"));
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

const EMPTY_MODELS: ModelsJson = { providers: {} };

describe("resolveApiKey", () => {
	// auth.json api_key must win even when models.json also has a key
	// (matches what vendored Pi would resolve — auth.json is the
	// authoritative source, models.json's apiKey is a legacy fallback
	// that newer code paths should not need).
	it("auth.json api_key wins over models.json apiKey for the same provider", () => {
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ credentials: { anthropic: { type: "api_key", key: "sk-auth" } } }),
		);
		const models: ModelsJson = {
			providers: { anthropic: { api: "anthropic-messages", apiKey: "sk-models", models: [] } },
		};
		expect(resolveApiKey(tmp, "anthropic", models)).toBe("sk-auth");
	});

	it("falls back to models.json providers[provider].apiKey when auth.json has no entry", () => {
		// auth.json is missing entirely — readAuthJson returns { credentials: {} }
		const models: ModelsJson = {
			providers: { openai: { api: "openai-completions", apiKey: "sk-models", models: [] } },
		};
		expect(resolveApiKey(tmp, "openai", models)).toBe("sk-models");
	});

	it("returns undefined when neither auth.json nor models.json has a key", () => {
		const models: ModelsJson = { providers: { ollama: { api: "openai-completions", models: [] } } };
		expect(resolveApiKey(tmp, "ollama", models)).toBeUndefined();
	});

	// OAuth is handled by the OAuth hint UI, not the ping path. The
	// ping must short-circuit to `missing_auth` so the user sees a
	// clear "go run `pi /login`" rather than a probe that would
	// fail with a misleading 401.
	it("does not return OAuth credentials as a ping key", () => {
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({
				credentials: {
					anthropic: { type: "oauth", refresh: "r", access: "a", expires: 1 },
				},
			}),
		);
		// No models.json entry either — resolver must say "no key".
		expect(resolveApiKey(tmp, "anthropic", EMPTY_MODELS)).toBeUndefined();
	});

	// A corrupted auth.json with an empty-string key must NOT yield
	// a `Bearer ` header (which providers reject as malformed). The
	// models.json path uses the same length check; we test the auth
	// side here (it's the more common entry point — `setApiKey`
	// writes auth.json) and trust the symmetric branch.
	it("treats an empty-string api_key as missing", () => {
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({ credentials: { anthropic: { type: "api_key", key: "" } } }),
		);
		expect(resolveApiKey(tmp, "anthropic", EMPTY_MODELS)).toBeUndefined();
	});
});
