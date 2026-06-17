import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	mergeCustomProvider,
	readModelsJson,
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
		const merged = mergeCustomProvider(current, "ollama", { api: "openai-completions", models: [{ id: "llama3.1" }] });
		expect(Object.keys(merged.providers).sort()).toEqual(["anthropic", "ollama"]);
	});
});
