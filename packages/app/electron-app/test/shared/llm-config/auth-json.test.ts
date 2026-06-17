import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	deleteApiKey,
	readAuthJson,
	setApiKey,
	type AuthJson,
} from "../../../src/shared/llm-config/auth-json";

let tmp: string;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "boost-me-auth-json-"));
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
});

describe("readAuthJson", () => {
	it("returns an empty map when the file does not exist", () => {
		expect(readAuthJson(tmp)).toEqual({});
	});

	// Canonical Pi shape: a flat `Record<provider, AuthCredential>` —
	// the same shape `packages/coding-agent/src/core/auth-storage.ts`
	// writes via `JSON.stringify(merged, null, 2)` where
	// `merged: AuthStorageData = Record<string, AuthCredential>`.
	// The earlier draft assumed a nested `{ credentials: {...} }`
	// wrapper, which made ping short-circuit to `missing_auth` even
	// when auth.json held a perfectly valid api_key. This test now
	// locks the real shape in.
	it("parses Pi's canonical flat-shape auth.json", () => {
		const content: AuthJson = {
			anthropic: { type: "api_key", key: "sk-ant-x" },
			"github-copilot": { type: "oauth", refresh: "r", access: "a", expires: 1 },
		};
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(content));
		expect(readAuthJson(tmp)).toEqual(content);
	});

	// Self-healing: a pre-existing nested-shape file (left over from
	// the buggy early draft of the app-shell) still reads correctly.
	// `readAuthJson` flattens it transparently; the writer will then
	// normalise it to the canonical shape on the next mutation.
	it("flattens the legacy nested `{ credentials: ... }` shape on read", () => {
		const legacy = {
			credentials: {
				anthropic: { type: "api_key", key: "sk-ant-x" },
			},
		};
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(legacy));
		expect(readAuthJson(tmp)).toEqual({
			anthropic: { type: "api_key", key: "sk-ant-x" },
		});
	});

	it("returns an empty map on bad JSON", () => {
		writeFileSync(join(tmp, "auth.json"), "not json");
		expect(readAuthJson(tmp)).toEqual({});
	});
});

describe("setApiKey", () => {
	it("writes in the canonical flat shape and preserves existing OAuth", () => {
		const initial: AuthJson = {
			"github-copilot": { type: "oauth", refresh: "r", access: "a", expires: 1 },
		};
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		setApiKey(tmp, "anthropic", "sk-ant-y");
		const got = readAuthJson(tmp);
		expect(got["github-copilot"]).toEqual({ type: "oauth", refresh: "r", access: "a", expires: 1 });
		expect(got.anthropic).toEqual({ type: "api_key", key: "sk-ant-y" });
		// The new write must use the flat shape (no `credentials` wrapper).
		const onDisk = JSON.parse(readFileSync(join(tmp, "auth.json"), "utf8"));
		expect(onDisk).not.toHaveProperty("credentials");
		expect(onDisk.anthropic).toEqual({ type: "api_key", key: "sk-ant-y" });
	});

	it("overwrites an existing api_key", () => {
		const initial: AuthJson = { openai: { type: "api_key", key: "old" } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		setApiKey(tmp, "openai", "new");
		expect(readAuthJson(tmp).openai).toEqual({ type: "api_key", key: "new" });
	});

	it("refuses to overwrite an OAuth entry", () => {
		const initial: AuthJson = { x: { type: "oauth", refresh: "r", access: "a", expires: 1 } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		expect(() => setApiKey(tmp, "x", "sk-x")).toThrow(/oauth/i);
	});

	// Self-healing write: a legacy nested-shape file gets normalised
	// to the flat shape when the next mutation lands. Without this
	// the user would see inconsistent reads between renderer + Pi
	// for the rest of the file's life.
	it("normalises a legacy nested-shape file to the flat shape on the next write", () => {
		const legacy = { credentials: { "github-copilot": { type: "oauth", refresh: "r", access: "a", expires: 1 } } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(legacy));
		setApiKey(tmp, "anthropic", "sk-ant-z");
		const onDisk = JSON.parse(readFileSync(join(tmp, "auth.json"), "utf8"));
		expect(onDisk).not.toHaveProperty("credentials");
		expect(onDisk["github-copilot"]).toEqual({ type: "oauth", refresh: "r", access: "a", expires: 1 });
		expect(onDisk.anthropic).toEqual({ type: "api_key", key: "sk-ant-z" });
	});
});

describe("deleteApiKey", () => {
	it("removes an existing api_key entry", () => {
		const initial: AuthJson = { openai: { type: "api_key", key: "sk-old" } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "openai");
		expect(readAuthJson(tmp).openai).toBeUndefined();
	});

	it("is a no-op for an OAuth entry (the entry is preserved)", () => {
		const oauth = { type: "oauth", refresh: "r", access: "a", expires: 1 } as const;
		const initial: AuthJson = { x: oauth };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "x");
		const got = readAuthJson(tmp);
		expect(got.x).toEqual(oauth);
	});

	it("is a no-op for an absent provider", () => {
		const initial: AuthJson = { openai: { type: "api_key", key: "sk-old" } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "missing");
		// Other entries remain intact.
		expect(readAuthJson(tmp).openai).toEqual({ type: "api_key", key: "sk-old" });
	});

	it("preserves other entries in the credentials map", () => {
		const oauth = { type: "oauth", refresh: "r", access: "a", expires: 1 } as const;
		const initial: AuthJson = {
			openai: { type: "api_key", key: "sk-old" },
			"github-copilot": oauth,
		};
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "openai");
		const got = readAuthJson(tmp);
		expect(got["github-copilot"]).toEqual(oauth);
		expect(got.openai).toBeUndefined();
	});
});
describe("readAuthJson (structurally invalid files)", () => {
	it("does not mistake a non-object `credentials` value for the legacy wrapper", () => {
		// The file is `{ "credentials": "not an object" }`. With
		// only one top-level key the wrapper branch could fire, but
		// the value is a string — not a plain object. The guard
		// rejects the wrapper, so the file is read as the flat map
		// it claims to be (one entry, no AuthCredential shape, will
		// be ignored by the downstream `cred.type === "api_key"`
		// guard). We assert the *non-empty* behaviour rather than
		// `{ }` — the file is well-formed JSON, the read returns
		// what is there.
		writeFileSync(join(tmp, "auth.json"), JSON.stringify({ credentials: "not an object" }));
		expect(readAuthJson(tmp)).toEqual({ credentials: "not an object" });
	});

	it("does not mistake a null `credentials` value for the legacy wrapper", () => {
		// Same as above — the value isn't a plain object, so the
		// wrapper branch is skipped and the file is read as-is.
		writeFileSync(join(tmp, "auth.json"), JSON.stringify({ credentials: null }));
		expect(readAuthJson(tmp)).toEqual({ credentials: null });
	});

	it("returns an empty map for a top-level non-object value", () => {
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(123));
		expect(readAuthJson(tmp)).toEqual({});
	});

	it("does not mistake a flat map containing a provider named 'credentials' for the wrapper", () => {
		// The wrapper branch only fires when `credentials` is the
		// *only* top-level key. A flat file with multiple providers
		// (one of which happens to be called "credentials") must
		// always read as the flat map.
		writeFileSync(
			join(tmp, "auth.json"),
			JSON.stringify({
				credentials: { type: "api_key", key: "sk-x" },
				anthropic: { type: "api_key", key: "sk-a" },
			}),
		);
		const got = readAuthJson(tmp);
		expect(got.credentials).toEqual({ type: "api_key", key: "sk-x" });
		expect(got.anthropic).toEqual({ type: "api_key", key: "sk-a" });
	});
});
