import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
	it("returns empty credentials when file does not exist", () => {
		expect(readAuthJson(tmp)).toEqual({ credentials: {} });
	});

	it("parses a valid file", () => {
		const content: AuthJson = {
			credentials: {
				anthropic: { type: "api_key", key: "sk-ant-x" },
				"github-copilot": { type: "oauth", refresh: "r", access: "a", expires: 1 },
			},
		};
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(content));
		expect(readAuthJson(tmp)).toEqual(content);
	});

	it("returns empty credentials on bad JSON", () => {
		writeFileSync(join(tmp, "auth.json"), "not json");
		expect(readAuthJson(tmp)).toEqual({ credentials: {} });
	});
});

describe("setApiKey", () => {
	it("sets a new api_key and preserves existing OAuth", () => {
		const initial: AuthJson = {
			credentials: { "github-copilot": { type: "oauth", refresh: "r", access: "a", expires: 1 } },
		};
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		setApiKey(tmp, "anthropic", "sk-ant-y");
		const got = readAuthJson(tmp);
		expect(got.credentials["github-copilot"]).toEqual({ type: "oauth", refresh: "r", access: "a", expires: 1 });
		expect(got.credentials.anthropic).toEqual({ type: "api_key", key: "sk-ant-y" });
	});

	it("overwrites an existing api_key", () => {
		const initial: AuthJson = { credentials: { openai: { type: "api_key", key: "old" } } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		setApiKey(tmp, "openai", "new");
		expect(readAuthJson(tmp).credentials.openai).toEqual({ type: "api_key", key: "new" });
	});

	it("refuses to overwrite an OAuth entry", () => {
		const initial: AuthJson = { credentials: { x: { type: "oauth", refresh: "r", access: "a", expires: 1 } } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		expect(() => setApiKey(tmp, "x", "sk-x")).toThrow(/oauth/i);
	});
});

describe("deleteApiKey", () => {
	it("removes an existing api_key entry", () => {
		const initial: AuthJson = { credentials: { openai: { type: "api_key", key: "sk-old" } } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "openai");
		expect(readAuthJson(tmp).credentials.openai).toBeUndefined();
	});

	it("is a no-op for an OAuth entry (the entry is preserved)", () => {
		const oauth = { type: "oauth", refresh: "r", access: "a", expires: 1 } as const;
		const initial: AuthJson = { credentials: { x: oauth } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "x");
		const got = readAuthJson(tmp);
		expect(got.credentials.x).toEqual(oauth);
	});

	it("is a no-op for an absent provider", () => {
		const initial: AuthJson = { credentials: { openai: { type: "api_key", key: "sk-old" } } };
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "missing");
		// Other entries remain intact.
		expect(readAuthJson(tmp).credentials.openai).toEqual({ type: "api_key", key: "sk-old" });
	});

	it("preserves other entries in the credentials map", () => {
		const oauth = { type: "oauth", refresh: "r", access: "a", expires: 1 } as const;
		const initial: AuthJson = {
			credentials: {
				openai: { type: "api_key", key: "sk-old" },
				"github-copilot": oauth,
			},
		};
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(initial));
		deleteApiKey(tmp, "openai");
		const got = readAuthJson(tmp);
		expect(got.credentials["github-copilot"]).toEqual(oauth);
		expect(got.credentials.openai).toBeUndefined();
	});
});

describe("readAuthJson (structurally invalid files)", () => {
	it("returns empty credentials when credentials is not an object", () => {
		writeFileSync(join(tmp, "auth.json"), JSON.stringify({ credentials: "not an object" }));
		expect(readAuthJson(tmp)).toEqual({ credentials: {} });
	});

	it("returns empty credentials when credentials is null", () => {
		writeFileSync(join(tmp, "auth.json"), JSON.stringify({ credentials: null }));
		expect(readAuthJson(tmp)).toEqual({ credentials: {} });
	});

	it("returns empty credentials for a top-level non-object value", () => {
		writeFileSync(join(tmp, "auth.json"), JSON.stringify(123));
		expect(readAuthJson(tmp)).toEqual({ credentials: {} });
	});
});
