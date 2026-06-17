import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	hideBuiltInProvider,
	mergeCustomProvider,
	readModelsJson,
	removeProvider,
	writeModelsJson,
	type ModelsJson,
} from "../../../src/shared/llm-config/models-json";

let tmp: string;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	tmp = mkdtempSync(join(tmpdir(), "boost-me-models-json-"));
	warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	rmSync(tmp, { recursive: true, force: true });
	warnSpy.mockRestore();
});

describe("readModelsJson", () => {
	it("returns null when file does not exist", () => {
		expect(readModelsJson(tmp)).toBeNull();
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it("parses a valid file", () => {
		const file = join(tmp, "models.json");
		const content: ModelsJson = {
			providers: {
				ollama: {
					baseUrl: "http://localhost:11434/v1",
					api: "openai-completions",
					apiKey: "ollama",
					models: [{ id: "llama3.1:8b", reasoning: false }],
				},
			},
		};
		writeFileSync(file, JSON.stringify(content));
		const got = readModelsJson(tmp);
		expect(got).toEqual(content);
	});

	it("returns null and warns on bad JSON", () => {
		const file = join(tmp, "models.json");
		writeFileSync(file, "{ not json");
		expect(readModelsJson(tmp)).toBeNull();
		expect(warnSpy).toHaveBeenCalled();
	});

	it("returns null and warns on schema violation", () => {
		const file = join(tmp, "models.json");
		writeFileSync(file, JSON.stringify({ providers: { x: { models: [{ noId: true }] } } }));
		expect(readModelsJson(tmp)).toBeNull();
		expect(warnSpy).toHaveBeenCalled();
	});
});

describe("writeModelsJson", () => {
	it("writes a new file atomically (tmp + rename)", () => {
		const content: ModelsJson = {
			providers: { ollama: { api: "openai-completions", models: [{ id: "x" }] } },
		};
		writeModelsJson(tmp, content);
		expect(readModelsJson(tmp)).toEqual(content);
	});

	it("overwrites an existing file", () => {
		const before: ModelsJson = { providers: { a: { api: "x", models: [{ id: "1" }] } } };
		const after: ModelsJson = { providers: { b: { api: "y", models: [{ id: "2" }] } } };
		writeModelsJson(tmp, before);
		writeModelsJson(tmp, after);
		expect(readModelsJson(tmp)).toEqual(after);
	});

	it("rejects schema-violating content", () => {
		const bad = { providers: { x: { models: [{ noId: true }] } } } as unknown as ModelsJson;
		expect(() => writeModelsJson(tmp, bad)).toThrow(/schema/i);
	});
});

describe("mergeCustomProvider", () => {
	it("preserves built-in keys and adds the custom provider", () => {
		const current: ModelsJson = { providers: { anthropic: { api: "anthropic-messages", models: [{ id: "a" }] } } };
		const custom = { api: "openai-completions", models: [{ id: "llama3.1" }] };
		const merged = mergeCustomProvider(current, "ollama", custom);

		// New provider's value matches the input.
		expect(merged.providers.ollama).toEqual(custom);
		// Other providers' values are unchanged.
		expect(merged.providers.anthropic).toEqual(current.providers.anthropic);
		// Original is unmodified (immutability).
		expect(current.providers).toEqual({ anthropic: { api: "anthropic-messages", models: [{ id: "a" }] } });
		expect(Object.keys(merged.providers).sort()).toEqual(["anthropic", "ollama"]);
	});

	it("overwrites an existing custom provider with the same name", () => {
		const current: ModelsJson = { providers: { ollama: { api: "openai-completions", models: [{ id: "old" }] } } };
		const replacement = { api: "openai-completions", models: [{ id: "new" }] };
		const merged = mergeCustomProvider(current, "ollama", replacement);
		expect(merged.providers.ollama).toEqual(replacement);
	});
});

describe("removeProvider", () => {
	it("removes a present provider and returns a new ModelsJson without that key", () => {
		const current: ModelsJson = {
			providers: {
				anthropic: { api: "anthropic-messages", models: [{ id: "a" }] },
				ollama: { api: "openai-completions", models: [{ id: "llama3.1" }] },
			},
		};
		const next = removeProvider(current, "ollama");
		expect(Object.keys(next.providers).sort()).toEqual(["anthropic"]);
		expect(next.providers.ollama).toBeUndefined();
	});

	it("is a no-op for an absent provider (returns the same ModelsJson)", () => {
		const current: ModelsJson = { providers: { anthropic: { api: "anthropic-messages", models: [{ id: "a" }] } } };
		const next = removeProvider(current, "missing");
		expect(next).toBe(current);
	});

	it("does not mutate the input", () => {
		const current: ModelsJson = {
			providers: {
				anthropic: { api: "anthropic-messages", models: [{ id: "a" }] },
				ollama: { api: "openai-completions", models: [{ id: "llama3.1" }] },
			},
		};
		const snapshot = JSON.parse(JSON.stringify(current));
		removeProvider(current, "ollama");
		expect(current).toEqual(snapshot);
	});
});

describe("hideBuiltInProvider", () => {
	it("sets models:[] on a present provider and keeps the provider entry", () => {
		const current: ModelsJson = {
			providers: {
				anthropic: { api: "anthropic-messages", models: [{ id: "a" }] },
				ollama: { api: "openai-completions", models: [{ id: "llama3.1" }] },
			},
		};
		const next = hideBuiltInProvider(current, "ollama");
		// The provider entry is still there.
		expect(next.providers.ollama).toBeDefined();
		// But with an empty models list.
		expect(next.providers.ollama?.models).toEqual([]);
		// Other providers are unaffected.
		expect(next.providers.anthropic).toEqual(current.providers.anthropic);
	});

	it("is a no-op for an absent provider (returns the same ModelsJson)", () => {
		const current: ModelsJson = { providers: { anthropic: { api: "anthropic-messages", models: [{ id: "a" }] } } };
		const next = hideBuiltInProvider(current, "missing");
		expect(next).toBe(current);
	});

	it("does not mutate the input", () => {
		const current: ModelsJson = {
			providers: { anthropic: { api: "anthropic-messages", models: [{ id: "a" }] } },
		};
		const snapshot = JSON.parse(JSON.stringify(current));
		hideBuiltInProvider(current, "anthropic");
		expect(current).toEqual(snapshot);
	});
});
