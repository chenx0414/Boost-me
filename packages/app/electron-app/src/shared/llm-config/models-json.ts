/**
 * Read / write / validate `~/.pi/agent/models.json` — the Pi runtime's
 * override file for built-in and custom providers (req-9).
 *
 * Schema mirrors the file the vendored Pi agent reads at startup
 * (see `packages/coding-agent/src/core/models-json.ts`). The app-shell
 * is the only writer; Pi is the only reader. We validate with Zod
 * before writing so a corrupt entry never gets persisted, and we
 * surface bad / missing files as `null` (with a one-line warn) so
 * the renderer can show "models.json 解析失败" instead of crashing.
 *
 * Atomic writes: tmp + rename, so a partial write never replaces the
 * good file. Mode is 0644 (default) — this file contains provider
 * metadata, not secrets; API keys live in `auth.json` (0600).
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** Zod schema for a single model entry under a provider. */
const ModelSchema = z.object({
	id: z.string().min(1),
	name: z.string().optional(),
	reasoning: z.boolean().optional(),
	input: z.array(z.enum(["text", "image"])).optional(),
	contextWindow: z.number().int().positive().optional(),
	maxTokens: z.number().int().positive().optional(),
	cost: z
		.object({
			input: z.number(),
			output: z.number(),
			cacheRead: z.number(),
			cacheWrite: z.number(),
		})
		.optional(),
	thinkingLevelMap: z.record(z.string().nullable()).optional(),
	compat: z.record(z.unknown()).optional(),
});

/** Zod schema for a single provider entry. */
const ProviderSchema = z.object({
	baseUrl: z.string().optional(),
	api: z.string().min(1),
	apiKey: z.string().optional(),
	authHeader: z.boolean().optional(),
	headers: z.record(z.string()).optional(),
	models: z.array(ModelSchema),
	modelOverrides: z.record(z.record(z.unknown())).optional(),
});

export const ModelsJsonSchema = z.object({
	providers: z.record(ProviderSchema),
});

export type ModelsJson = z.infer<typeof ModelsJsonSchema>;
export type ProviderEntry = ModelsJson["providers"][string];

/** Resolve the on-disk path of `models.json` for the given agent dir. */
export const modelsJsonPath = (agentDir: string): string => join(agentDir, "models.json");

/** Read + validate models.json. Returns `null` for missing / unparseable /
 *  schema-violating files; the caller is expected to surface this as a UI
 *  warning rather than throw. */
export function readModelsJson(agentDir: string): ModelsJson | null {
	const file = modelsJsonPath(agentDir);
	if (!existsSync(file)) return null;
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (error) {
		// eslint-disable-next-line no-console
		console.warn(
			`readModelsJson: failed to read ${file}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		// eslint-disable-next-line no-console
		console.warn(
			`readModelsJson: invalid JSON at ${file}: ${error instanceof Error ? error.message : String(error)}`,
		);
		return null;
	}
	const result = ModelsJsonSchema.safeParse(parsed);
	if (!result.success) {
		// eslint-disable-next-line no-console
		console.warn(
			`readModelsJson: invalid schema at ${file}: ${result.error.issues
				.map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
				.join("; ")}`,
		);
		return null;
	}
	return result.data;
}

/** Atomic write (tmp + rename). Throws on schema violation; the caller
 *  is responsible for surfacing the message to the renderer. */
export function writeModelsJson(agentDir: string, content: ModelsJson): void {
	const result = ModelsJsonSchema.safeParse(content);
	if (!result.success) {
		throw new Error(
			`writeModelsJson: schema violation: ${result.error.issues
				.map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
				.join("; ")}`,
		);
	}
	const file = modelsJsonPath(agentDir);
	const tmpFile = `${file}.tmp-${process.pid}-${Date.now()}`;
	writeFileSync(tmpFile, JSON.stringify(result.data, null, 2), "utf8");
	renameSync(tmpFile, file);
}

/** Add or replace a single provider entry. Returns a new ModelsJson
 *  (immutable — the input is never mutated). */
export function mergeCustomProvider(current: ModelsJson, name: string, provider: ProviderEntry): ModelsJson {
	return {
		providers: {
			...current.providers,
			[name]: provider,
		},
	};
}

/** Remove a provider entry. Returns a new ModelsJson. No-op when the
 *  named provider is absent. */
export function removeProvider(current: ModelsJson, name: string): ModelsJson {
	if (!(name in current.providers)) return current;
	const next: ModelsJson["providers"] = { ...current.providers };
	delete next[name];
	return { providers: next };
}

/** Hide a built-in provider by replacing its `models` with `[]`. The
 *  provider entry stays in the file (so Pi keeps the provider in its
 *  registry) but no models are exposed. No-op when absent. */
export function hideBuiltInProvider(current: ModelsJson, name: string): ModelsJson {
	const existing = current.providers[name];
	if (!existing) return current;
	return {
		providers: {
			...current.providers,
			[name]: { ...existing, models: [] },
		},
	};
}
