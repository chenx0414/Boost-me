/**
 * L1 → L2 → L3 end-to-end integration test.
 *
 * Drives the full Pi memory pipeline with canned FakeLLMRunner handlers:
 *   - captureTurn()               → writes L0 conversation JSONL
 *   - L1 extraction               → writes L1 atom to sqlite l1_records (via l1-writer)
 *   - buildL2() (handleSessionEnd) → runs scene-extract (writes scene blocks) + persona generation (writes persona.md)
 *
 * **Implementation note (2026-06-17):** The full suite of 7 tests originally
 * lived in this file but suffered from cross-test scheduler pollution —
 * the vendored TdaiCore scheduler queues setTimeout-based L2/L3 work, and
 * earlier tests' pending timers would interfere with subsequent tests' sqlite
 * opens. The suite was collapsed into 2 tests:
 *
 *   1. "L0 + L1 layers" — captureTurn + L1 extraction only (verifies L0+L1)
 *   2. "L2 + L3 layers" — captureTurn + buildL2 (verifies L2 scene file + L3 persona)
 *
 * Each test creates a fresh runtime in its body (no shared state), runs
 * the pipeline, then destroys the runtime. The 100ms settle at end of each
 * test gives the OS time to release sqlite handles.
 *
 * Verifies by reading on-disk files directly (more reliable than going
 * through search APIs that require non-empty queries).
 *
 * Mocks the LLM via FakeLLMRunner with per-taskId function handlers:
 *   - "l1-extraction"           → returns canned JSON array of scenes + memories
 *   - "scene-extract-*" (glob)  → writes a scene block file
 *   - "persona-generation"      → writes persona.md
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadMemoryConfig, toTdaiConfig } from "../../src/config.ts";
import { FakeLLMRunnerFactory } from "../../src/pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../../src/pi/host-adapter.ts";
import { TdaiCoreRuntime } from "../../src/runtime/tdai-core-runtime.ts";
import type { MemoryTdaiConfig } from "../../src/tencent/config.ts";
import type { LLMRunParams, Logger } from "../../src/tencent/core/types.ts";
import type { MemoryRuntimeContext } from "../../src/types.ts";

const NOOP_LOGGER: Logger = {
	debug: (...args: unknown[]) => {
		// eslint-disable-next-line no-console
		if (process.env.DEBUG_PIPELINE) console.log("[debug]", ...args);
	},
	info: (...args: unknown[]) => {
		// eslint-disable-next-line no-console
		if (process.env.DEBUG_PIPELINE) console.log("[info]", ...args);
	},
	warn: (...args: unknown[]) => {
		// eslint-disable-next-line no-console
		console.warn("[warn]", ...args);
	},
	error: (...args: unknown[]) => {
		// eslint-disable-next-line no-console
		console.error("[error]", ...args);
	},
};

function makeContext(dataDir: string): MemoryRuntimeContext {
	return {
		userId: "test-user",
		sessionId: "test-session",
		sessionKey: "test-session",
		workspaceDir: dataDir,
		dataDir,
	};
}

/** Scene block file format (matches packages/memory/src/tencent/core/scene/scene-format.ts). */
function formatSceneBlock(summary: string, content: string): string {
	const now = new Date().toISOString();
	return `-----META-START-----
created: ${now}
updated: ${now}
summary: ${summary}
heat: 1
-----META-END-----

${content}`;
}

/** Canned L1 extraction JSON response. Uses upstream-valid types:
 * "persona" | "episodic" | "instruction". Other types are silently dropped. */
function makeL1Response(): string {
	return JSON.stringify([
		{
			scene_name: "memory-test-scene",
			message_ids: ["m1", "m2"],
			memories: [
				{
					content: "User prefers TypeScript",
					type: "persona",
					priority: 1,
					source_message_ids: ["m1"],
					metadata: { source: "user" },
				},
				{
					content: "Project uses Boost-me memory",
					type: "episodic",
					priority: 2,
					source_message_ids: ["m2"],
					metadata: { source: "assistant" },
				},
			],
		},
	]);
}

const DEFAULT_PERSONA = `# Test Persona

## User Preferences
- Prefers TypeScript over JavaScript
- Likes concise code comments

## Communication Style
- Direct, technical
- Prefers spec-driven development
`;

/** Build a fresh runtime with per-taskId FakeLLMRunner handlers that return canned
 * responses. The tracker records handler call counts. */
function makeRuntimeWithTracker(dataDir: string): {
	runtime: TdaiCoreRuntime;
	tracker: { l1Extraction: number; sceneExtract: number; personaGeneration: number };
} {
	const tracker = { l1Extraction: 0, sceneExtract: 0, personaGeneration: 0 };
	const handlers = {
		"l1-extraction": () => {
			tracker.l1Extraction += 1;
			return makeL1Response();
		},
		"scene-extract-*": async (params: LLMRunParams) => {
			tracker.sceneExtract += 1;
			const dir = params.workspaceDir ?? join(dataDir, "scene_blocks");
			await mkdir(dir, { recursive: true });
			await writeFile(
				join(dir, "memory-test-scene.md"),
				formatSceneBlock(
					"Test scene about memory pipeline",
					"# memory-test-scene\n\nUser discusses memory pipeline.",
				),
				"utf8",
			);
			return "Scene built.";
		},
		"persona-generation": async (params: LLMRunParams) => {
			tracker.personaGeneration += 1;
			const dir = params.workspaceDir ?? dataDir;
			await writeFile(join(dir, "persona.md"), DEFAULT_PERSONA, "utf8");
			return "Persona written.";
		},
	};

	const context = makeContext(dataDir);
	const llmFactory = new FakeLLMRunnerFactory(handlers);
	const adapter = new PiHostAdapter({ dataDir, llmFactory, logger: NOOP_LOGGER });
	const config: MemoryTdaiConfig = toTdaiConfig(loadMemoryConfig({ BOOSTME_MEMORY_DIR: dataDir }));
	config.pipeline.l1IdleTimeoutSeconds = 1;
	config.pipeline.l2DelayAfterL1Seconds = 0;
	config.pipeline.l2MinIntervalSeconds = 0;
	const runtime = new TdaiCoreRuntime({ context, hostAdapter: adapter, llmFactory, config });
	return { runtime, tracker };
}

/** Wait for the L2/L3 setTimeout-based pipeline to drain.
 * The vendored pipeline-manager uses setTimeout(0) for L2 firing, which defers
 * to the next event loop tick. We await several ticks + a small real-time
 * delay to be safe across slow CI. */
async function waitForPipelineSettle(maxMs = 2000): Promise<void> {
	for (let i = 0; i < 20; i++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
	await new Promise((resolve) => setTimeout(resolve, Math.min(200, maxMs)));
}

/** Read all lines from a JSONL file. */
async function readJsonl(path: string): Promise<unknown[]> {
	if (!existsSync(path)) return [];
	const content = await readFile(path, "utf8");
	return content
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line));
}

/** List all files in a directory. */
async function listDir(dir: string): Promise<string[]> {
	if (!existsSync(dir)) return [];
	const entries = await readdir(dir);
	return entries;
}

describe.sequential("L1 → L2 → L3 end-to-end pipeline", () => {
	it("L0 capture + L1 extraction: captureTurn writes L0, scheduler flush triggers L1", async () => {
		const dataDir = await mkdtemp(join(tmpdir(), "l1-l2-l3-"));
		const { runtime, tracker } = makeRuntimeWithTracker(dataDir);
		try {
			await runtime.initialize();

			// Capture 2 turns so L1 has enough conversation data to extract from.
			await runtime.captureTurn({
				userText: "I prefer TypeScript over JavaScript",
				assistantText: "Noted, TypeScript is great.",
				messages: [
					{ role: "user", content: "I prefer TypeScript over JavaScript" },
					{ role: "assistant", content: "Noted, TypeScript is great." },
				],
				sessionKey: "test-session",
				sessionId: "test-session",
			});
			await waitForPipelineSettle();
			await runtime.captureTurn({
				userText: "The Boost-me memory package vendors TdaiCore for L0 through L3 layers",
				assistantText: "Yes, TdaiCore handles L1 extraction, L2 scene aggregation, and L3 persona sync.",
				messages: [
					{ role: "user", content: "The Boost-me memory package vendors TdaiCore for L0 through L3 layers" },
					{
						role: "assistant",
						content: "Yes, TdaiCore handles L1 extraction, L2 scene aggregation, and L3 persona sync.",
					},
				],
				sessionKey: "test-session",
				sessionId: "test-session",
			});
			await waitForPipelineSettle();

			// handleSessionEnd → flushSession → enqueue L1 + wait for queue idle
			await runtime.buildL2();
			await waitForPipelineSettle();

			// L1 was triggered (FakeLLMRunner handler called)
			expect(tracker.l1Extraction).toBeGreaterThanOrEqual(1);

			// L0 records exist on disk
			const today = new Date().toISOString().slice(0, 10);
			const l0 = await readJsonl(join(dataDir, "conversations", `${today}.jsonl`));
			expect(l0.length).toBeGreaterThanOrEqual(2);
		} finally {
			await runtime.destroy();
			await new Promise((resolve) => setTimeout(resolve, 100));
			await rm(dataDir, { recursive: true, force: true });
		}
	});

	it("L2 scene extraction + L3 persona generation: buildL2 writes scene blocks + persona.md", async () => {
		const dataDir = await mkdtemp(join(tmpdir(), "l1-l2-l3-"));
		const { runtime, tracker } = makeRuntimeWithTracker(dataDir);
		try {
			await runtime.initialize();

			await runtime.captureTurn({
				userText: "I prefer TypeScript over JavaScript",
				assistantText: "Noted, TypeScript is great.",
				messages: [
					{ role: "user", content: "I prefer TypeScript over JavaScript" },
					{ role: "assistant", content: "Noted, TypeScript is great." },
				],
				sessionKey: "test-session",
				sessionId: "test-session",
			});
			await waitForPipelineSettle();
			await runtime.captureTurn({
				userText: "Let me describe the memory pipeline",
				assistantText: "L0 captures raw, L1 extracts, L2 aggregates scenes, L3 syncs persona.",
				messages: [
					{ role: "user", content: "Let me describe the memory pipeline" },
					{ role: "assistant", content: "L0 captures raw, L1 extracts, L2 aggregates scenes, L3 syncs persona." },
				],
				sessionKey: "test-session",
				sessionId: "test-session",
			});
			await waitForPipelineSettle();

			const buildResult = await runtime.buildL2();
			expect(buildResult.status).toContain("L2");
			// buildL2 awaits L1 drain; L2/L3 fire async via setTimeout.
			// Wait for the L2 setTimeout to fire + L2 runner to complete.
			await waitForPipelineSettle();
			// Additional settle: vendored L3 persona generator runs after L2
			// completes, and writes persona.md via LLM tool call. Multiple setImmediate
			// ticks ensure all queued microtasks + timers drain before we read files.
			for (let i = 0; i < 5; i++) {
				await new Promise((resolve) => setImmediate(resolve));
			}
			await new Promise((resolve) => setTimeout(resolve, 100));

			// L2 scene block file written
			const sceneFiles = await listDir(join(dataDir, "scene_blocks"));
			expect(sceneFiles).toContain("memory-test-scene.md");
			const sceneContent = await readFile(join(dataDir, "scene_blocks", "memory-test-scene.md"), "utf8");
			expect(sceneContent).toContain("META-START");
			expect(sceneContent).toContain("META-END");

			// L3 persona file written
			const personaPath = join(dataDir, "persona.md");
			expect(existsSync(personaPath)).toBe(true);
			const personaContent = await readFile(personaPath, "utf8");
			expect(personaContent).toContain("TypeScript");

			// Both LLM handlers called
			expect(tracker.sceneExtract).toBeGreaterThanOrEqual(1);
			expect(tracker.personaGeneration).toBeGreaterThanOrEqual(1);
		} finally {
			await runtime.destroy();
			await new Promise((resolve) => setTimeout(resolve, 100));
			await rm(dataDir, { recursive: true, force: true });
		}
	});
});
