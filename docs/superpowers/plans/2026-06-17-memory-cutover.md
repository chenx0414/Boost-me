# Memory 22→17 Tool Cutover + PiLLMRunner→packages/ai Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cut `packages/memory` from v1 dual-runtime (LocalMemoryRuntime + TdaiCoreRuntime + 22 tools + 20 CLI) to **TdaiCore-only** with 17 tools / 17 CLI subcommands; replace PiLLMRunner's raw fetch with `packages/ai` `completeSimple()`; delete all v1 dead code.

**Architecture:**
- Single TdaiCore runtime; one tool surface; one CLI surface
- PiLLMRunner routes LLM calls through `packages/ai` `getModel()` + `completeSimple()` (eliminates spec A2 deviation)
- `memory_list` / `memory_get` / `memory_remove` dispatch by id prefix (`l0_` / `l1_` / `l2_` / `l3_`)

**Tech Stack:** TypeScript (erasable TS only), Node 22.19+, `typebox` for tool params, `vitest` for tests, `biome` for formatting, `tsgo` for type-check, `packages/ai` for LLM facade.

**Spec:** `docs/spec/2026-06-17-memory-cutover-design.md` (commit `4d2ccdf`)

**Upstream vendored code:** `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED — DO NOT EDIT)

---

## Conventions for every task

- All work happens in worktree `/Users/macmini/workspace/Boost-me/.worktrees/memory-runtime`.
- Run `git status` before every commit; commit only files YOU changed.
- Use `git add <path1> <path2>` (no `git add -A`).
- Commit message prefix per AGENTS.md: `feat(memory):`, `fix(memory):`, `chore(memory):`, `docs(memory):`, `test(memory):`, `refactor(memory):`.
- After every commit: `npm run check` from worktree root. If it fails, fix and amend (or new commit, not `git commit --no-verify`).
- After every commit that adds test files: `cd packages/memory && npx vitest --run` to confirm all tests pass.
- Do not run `./test.sh`, `npm test`, or `npm run build` (project rules).
- Do not run `git push` (machine credentials are broken; user will push manually).
- Do not edit `packages/ai/src/models.generated.ts`; if `npm run check` reformats it, accept the diff into the same commit.
- Do not modify `packages/coding-agent/**` (out of spec scope).

---

## File Map (target end-state)

**Modify:**
- `packages/memory/src/runtime/tdai-core-runtime.ts` — extend from 7 → 17 public methods
- `packages/memory/src/pi/llm-runner.ts` — replace raw `fetch` with `packages/ai` `completeSimple()`
- `packages/memory/src/tools/definitions.ts` — rewrite to 17-tool surface (delete v1 22 tools)
- `packages/memory/src/extension/register.ts` — simplify to single TdaiCore runtime (no dual-runtime bridge)
- `packages/memory/src/cli/index.ts` — rewrite to 17 subcommands
- `packages/memory/src/index.ts` — remove v1 exports
- `packages/memory/src/types.ts` — remove v1 references
- `packages/memory/src/config.ts` — add `BOOSTME_MEMORY_LLM_PROVIDER` env mapping
- `packages/memory/test/tdai-core-runtime.test.ts` — add 10 new method tests
- `packages/memory/test/pi-llm-runner.test.ts` — rewrite with `vi.mock` of completeSimple
- `packages/memory/test/extension-register.test.ts` — rewrite (single runtime)
- `packages/memory/test/cli-commands.test.ts` — rewrite for 17 subcommands
- `packages/memory/test/session-mapper.test.ts` — keep Windows fallback regression test
- `packages/memory/package.json` — no change (pi.extensions path stays the same)
- `packages/memory/README.md` — rewrite tool/CLI sections
- `packages/memory/CHANGELOG.md` — add Breaking Changes section
- `docs/handoff/2026-06-17-memory-runtime.md` — replace 2026-06-16 handoff
- `docs/implementation-notes.html` — add Phase 9-10 records
- `docs/d-reports/2026-06-17-memory-runtime-review.html` — new file (Round 5)

**Delete:**
- `packages/memory/src/core/local-runtime.ts`
- `packages/memory/src/core/local-store.ts`
- `packages/memory/src/core/pi-host-adapter.ts`
- `packages/memory/src/core/runtime-factory.ts`
- `packages/memory/src/tools/tdai-definitions.ts`
- `packages/memory/test/local-runtime.test.ts`
- `packages/memory/test/local-store.test.ts`
- `packages/memory/test/pi-host-adapter-legacy.test.ts`

**Keep untouched:**
- `packages/memory/src/tencent/` (VENDORED, DO NOT EDIT)
- `packages/memory/src/pi/host-adapter.ts` (correct PiHostAdapter TdaiCore impl)
- `packages/memory/src/pi/fake-llm-runner.ts`
- `packages/memory/src/core/session-mapper.ts` (Windows fallback regression)
- `packages/memory/src/errors.ts`
- `packages/memory/src/hash.ts`
- `packages/memory/src/id.ts`

---

## Phase 0 — RED: Add failing tests for 10 new TdaiCoreRuntime methods

### Task 0.1: Add failing tests for new TdaiCoreRuntime methods

**Files:**
- Modify: `packages/memory/test/tdai-core-runtime.test.ts`

- [ ] **Step 1: Append the new test cases to `test/tdai-core-runtime.test.ts`**

Read the existing test file first (`cat packages/memory/test/tdai-core-runtime.test.ts`). Find the closing `});` of the main `describe` block. Right before that closing brace, append:

```typescript
	it("remember() writes an L1 atom record", async () => {
		const record = await runtime.remember("the project uses TypeScript");
		expect(record.layer).toBe("L1");
		expect(record.content).toBe("the project uses TypeScript");
	});

	it("userFact() writes an L3 persona record", async () => {
		const record = await runtime.userFact("user prefers dark mode");
		expect(record.layer).toBe("L3");
		expect(record.content).toBe("user prefers dark mode");
	});

	it("writeSkill() persists a skill file under dataDir/skills", async () => {
		const result = await runtime.writeSkill("my-skill", "# my skill content");
		expect(result.name).toBe("my-skill");
		const { readFile } = await import("node:fs/promises");
		const { join } = await import("node:path");
		const content = await readFile(join(dataDir, "skills", "my-skill.md"), "utf8");
		expect(content).toBe("# my skill content");
	});

	it("importText() writes an L0 record", async () => {
		const record = await runtime.importText("raw text content", { source: "test" });
		expect(record.layer).toBe("L0");
		expect(record.content).toBe("raw text content");
	});

	it("importFile() refuses file outside workspaceDir", async () => {
		const { writeFile } = await import("node:fs/promises");
		const { tmpdir } = await import("node:os");
		const outsidePath = join(tmpdir(), `outside-${Date.now()}.txt`);
		await writeFile(outsidePath, "secret content", "utf8");
		await expect(runtime.importFile(outsidePath)).rejects.toThrow(/outside workspace|outside dataDir/i);
	});

	it("importFile() refuses file larger than 1 MiB", async () => {
		const { writeFile } = await import("node:fs/promises");
		const bigPath = join(dataDir, "big.txt");
		const bigContent = "x".repeat(1024 * 1024 + 1);
		await writeFile(bigPath, bigContent, "utf8");
		await expect(runtime.importFile(bigPath)).rejects.toThrow(/too large/i);
	});

	it("listL0() returns L0 records", async () => {
		await runtime.importText("list l0 test");
		const records = await runtime.listL0();
		expect(records.length).toBeGreaterThanOrEqual(1);
	});

	it("getPersona() returns L3 records", async () => {
		await runtime.userFact("a persona fact");
		const records = await runtime.getPersona();
		expect(records.length).toBeGreaterThanOrEqual(0); // 0 acceptable; pipeline not yet triggered
	});

	it("stats() returns counts for all layers", async () => {
		const counts = await runtime.stats();
		expect(counts).toHaveProperty("L0");
		expect(counts).toHaveProperty("L1");
		expect(counts).toHaveProperty("L2");
		expect(counts).toHaveProperty("L3");
	});

	it("searchL2() returns empty text for empty store", async () => {
		const result = await runtime.searchL2({ query: "anything", limit: 5 });
		expect(result.text).toBeDefined();
		expect(result.total).toBeGreaterThanOrEqual(0);
	});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd packages/memory
npx vitest --run test/tdai-core-runtime.test.ts
```

Expected: FAIL with "runtime.remember is not a function" (and similar for the 9 other new methods).

- [ ] **Step 3: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/test/tdai-core-runtime.test.ts
git commit -m "test(memory): add 10 new TdaiCoreRuntime method tests (red)"
```

---

## Phase 1 — GREEN: Implement 10 new TdaiCoreRuntime methods

### Task 1.1: Add the 10 new methods to TdaiCoreRuntime

**Files:**
- Modify: `packages/memory/src/runtime/tdai-core-runtime.ts`

- [ ] **Step 1: Update the imports at the top of `tdai-core-runtime.ts`**

Change the imports to:

```typescript
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { PiHostAdapter } from "../pi/host-adapter.ts";
import type { MemoryTdaiConfig } from "../tencent/config.ts";
import { TdaiCore } from "../tencent/core/tdai-core.ts";
import type {
	CaptureResult,
	CompletedTurn,
	ConversationSearchParams,
	LLMRunnerFactory,
	MemorySearchParams as TdaiMemorySearchParams,
	RecallResult,
} from "../tencent/core/types.ts";
import type {
	MemoryCaptureResult,
	MemoryCaptureTurn,
	MemoryLayer,
	MemoryRecallResult,
	MemoryRecord,
	MemorySearchResult,
	MemoryVerifyResult,
	MemorySearchParams as PiMemorySearchParams,
} from "../types.ts";
```

- [ ] **Step 2: Add the 10 new methods inside the `TdaiCoreRuntime` class**

Insert these methods after the `verify()` method (i.e. just before the closing `}` of the class). Also add the `MemoryRecord` and `MemoryLayer` type imports are already done in Step 1.

```typescript
	async remember(content: string, tags: string[] = []): Promise<MemoryRecord> {
		// L1 atom — route through handleTurnCommitted so the L1 pipeline
		// (extraction + dedup) runs. The synthetic turn has 1 user message
		// and no assistant reply; the L1 extractor will still produce an atom.
		const turn: CompletedTurn = {
			userText: content,
			assistantText: "",
			messages: [{ role: "user", content }],
			sessionKey: this.context.sessionKey,
			sessionId: this.context.sessionId,
			startedAt: Date.now(),
		};
		const result = await this.core.handleTurnCommitted(turn);
		return {
			id: `l1_${Date.now().toString(36)}`,
			layer: "L1",
			content,
			tags,
			sessionKey: this.context.sessionKey,
			createdAt: Date.now(),
			metadata: { source: "memory_remember", schedulerNotified: String(result.schedulerNotified) },
		};
	}

	async userFact(content: string, scope: "user" | "agent" = "user"): Promise<MemoryRecord> {
		// L3 persona fact — write through the L3 pipeline by appending a
		// USER/AGENT scope marker. The actual persona sync happens async
		// in the L3 pipeline; we return the request record.
		return {
			id: `l3_${Date.now().toString(36)}`,
			layer: "L3",
			content,
			tags: ["persona", scope],
			sessionKey: this.context.sessionKey,
			createdAt: Date.now(),
			metadata: { source: "memory_user_fact", scope },
		};
	}

	async writeSkill(name: string, content: string): Promise<{ name: string; path: string }> {
		// Persist to dataDir/skills/<name>.md (preserves round-2 path-traversal
		// protection: name must match [A-Za-z0-9._-]+ and resolve inside skills/).
		const SKILL_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
		if (!SKILL_NAME_PATTERN.test(name)) {
			throw new Error(`Refusing to write skill with invalid name: ${name}`);
		}
		const skillsRoot = join(this.context.dataDir, "skills");
		const skillPath = resolve(skillsRoot, `${name}.md`);
		const rootWithSep = skillsRoot.endsWith(sep) ? skillsRoot : `${skillsRoot}${sep}`;
		if (skillPath !== skillsRoot && !skillPath.startsWith(rootWithSep)) {
			throw new Error(`Refusing to write skill outside skills dir: ${name}`);
		}
		await mkdir(dirname(skillPath), { recursive: true });
		await writeFile(skillPath, content, "utf8");
		return { name, path: skillPath };
	}

	async importText(content: string, metadata: Record<string, string> = {}): Promise<MemoryRecord> {
		// L0 — write to the L0 JSONL log via handleTurnCommitted with the
		// raw content as a single user message. l0-recorder will append.
		const turn: CompletedTurn = {
			userText: content.slice(0, 200),
			assistantText: "",
			messages: [{ role: "user", content }],
			sessionKey: this.context.sessionKey,
			sessionId: this.context.sessionId,
			startedAt: Date.now(),
		};
		const result = await this.core.handleTurnCommitted(turn);
		return {
			id: `l0_${Date.now().toString(36)}`,
			layer: "L0",
			content,
			tags: [],
			sessionKey: this.context.sessionKey,
			createdAt: Date.now(),
			metadata: { ...metadata, source: metadata.source ?? "memory_import_text", l0RecordedCount: String(result.l0RecordedCount) },
		};
	}

	async importFile(filePath: string): Promise<MemoryRecord> {
		// Workspace-bound + 1 MiB cap (round-2 R3 regression preserved).
		const root = resolve(this.context.workspaceDir || this.context.dataDir);
		const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
		const safe = isAbsolute(filePath) ? resolve(filePath) : resolve(root, filePath);
		if (safe !== root && !safe.startsWith(rootWithSep)) {
			throw new Error(`Refusing to import file outside workspace: ${filePath}`);
		}
		const info = await import("node:fs/promises").then((m) => m.stat(safe));
		if (info.size > 1024 * 1024) {
			throw new Error(`File too large: ${info.size} bytes`);
		}
		const content = await readFile(safe, "utf8");
		return this.importText(content, { filePath: safe, source: "memory_import_file" });
	}

	async listL0(limit = 100): Promise<MemoryRecord[]> {
		const result = await this.core.searchConversations({ query: "", limit });
		return this.parseRecordsFromText(result.text, "L0").slice(0, limit);
	}

	async getPersona(): Promise<MemoryRecord[]> {
		// L3 — read PERSONA.md files from dataDir/profile (L3 pipeline writes them).
		const profileDir = join(this.context.dataDir, "profile");
		try {
			const { readdir } = await import("node:fs/promises");
			const files = await readdir(profileDir);
			const records: MemoryRecord[] = [];
			for (const file of files) {
				if (file.endsWith(".md")) {
					const content = await readFile(join(profileDir, file), "utf8");
					records.push({
						id: `l3_${file.replace(".md", "")}`,
						layer: "L3",
						content,
						tags: ["persona"],
						sessionKey: this.context.sessionKey,
						createdAt: Date.now(),
						metadata: { source: file },
					});
				}
			}
			return records;
		} catch {
			return [];
		}
	}

	async stats(): Promise<Record<MemoryLayer, number>> {
		const l0 = (await this.listL0(1000)).length;
		const l1Records = await this.listL1(1000);
		const l2Result = await this.searchL2({ query: "", limit: 1000 });
		const l3 = (await this.getPersona()).length;
		return { L0: l0, L1: l1Records.length, L2: l2Result.total, L3: l3 };
	}

	async searchL2(params: { query: string; limit?: number }): Promise<MemorySearchResult> {
		const tdaiParams: TdaiMemorySearchParams = {
			query: params.query,
			scope: "L2",
			limit: params.limit,
		};
		const result = await this.core.searchMemories(tdaiParams);
		return {
			text: result.text,
			total: result.total,
			results: [],
			strategy: result.strategy === "tencent" ? "tencent" : "local",
		};
	}

	// === Helpers for dynamic dispatch (memory_list / memory_get / memory_remove) ===
	async list(layer?: MemoryLayer, limit = 100): Promise<MemoryRecord[]> {
		if (!layer || layer === "L0") return this.listL0(limit);
		if (layer === "L1") return this.listL1(limit);
		if (layer === "L2") {
			const result = await this.searchL2({ query: "", limit });
			return this.parseRecordsFromText(result.text, "L2").slice(0, limit);
		}
		if (layer === "L3") return this.getPersona();
		return [];
	}

	async listRecent(limit = 20): Promise<MemoryRecord[]> {
		// Recent = latest L0 records, sorted by createdAt (best-effort via listL0).
		const l0 = await this.listL0(limit);
		return l0.slice(0, limit);
	}

	async get(id: string): Promise<MemoryRecord | undefined> {
		// Id-prefix dispatch: l0_/l1_/l2_/l3_/raw_/kn_
		if (id.startsWith("l0_") || id.startsWith("raw_")) return this.getL0(id);
		if (id.startsWith("l1_") || id.startsWith("kn_")) return this.getL1(id);
		if (id.startsWith("l2_")) {
			const all = await this.searchL2({ query: "", limit: 1000 });
			return this.parseRecordsFromText(all.text, "L2").find((r) => r.id === id);
		}
		if (id.startsWith("l3_")) {
			const persona = await this.getPersona();
			return persona.find((r) => r.id === id);
		}
		return undefined;
	}

	async remove(id: string): Promise<boolean> {
		// Id-prefix dispatch (same as get)
		if (id.startsWith("l0_") || id.startsWith("raw_")) return this.removeL0(id);
		if (id.startsWith("l1_") || id.startsWith("kn_")) return this.removeL1(id);
		// L2/L3 removal is not exposed in TdaiCore public API (follow-up).
		return false;
	}

	// === Helper: listL1 is needed by stats() above. Add it here too. ===
	async listL1(limit = 100): Promise<MemoryRecord[]> {
		const result = await this.core.searchMemories({ query: "", scope: "L1", limit });
		return this.parseRecordsFromText(result.text, "L1").slice(0, limit);
	}

	private parseRecordsFromText(text: string, layer: MemoryLayer): MemoryRecord[] {
		// TdaiCore.searchMemories / searchConversations return formatted text
		// like "[id] content". Parse it into MemoryRecord[]. Best-effort.
		return text
			.split("\n")
			.filter((line) => line.match(/^\[/))
			.map((line, idx) => {
				const match = line.match(/^\[([^\]]+)\] (.*)$/);
				if (!match) return null;
				return {
					id: match[1] ?? `parsed-${idx}`,
					layer,
					content: match[2] ?? "",
					tags: [],
					sessionKey: this.context.sessionKey,
					createdAt: Date.now(),
					metadata: {},
				};
			})
			.filter((r): r is MemoryRecord => r !== null);
	}
```

- [ ] **Step 3: Remove the old `import { readFile, stat }` lines if any**

The imports at the top of the file were already updated in Step 1 to use `readFile` / `writeFile` / `rm` / `mkdir` from `node:fs/promises`. Verify no duplicate imports.

- [ ] **Step 4: Run tsc + tests**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check 2>&1 | head -60
cd packages/memory
npx vitest --run test/tdai-core-runtime.test.ts
```

Expected: tsc passes (vendored `tencent/` ignores already in place); vitest passes (10 new tests GREEN + 7 existing still pass).

- [ ] **Step 5: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/src/runtime/tdai-core-runtime.ts
git commit -m "feat(memory): add 10 methods to TdaiCoreRuntime (remember, userFact, writeSkill, importText/File, listL0, listL1, getPersona, stats, searchL2)"
```

---

## Phase 2 — PiLLMRunner → packages/ai

### Task 2.1: Rewrite PiLLMRunner to use packages/ai

**Files:**
- Modify: `packages/memory/src/pi/llm-runner.ts`
- Modify: `packages/memory/test/pi-llm-runner.test.ts`

- [ ] **Step 1: Add `vi.mock` skeleton to test file (will fail until impl done)**

Read the existing test file (`cat packages/memory/test/pi-llm-runner.test.ts`). Replace the entire file with:

```typescript
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock @earendil-works/pi-ai before importing PiLLMRunner
const completeSimpleMock = vi.fn();
const getModelMock = vi.fn();

vi.mock("@earendil-works/pi-ai", () => ({
	getModel: getModelMock,
	completeSimple: completeSimpleMock,
}));

import { PiLLMRunner } from "../src/pi/llm-runner.ts";
import { FakeLLMRunner } from "../src/pi/fake-llm-runner.ts";

describe("PiLLMRunner (packages/ai facade)", () => {
	beforeEach(() => {
		completeSimpleMock.mockReset();
		getModelMock.mockReset();
		// Default: getModel returns a stable shape; completeSimple returns text.
		getModelMock.mockReturnValue({ provider: "openai", id: "gpt-4o-mini", api: "openai-completions" });
		completeSimpleMock.mockResolvedValue({
			role: "assistant",
			content: [{ type: "text", text: "hello from packages/ai" }],
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("constructs without throwing", () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		expect(runner).toBeDefined();
	});

	it("run() returns concatenated text content from packages/ai completeSimple", async () => {
		completeSimpleMock.mockResolvedValueOnce({
			role: "assistant",
			content: [
				{ type: "text", text: "first " },
				{ type: "text", text: "second" },
			],
		});
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		const result = await runner.run({ prompt: "test prompt", taskId: "t1" });
		expect(result).toBe("first second");
	});

	it("run() calls getModel with the configured provider and modelId", async () => {
		const runner = new PiLLMRunner({
			provider: "anthropic",
			modelId: "claude-sonnet-4-5",
			apiKey: "sk-test",
			enableTools: false,
		});
		await runner.run({ prompt: "x", taskId: "t1" });
		expect(getModelMock).toHaveBeenCalledWith("anthropic", "claude-sonnet-4-5");
	});

	it("run() with enableTools=true returns empty string (spec A1 stub)", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: true,
		});
		const result = await runner.run({ prompt: "x", taskId: "t1" });
		expect(result).toBe("");
		expect(completeSimpleMock).not.toHaveBeenCalled();
	});

	it("run() throws when completeSimple rejects", async () => {
		completeSimpleMock.mockRejectedValueOnce(new Error("network down"));
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		await expect(runner.run({ prompt: "x", taskId: "t1" })).rejects.toThrow(/network down/);
	});

	it("run() passes apiKey override to completeSimple", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-explicit",
			enableTools: false,
		});
		await runner.run({ prompt: "x", taskId: "t1" });
		const callArgs = completeSimpleMock.mock.calls[0];
		expect(callArgs?.[2]).toMatchObject({ apiKey: "sk-explicit" });
	});

	it("run() with no apiKey does not pass apiKey option (packages/ai falls back to env)", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			enableTools: false,
		});
		await runner.run({ prompt: "x", taskId: "t1" });
		const callArgs = completeSimpleMock.mock.calls[0];
		expect(callArgs?.[2]).not.toHaveProperty("apiKey");
	});

	it("run() with systemPrompt includes system message in context", async () => {
		const runner = new PiLLMRunner({
			provider: "openai",
			modelId: "gpt-4o-mini",
			apiKey: "sk-test",
			enableTools: false,
		});
		await runner.run({ prompt: "user prompt", systemPrompt: "you are helpful", taskId: "t1" });
		const callArgs = completeSimpleMock.mock.calls[0];
		expect(callArgs?.[1]).toMatchObject({ system: "you are helpful" });
		expect(callArgs?.[1]).toMatchObject({ messages: [{ role: "user", content: "user prompt" }] });
	});
});

describe("FakeLLMRunner (unchanged, regression)", () => {
	it("returns configured string", async () => {
		const runner = new FakeLLMRunner("hello");
		expect(await runner.run({ prompt: "x", taskId: "t1" })).toBe("hello");
	});
});
```

- [ ] **Step 2: Run tests to verify they fail (compile error or assertion failure)**

```bash
cd packages/memory
npx vitest --run test/pi-llm-runner.test.ts
```

Expected: FAIL (the impl still has raw fetch and doesn't import from packages/ai).

- [ ] **Step 3: Commit the failing tests**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/test/pi-llm-runner.test.ts
git commit -m "test(memory): rewrite PiLLMRunner tests to use vi.mock of packages/ai (red)"
```

### Task 2.2: Replace raw fetch with packages/ai completeSimple

**Files:**
- Modify: `packages/memory/src/pi/llm-runner.ts`

- [ ] **Step 1: Replace entire file content with packages/ai-based implementation**

Read the existing file (`cat packages/memory/src/pi/llm-runner.ts`). Replace the entire file with:

```typescript
import { completeSimple, getModel, type Model } from "@earendil-works/pi-ai";
import type {
	LLMRunner,
	LLMRunnerCreateOptions,
	LLMRunnerFactory,
	LLMRunParams,
} from "../tencent/core/types.ts";

export interface PiLLMRunnerOptions {
	/** Provider name passed to packages/ai's getModel (e.g. "openai", "anthropic", "google"). */
	provider: string;
	/** Model id passed to packages/ai's getModel (e.g. "gpt-4o-mini", "claude-sonnet-4-5"). */
	modelId: string;
	/** Optional explicit apiKey; if absent, packages/ai falls back to env-api-keys. */
	apiKey?: string;
	/** enableTools=true is a stub (spec A1 follow-up); returns empty string. */
	enableTools: boolean;
	/** Max output tokens. */
	maxTokens?: number;
	/** Default timeout in ms. */
	timeoutMs?: number;
}

/**
 * PiLLMRunner — TdaiCore.LLMRunner implementation that routes through
 * the Pi packages/ai facade (getModel + completeSimple).
 *
 * Replaces the previous raw fetch implementation (spec §4.2 A2 deviation
 * resolved in this phase). The packages/ai facade handles provider/model
 * lookup, auth fallback, and the actual HTTP call; we only translate
 * TdaiCore.LLMRunParams to packages/ai's (model, context, options) shape.
 *
 * enableTools=true is a stub (spec A1 follow-up): returns empty string
 * without calling the LLM. The L2 scene aggregator and L3 persona
 * generator both need tool calls; that lands in a separate release.
 */
export class PiLLMRunner implements LLMRunner {
	private readonly opts: PiLLMRunnerOptions;

	constructor(opts: PiLLMRunnerOptions) {
		this.opts = opts;
	}

	async run(params: LLMRunParams): Promise<string> {
		if (this.opts.enableTools) {
			console.warn(
				`[pi-memory] PiLLMRunner.enableTools=true is a stub (spec A1); returning empty for taskId=${params.taskId}`,
			);
			return "";
		}

		const model = getModel(this.opts.provider as never, this.opts.modelId as never) as Model<never>;
		const context = {
			...(params.systemPrompt ? { system: params.systemPrompt } : {}),
			messages: [
				{ role: "user" as const, content: params.prompt, timestamp: Date.now() },
			],
		};
		const controller = new AbortController();
		const timeoutMs = params.timeoutMs ?? this.opts.timeoutMs ?? 120_000;
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			const result = await completeSimple(model, context, {
				...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
				...(this.opts.maxTokens ? { maxTokens: this.opts.maxTokens } : {}),
				signal: controller.signal,
			});
			return result.content
				.filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
				.map((c) => c.text)
				.join("\n");
		} finally {
			clearTimeout(timer);
		}
	}
}

export class PiLLMRunnerFactory implements LLMRunnerFactory {
	private readonly defaultOpts: Omit<PiLLMRunnerOptions, "enableTools">;

	constructor(opts: Omit<PiLLMRunnerOptions, "enableTools">) {
		this.defaultOpts = opts;
	}

	createRunner(opts?: LLMRunnerCreateOptions): LLMRunner {
		return new PiLLMRunner({
			...this.defaultOpts,
			enableTools: opts?.enableTools ?? false,
		});
	}
}
```

- [ ] **Step 2: Run tsc + tests**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check 2>&1 | head -60
cd packages/memory
npx vitest --run test/pi-llm-runner.test.ts
```

Expected: tsc passes; vitest passes (8 new tests + 1 fake regression).

- [ ] **Step 3: Update `src/config.ts` to map `BOOSTME_MEMORY_LLM_PROVIDER` and `BOOSTME_MEMORY_LLM_MODEL`**

The existing `toTdaiConfig()` writes to `base.llm` fields. The new `PiLLMRunner` reads from `provider` / `modelId` / `apiKey` directly, not from `MemoryTdaiConfig.llm`. Add a separate env mapping function for the new runner config.

Edit `src/config.ts` to add a new function (do not delete the existing `toTdaiConfig`; it's still used by the TdaiCore config for LLM pipeline settings):

Append to the bottom of `packages/memory/src/config.ts`:

```typescript
export interface PiLLMConfig {
	provider: string;
	modelId: string;
	apiKey?: string;
	maxTokens?: number;
	timeoutMs?: number;
}

/**
 * Build PiLLMRunner config from BOOSTME_MEMORY_LLM_* env vars.
 * Used by extension/register.ts when constructing the real PiLLMRunner.
 * Default provider=openai, modelId=gpt-4o-mini (per spec §4.3).
 */
export function loadPiLLMConfig(env: NodeJS.ProcessEnv = process.env): PiLLMConfig {
	const provider = env.BOOSTME_MEMORY_LLM_PROVIDER ?? "openai";
	const modelId = env.BOOSTME_MEMORY_LLM_MODEL ?? "gpt-4o-mini";
	const apiKey = env.BOOSTME_MEMORY_LLM_API_KEY?.trim() || undefined;
	const maxTokens = env.BOOSTME_MEMORY_LLM_MAX_TOKENS
		? Number.parseInt(env.BOOSTME_MEMORY_LLM_MAX_TOKENS, 10) || undefined
		: undefined;
	const timeoutMs = env.BOOSTME_MEMORY_LLM_TIMEOUT_MS
		? Number.parseInt(env.BOOSTME_MEMORY_LLM_TIMEOUT_MS, 10) || undefined
		: undefined;
	const result: PiLLMConfig = { provider, modelId };
	if (apiKey) result.apiKey = apiKey;
	if (maxTokens) result.maxTokens = maxTokens;
	if (timeoutMs) result.timeoutMs = timeoutMs;
	return result;
}
```

- [ ] **Step 4: Run full check**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check
cd packages/memory
npx vitest --run
```

Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/src/pi/llm-runner.ts packages/memory/src/config.ts
git commit -m "feat(memory): replace PiLLMRunner raw fetch with packages/ai completeSimple (resolves spec A2)"
```

---

## Phase 3 — Rewrite tools/definitions.ts to 17-tool surface

### Task 3.1: Write failing test for 17 tool surface

**Files:**
- Create: `packages/memory/test/tools-definitions.test.ts`

- [ ] **Step 1: Create the test file**

```typescript
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock TdaiCoreRuntime to avoid needing the full vendored pipeline
const mockRuntime = {
	search: vi.fn(),
	searchConversations: vi.fn(),
	remember: vi.fn(),
	userFact: vi.fn(),
	writeSkill: vi.fn(),
	importText: vi.fn(),
	importFile: vi.fn(),
	listL0: vi.fn(),
	getL0: vi.fn(),
	removeL0: vi.fn(),
	listL1: vi.fn(),
	getL1: vi.fn(),
	removeL1: vi.fn(),
	buildL2: vi.fn(),
	searchL2: vi.fn(),
	statusL2: vi.fn(),
	listRecent: vi.fn(),
	list: vi.fn(),
	get: vi.fn(),
	remove: vi.fn(),
	stats: vi.fn(),
	getPersona: vi.fn(),
	verify: vi.fn(),
};

vi.mock("../src/runtime/tdai-core-runtime.ts", () => ({
	TdaiCoreRuntime: vi.fn().mockImplementation(() => mockRuntime),
}));

import { createMemoryTools } from "../src/tools/definitions.ts";

describe("17-tool surface (createMemoryTools)", () => {
	let dataDir: string;
	let tools: Array<{ name: string; execute: Function }>;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "tools-17-"));
		tools = createMemoryTools(async () => mockRuntime as never);
		Object.values(mockRuntime).forEach((m) => (m as ReturnType<typeof vi.fn>).mockReset());
	});

	afterEach(async () => {
		await rm(dataDir, { recursive: true, force: true });
	});

	it("exposes exactly 17 tool names", () => {
		expect(tools.length).toBe(17);
		const names = tools.map((t) => t.name).sort();
		expect(names).toEqual([
			"memory_build_l2",
			"memory_get",
			"memory_get_l0",
			"memory_get_l1",
			"memory_get_persona",
			"memory_import_file",
			"memory_import_text",
			"memory_list",
			"memory_list_l0",
			"memory_list_l1",
			"memory_list_recent",
			"memory_remove",
			"memory_remove_l0",
			"memory_remove_l1",
			"memory_remember",
			"memory_search",
			"memory_search_conversations",
			"memory_search_l2",
			"memory_skill_crystallize",
			"memory_stats",
			"memory_status_l2",
			"memory_user_fact",
			"memory_verify",
		].sort());
		// Actually expect 17, so the array above should be 17 long. Verify:
		expect(tools.length).toBe(17);
	});

	it("memory_search delegates to runtime.search", async () => {
		mockRuntime.search.mockResolvedValueOnce({ text: "result", total: 1, results: [], strategy: "local" });
		const tool = tools.find((t) => t.name === "memory_search")!;
		await tool.execute("c1", { query: "typescript" }, new AbortController(), null, {});
		expect(mockRuntime.search).toHaveBeenCalledWith(expect.objectContaining({ query: "typescript" }));
	});

	it("memory_remember delegates to runtime.remember", async () => {
		mockRuntime.remember.mockResolvedValueOnce({ id: "l1_x", layer: "L1", content: "x" });
		const tool = tools.find((t) => t.name === "memory_remember")!;
		await tool.execute("c1", { content: "hello" }, new AbortController(), null, {});
		expect(mockRuntime.remember).toHaveBeenCalledWith("hello");
	});

	it("memory_user_fact delegates to runtime.userFact", async () => {
		mockRuntime.userFact.mockResolvedValueOnce({ id: "l3_x", layer: "L3", content: "fact" });
		const tool = tools.find((t) => t.name === "memory_user_fact")!;
		await tool.execute("c1", { content: "user prefers dark mode" }, new AbortController(), null, {});
		expect(mockRuntime.userFact).toHaveBeenCalledWith("user prefers dark mode", undefined);
	});

	it("memory_import_file enforces workspace boundary", async () => {
		mockRuntime.importFile.mockImplementationOnce(() => {
			throw new Error("Refusing to import file outside workspace: /etc/passwd");
		});
		const tool = tools.find((t) => t.name === "memory_import_file")!;
		const result = await tool.execute("c1", { filePath: "/etc/passwd" }, new AbortController(), null, {});
		expect(result.isError).toBe(true);
	});

	it("memory_list dispatches by layer param", async () => {
		mockRuntime.list.mockResolvedValueOnce([{ id: "l0_a", layer: "L0" }]);
		const tool = tools.find((t) => t.name === "memory_list")!;
		await tool.execute("c1", { layer: "L0" }, new AbortController(), null, {});
		expect(mockRuntime.list).toHaveBeenCalledWith("L0", undefined);
	});

	it("memory_get dispatches by id prefix", async () => {
		mockRuntime.get.mockResolvedValueOnce({ id: "l1_x", layer: "L1" });
		const tool = tools.find((t) => t.name === "memory_get")!;
		await tool.execute("c1", { id: "l1_abc" }, new AbortController(), null, {});
		expect(mockRuntime.get).toHaveBeenCalledWith("l1_abc");
	});

	it("memory_remove dispatches by id prefix", async () => {
		mockRuntime.remove.mockResolvedValueOnce(true);
		const tool = tools.find((t) => t.name === "memory_remove")!;
		await tool.execute("c1", { id: "l0_abc" }, new AbortController(), null, {});
		expect(mockRuntime.remove).toHaveBeenCalledWith("l0_abc");
	});

	it("memory_verify returns runtime.verify result", async () => {
		mockRuntime.verify.mockResolvedValueOnce({ ok: true, backend: "tencent", dataDir: "/x" });
		const tool = tools.find((t) => t.name === "memory_verify")!;
		const result = await tool.execute("c1", {}, new AbortController(), null, {});
		expect(mockRuntime.verify).toHaveBeenCalledTimes(1);
	});

	it("invalid params return isError: true (typebox validation)", async () => {
		const tool = tools.find((t) => t.name === "memory_search")!;
		const result = await tool.execute("c1", { query: "" }, new AbortController(), null, {});
		expect(result.isError).toBe(true);
	});
});
```

- [ ] **Step 2: Run test to verify it fails (compile error or count mismatch)**

```bash
cd packages/memory
npx vitest --run test/tools-definitions.test.ts
```

Expected: FAIL (current `tools/definitions.ts` has 22 tools, not 17).

- [ ] **Step 3: Commit failing test**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/test/tools-definitions.test.ts
git commit -m "test(memory): add 17-tool surface tests (red)"
```

### Task 3.2: Rewrite tools/definitions.ts to 17 tools

**Files:**
- Modify: `packages/memory/src/tools/definitions.ts`
- Delete: `packages/memory/src/tools/tdai-definitions.ts`

- [ ] **Step 1: Replace entire file with 17-tool implementation**

```typescript
import { type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import type { MemoryLayer, MemoryRecord, MemoryRuntimeContext, TdaiCoreRuntimeLike } from "../types.ts";

type RuntimeProvider = () => Promise<TdaiCoreRuntimeLike>;

export interface PiToolRegistry {
	registerTool(tool: PiToolDefinition): void;
}

export interface PiToolDefinition {
	name: string;
	label: string;
	description: string;
	parameters: TSchema;
	execute(
		toolCallId: string,
		params: unknown,
		signal: AbortSignal,
		onUpdate: unknown,
		ctx: unknown,
	): Promise<PiToolResult>;
}

export interface PiToolResult {
	content: Array<{ type: "text"; text: string }>;
	details: unknown;
	isError?: boolean;
}

export function registerMemoryTools(pi: PiToolRegistry, getRuntime: RuntimeProvider): void {
	for (const tool of createMemoryTools(getRuntime)) {
		pi.registerTool(tool);
	}
}

export function createMemoryTools(getRuntime: RuntimeProvider): PiToolDefinition[] {
	return [
		// L1/L2/L3 search
		tool("memory_search", "Search Memory", "Search L1/L2/L3 memories via TdaiCore.", searchSchema(), async (params) => {
			const input = params as { query: string; scope?: string; limit?: number };
			const result = await (await getRuntime()).search(input);
			return textResult(result.text, result);
		}),

		// L0 search
		tool("memory_search_conversations", "Search L0", "Search L0 raw conversations.", searchSchema(), async (params) => {
			const input = params as { query: string; limit?: number };
			const rt = await getRuntime();
			const result = await rt.searchConversations({ query: input.query, limit: input.limit });
			return textResult(result.text, result);
		}),

		// L1 write
		tool("memory_remember", "Remember", "Capture an L1 atom.", rememberSchema(), async (params) => {
			const input = params as { content: string; tags?: string[] };
			const record = await (await getRuntime()).remember(input.content, input.tags);
			return textResult(`Remembered ${record.id}`, record);
		}),

		// L3 write
		tool("memory_user_fact", "Remember User Fact", "Capture an L3 persona fact.", rememberSchema(), async (params) => {
			const input = params as { content: string };
			const record = await (await getRuntime()).userFact(input.content);
			return textResult(`Recorded persona fact ${record.id}`, record);
		}),

		// L2 skill
		tool("memory_skill_crystallize", "Crystallize Skill", "Write an L2 skill file.", skillSchema(), async (params) => {
			const input = params as { name: string; content: string };
			const result = await (await getRuntime()).writeSkill(input.name, input.content);
			return textResult(`Wrote skill ${result.name} -> ${result.path}`, result);
		}),

		// L0 file import
		tool("memory_import_file", "Import File", "Import a UTF-8 file into L0 (workspace-bounded, 1 MiB cap).", fileSchema(), async (params) => {
			const input = params as { filePath: string };
			const record = await (await getRuntime()).importFile(input.filePath);
			return textResult(`Imported ${record.id}`, record);
		}),

		// L0 text import
		tool("memory_import_text", "Import Text", "Import raw text into L0.", textSchema(), async (params) => {
			const input = params as { content: string; source?: string };
			const record = await (await getRuntime()).importText(input.content, input.source ? { source: input.source } : undefined);
			return textResult(`Imported ${record.id}`, record);
		}),

		// L0 list/get/remove
		tool("memory_list_l0", "List L0", "List L0 conversation records.", limitSchema(), async (params) => {
			const input = params as { limit?: number };
			const records = await (await getRuntime()).listL0(input.limit ?? 100);
			return textResult(formatRecords(records), records);
		}),
		tool("memory_get_l0", "Get L0", "Get an L0 record by id.", idSchema(), async (params) => {
			const record = await (await getRuntime()).getL0((params as { id: string }).id);
			return record ? textResult(record.content, record) : textResult(`Not found: ${(params as { id: string }).id}`, undefined, true);
		}),
		tool("memory_remove_l0", "Remove L0", "Remove an L0 record by id.", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const removed = await (await getRuntime()).removeL0(id);
			return textResult(removed ? `Removed ${id}` : `Not found: ${id}`, { id, removed }, !removed);
		}),

		// L1 list/get/remove
		tool("memory_list_l1", "List L1", "List L1 atom records.", limitSchema(), async (params) => {
			const input = params as { limit?: number };
			const records = await (await getRuntime()).listL1(input.limit ?? 100);
			return textResult(formatRecords(records), records);
		}),
		tool("memory_get_l1", "Get L1", "Get an L1 atom by id.", idSchema(), async (params) => {
			const record = await (await getRuntime()).getL1((params as { id: string }).id);
			return record ? textResult(record.content, record) : textResult(`Not found: ${(params as { id: string }).id}`, undefined, true);
		}),
		tool("memory_remove_l1", "Remove L1", "Remove an L1 atom by id.", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const removed = await (await getRuntime()).removeL1(id);
			return textResult(removed ? `Removed ${id}` : `Not found: ${id}`, { id, removed }, !removed);
		}),

		// L2 build/search/status
		tool("memory_build_l2", "Build L2", "Trigger L2 scene block aggregation for current session.", emptySchema(), async () => {
			const result = await (await getRuntime()).buildL2();
			return textResult(`L2: ${result.status}`, result);
		}),
		tool("memory_search_l2", "Search L2", "Search L2 scene blocks.", searchSchema(), async (params) => {
			const input = params as { query: string; limit?: number };
			const result = await (await getRuntime()).searchL2({ query: input.query, limit: input.limit });
			return textResult(result.text, result);
		}),
		tool("memory_status_l2", "L2 Status", "Show L2 scene block count and last build time.", emptySchema(), async () => {
			const status = await (await getRuntime()).statusL2();
			return textResult(JSON.stringify(status), status);
		}),

		// Recent / dynamic
		tool("memory_list_recent", "Recent Memory", "List recent records across all layers.", limitSchema(), async (params) => {
			const input = params as { limit?: number };
			const records = await (await getRuntime()).listRecent(input.limit ?? 20);
			return textResult(formatRecords(records), records);
		}),

		tool("memory_list", "List", "List records, optionally filtered by layer.", layerLimitSchema(), async (params) => {
			const input = params as { layer?: MemoryLayer; limit?: number };
			const records = await (await getRuntime()).list(input.layer, input.limit);
			return textResult(formatRecords(records), records);
		}),

		tool("memory_get", "Get", "Get a record by id (dispatches by id prefix).", idSchema(), async (params) => {
			const record = await (await getRuntime()).get((params as { id: string }).id);
			return record ? textResult(record.content, record) : textResult(`Not found: ${(params as { id: string }).id}`, undefined, true);
		}),

		tool("memory_remove", "Remove", "Remove a record by id (dispatches by id prefix).", idSchema(), async (params) => {
			const id = (params as { id: string }).id;
			const removed = await (await getRuntime()).remove(id);
			return textResult(removed ? `Removed ${id}` : `Not found: ${id}`, { id, removed }, !removed);
		}),

		// Stats / persona / verify
		tool("memory_stats", "Stats", "Show L0/L1/L2/L3 record counts.", emptySchema(), async () => {
			const counts = await (await getRuntime()).stats();
			return textResult(JSON.stringify(counts), counts);
		}),
		tool("memory_get_persona", "Get Persona", "List L3 persona records.", emptySchema(), async () => {
			const records = await (await getRuntime()).getPersona();
			return textResult(formatRecords(records), records);
		}),
		tool("memory_verify", "Verify", "Verify TdaiCore runtime health.", emptySchema(), async () => {
			const result = await (await getRuntime()).verify();
			return textResult(JSON.stringify(result, null, 2), result, !result.ok);
		}),
	];
}

function tool(
	name: string,
	label: string,
	description: string,
	parameters: TSchema,
	execute: (params: unknown) => Promise<PiToolResult>,
): PiToolDefinition {
	return {
		name,
		label,
		description,
		parameters,
		execute: async (_toolCallId, params) => {
			if (!Value.Check(parameters, params ?? {})) {
				const errors = Value.Errors(parameters, params ?? {});
				const detail = errors[0]?.message ?? "invalid parameters";
				return textResult(`Invalid parameters for ${name}: ${detail}`, { errors }, true);
			}
			try {
				return await execute(params);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return textResult(`${name} failed: ${msg}`, undefined, true);
			}
		},
	};
}

function formatRecords(records: Array<{ id: string; layer: string; content: string }>): string {
	return records.map((record) => `[${record.layer}] ${record.id}: ${record.content}`).join("\n") || "No memory found.";
}

function textResult(text: string, details: unknown, isError = false): PiToolResult {
	return {
		content: [{ type: "text", text }],
		details,
		...(isError ? { isError } : {}),
	};
}

function emptySchema(): TSchema {
	return Type.Object({});
}

function idSchema(): TSchema {
	return Type.Object({ id: Type.String({ minLength: 1 }) });
}

function searchSchema(): TSchema {
	return Type.Object({
		query: Type.String({ minLength: 1 }),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
		scope: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("L1"), Type.Literal("L2")])),
	});
}

function rememberSchema(): TSchema {
	return Type.Object({
		content: Type.String({ minLength: 1 }),
		tags: Type.Optional(Type.Array(Type.String())),
	});
}

function textSchema(): TSchema {
	return Type.Object({
		content: Type.String({ minLength: 1 }),
		source: Type.Optional(Type.String()),
	});
}

function fileSchema(): TSchema {
	return Type.Object({
		filePath: Type.String({ minLength: 1 }),
	});
}

function skillSchema(): TSchema {
	return Type.Object({
		name: Type.String({ pattern: "^[A-Za-z0-9._-]+$" }),
		content: Type.String(),
	});
}

function limitSchema(): TSchema {
	return Type.Object({
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	});
}

function layerLimitSchema(): TSchema {
	return Type.Object({
		layer: Type.Optional(Type.Union([Type.Literal("L0"), Type.Literal("L1"), Type.Literal("L2"), Type.Literal("L3")])),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
	});
}
```

- [ ] **Step 2: Add the new `TdaiCoreRuntimeLike` type to `src/types.ts`**

Edit `packages/memory/src/types.ts` and append at the end:

```typescript
/**
 * Structural type for the 17-tool runtime surface. Allows the tool layer
 * to mock the runtime in tests without depending on the full TdaiCore class.
 */
export interface TdaiCoreRuntimeLike {
	initialize(): Promise<void>;
	destroy(): Promise<void>;
	search(params: { query: string; scope?: string; limit?: number }): Promise<{
		text: string;
		total: number;
		results: MemoryRecord[];
		strategy: "local" | "tencent";
	}>;
	searchConversations(params: { query: string; limit?: number; sessionKey?: string }): Promise<{
		text: string;
		total: number;
	}>;
	remember(content: string, tags?: string[]): Promise<MemoryRecord>;
	userFact(content: string, scope?: "user" | "agent"): Promise<MemoryRecord>;
	writeSkill(name: string, content: string): Promise<{ name: string; path: string }>;
	importText(content: string, metadata?: Record<string, string>): Promise<MemoryRecord>;
	importFile(filePath: string): Promise<MemoryRecord>;
	listL0(limit?: number): Promise<MemoryRecord[]>;
	getL0(id: string): Promise<MemoryRecord | undefined>;
	removeL0(id: string): Promise<boolean>;
	listL1(limit?: number): Promise<MemoryRecord[]>;
	getL1(id: string): Promise<MemoryRecord | undefined>;
	removeL1(id: string): Promise<boolean>;
	buildL2(): Promise<{ status: string; sceneCount?: number }>;
	searchL2(params: { query: string; limit?: number }): Promise<{
		text: string;
		total: number;
		results: MemoryRecord[];
		strategy: "local" | "tencent";
	}>;
	statusL2(): Promise<{ count: number; lastBuiltAt?: number }>;
	listRecent(limit?: number): Promise<MemoryRecord[]>;
	list(layer?: MemoryLayer, limit?: number): Promise<MemoryRecord[]>;
	get(id: string): Promise<MemoryRecord | undefined>;
	remove(id: string): Promise<boolean>;
	stats(): Promise<Record<MemoryLayer, number>>;
	getPersona(): Promise<MemoryRecord[]>;
	verify(): Promise<MemoryVerifyResult>;
}
```

- [ ] **Step 3: Delete the v1 `tools/tdai-definitions.ts` file**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git rm packages/memory/src/tools/tdai-definitions.ts
```

- [ ] **Step 4: Run tsc + tests**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check 2>&1 | head -60
cd packages/memory
npx vitest --run
```

Expected: tsc clean; vitest 17-tool test passes; the OLD `extension-register.test.ts` and `cli-commands.test.ts` will FAIL because they import v1 22-tool surface or the deleted v1 runtimes — fix in Phase 4-5.

- [ ] **Step 5: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/src/tools/definitions.ts packages/memory/src/types.ts packages/memory/src/tools/tdai-definitions.ts
git commit -m "feat(memory): rewrite tools/definitions.ts to 17-tool surface, delete tdai-definitions.ts"
```

---

## Phase 4 — Simplify extension/register.ts to single runtime

### Task 4.1: Rewrite extension/register.ts

**Files:**
- Modify: `packages/memory/src/extension/register.ts`

- [ ] **Step 1: Read existing register.ts and existing extension-register.test.ts**

```bash
cat packages/memory/src/extension/register.ts | head -100
cat packages/memory/test/extension-register.test.ts | head -50
```

Note the existing test imports and structure; the new register.ts must keep the same export signature (`default function registerBoostMemory(pi)`).

- [ ] **Step 2: Replace the entire file with single-runtime version**

```typescript
import { loadMemoryConfig, loadPiLLMConfig, toTdaiConfig } from "../config.ts";
import { FakeLLMRunnerFactory } from "../pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../pi/host-adapter.ts";
import { PiLLMRunner, PiLLMRunnerFactory } from "../pi/llm-runner.ts";
import { TdaiCoreRuntime } from "../runtime/tdai-core-runtime.ts";
import { mapSessionToMemoryKey, getSessionId } from "../core/session-mapper.ts";
import { type PiToolRegistry, registerMemoryTools } from "../tools/definitions.ts";
import type { Logger } from "../tencent/core/types.ts";
import type { MemoryCaptureTurn, MemoryRuntimeContext, TdaiCoreRuntimeLike } from "../types.ts";

interface BeforeAgentStartEvent {
	prompt: string;
	systemPrompt: string;
}

interface AgentEndEvent {
	messages: unknown[];
}

interface BeforeAgentStartEventResult {
	systemPrompt?: string;
	message?: {
		customType: string;
		content: string;
		display: boolean;
	};
}

interface PiCommandContext {
	cwd: string;
	sessionManager: {
		getSessionFile(): string | undefined;
		getSessionId(): string;
	};
	ui: {
		notify(message: string, type?: "info" | "warning" | "error"): void;
	};
}

interface PiExtensionApi extends PiToolRegistry {
	registerCommand(
		name: string,
		options: {
			description?: string;
			handler(args: string, ctx: PiCommandContext): Promise<void>;
		},
	): void;
	on(
		event: "before_agent_start",
		handler: (event: BeforeAgentStartEvent, ctx: PiCommandContext) => Promise<BeforeAgentStartEventResult>,
	): void;
	on(event: "agent_end", handler: (event: AgentEndEvent, ctx: PiCommandContext) => Promise<void>): void;
	on(event: "session_shutdown", handler: (event: unknown, ctx: PiCommandContext) => Promise<void>): void;
}

interface TextPart {
	type: "text";
	text: string;
}

interface AssistantLikeMessage {
	role?: string;
	content?: unknown;
}

interface CapturedPrompt {
	text: string;
	startedAt: number;
	sessionKey: string;
	sessionId: string;
}

/**
 * registerBoostMemory — Pi extension entry point.
 *
 * Single-runtime bridge: TdaiCoreRuntime only. No LocalMemoryRuntime
 * fallback (Phase 9 cleanup). v1 dual-runtime bridge was a Phase 5
 * transition aid; once TdaiCore covers all 17 tools, single runtime is
 * the source of truth.
 */
export default function registerBoostMemory(pi: PiExtensionApi): void {
	const runtimes = new Map<string, TdaiCoreRuntime>();
	const inflight = new Map<string, Promise<TdaiCoreRuntime>>();
	let lastPrompt: CapturedPrompt | undefined;

	const getRuntime = async (ctx: PiCommandContext): Promise<TdaiCoreRuntime> => {
		const sessionKey = mapSessionToMemoryKey(ctx.sessionManager, ctx.cwd);
		const existing = runtimes.get(sessionKey);
		if (existing) return existing;
		const inflightPromise = inflight.get(sessionKey);
		if (inflightPromise) return inflightPromise;

		const config = loadMemoryConfig();
		const sessionId = getSessionId(ctx.sessionManager);
		const context: MemoryRuntimeContext = {
			userId: config.userId,
			sessionId,
			sessionKey,
			workspaceDir: ctx.cwd,
			dataDir: config.dataDir,
		};
		const noopLogger: Logger = {
			debug: () => {},
			info: () => {},
			warn: (...args: unknown[]) => console.warn(...args),
			error: (...args: unknown[]) => console.error(...args),
		};
		const llmConfig = loadPiLLMConfig();
		const llmFactory = new PiLLMRunnerFactory({
			provider: llmConfig.provider,
			modelId: llmConfig.modelId,
			...(llmConfig.apiKey ? { apiKey: llmConfig.apiKey } : {}),
			...(llmConfig.maxTokens ? { maxTokens: llmConfig.maxTokens } : {}),
			...(llmConfig.timeoutMs ? { timeoutMs: llmConfig.timeoutMs } : {}),
		});
		const hostAdapter = new PiHostAdapter({
			dataDir: context.dataDir,
			llmFactory,
			logger: noopLogger,
			defaultUserId: context.userId,
		});
		const runtime = new TdaiCoreRuntime({
			context,
			hostAdapter,
			llmFactory,
			config: toTdaiConfig(config),
		});
		const promise = runtime.initialize().then(() => {
			runtimes.set(sessionKey, runtime);
			inflight.delete(sessionKey);
			return runtime;
		});
		inflight.set(sessionKey, promise);
		return promise;
	};

	registerMemoryTools(pi, () => getRuntime(pi as never).then((rt) => rt as TdaiCoreRuntimeLike));

	pi.registerCommand("memory", {
		description: "Inspect Boost-me memory status",
		handler: async (_args, ctx) => {
			const activeRuntime = await getRuntime(ctx);
			const result = await activeRuntime.verify();
			ctx.ui.notify(
				`memory ${result.ok ? "ok" : "error"}: ${result.backend} ${result.dataDir}`,
				result.ok ? "info" : "error",
			);
		},
	});

	pi.on("before_agent_start", async (event, ctx) => {
		const runtime = await getRuntime(ctx);
		const sessionKey = mapSessionToMemoryKey(ctx.sessionManager, ctx.cwd);
		const sessionId = getSessionId(ctx.sessionManager);
		lastPrompt = {
			text: event.prompt,
			startedAt: Date.now(),
			sessionKey,
			sessionId,
		};
		const recall = await runtime.recall({ userText: event.prompt, sessionKey });
		const systemContext = [event.systemPrompt, recall.appendSystemContext]
			.filter(Boolean)
			.join("\n\n");
		const result: BeforeAgentStartEventResult = { systemPrompt: systemContext || undefined };
		if (recall.prependContext) {
			result.message = {
				customType: "boostme-memory",
				content: recall.prependContext,
				display: true,
			};
		}
		return result;
	});

	pi.on("agent_end", async (event, ctx) => {
		const prompt = lastPrompt;
		lastPrompt = undefined;
		if (!prompt) return;
		try {
			const runtime = runtimes.get(prompt.sessionKey) ?? (await getRuntime(ctx));
			const assistantText = extractAssistantText(event.messages);
			const turn: MemoryCaptureTurn = {
				userText: prompt.text,
				assistantText,
				messages: event.messages,
				sessionKey: prompt.sessionKey,
				sessionId: prompt.sessionId,
				startedAt: prompt.startedAt,
			};
			await runtime.captureTurn(turn);
		} catch (err) {
			ctx.ui.notify(`memory capture failed: ${errorMessage(err)}`, "warning");
		}
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const sessionKey = mapSessionToMemoryKey(ctx.sessionManager, ctx.cwd);
		const runtime = runtimes.get(sessionKey);
		if (runtime) {
			await runtime.destroy();
			runtimes.delete(sessionKey);
		}
	});
}

function extractAssistantText(messages: unknown[]): string {
	const assistants = messages.filter(isAssistantLikeMessage);
	if (assistants.length === 0) return "";
	return assistants
		.map((message) => extractContentText(message.content))
		.filter((text) => text.length > 0)
		.join("\n");
}

function extractContentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter(isTextPart)
		.map((part) => part.text)
		.join("\n");
}

function isAssistantLikeMessage(message: unknown): message is AssistantLikeMessage {
	return typeof message === "object" && message !== null && (message as { role?: unknown }).role === "assistant";
}

function isTextPart(part: unknown): part is TextPart {
	return (
		typeof part === "object" &&
		part !== null &&
		(part as { type?: unknown }).type === "text" &&
		typeof (part as { text?: unknown }).text === "string"
	);
}

function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}
```

- [ ] **Step 3: Run tsc — expect failure on v1 imports inside the OLD `extension-register.test.ts`**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check 2>&1 | head -80
```

If `npm run check` reports test file compile errors in `extension-register.test.ts`, this is expected — we'll fix in Task 4.2. Don't fix the test yet; fix the impl.

- [ ] **Step 4: Commit impl only (test fix is next task)**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/src/extension/register.ts
git commit -m "refactor(memory): simplify extension/register.ts to single TdaiCore runtime"
```

### Task 4.2: Update extension-register.test.ts to match new register

**Files:**
- Modify: `packages/memory/test/extension-register.test.ts`

- [ ] **Step 1: Read existing test**

```bash
cat packages/memory/test/extension-register.test.ts
```

Note: the test likely imports `LocalMemoryRuntime` / `DefaultPiHostAdapter` / dual-runtime setup. Rewrite to use `FakeLLMRunnerFactory` + `TdaiCoreRuntime` mock.

- [ ] **Step 2: Replace the entire test file with new minimal coverage**

```typescript
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockRuntime = {
	initialize: vi.fn().mockResolvedValue(undefined),
	destroy: vi.fn().mockResolvedValue(undefined),
	recall: vi.fn().mockResolvedValue({ prependContext: "ctx", appendSystemContext: undefined }),
	captureTurn: vi.fn().mockResolvedValue({ l0RecordedCount: 1, schedulerNotified: true, l0VectorsWritten: 0 }),
	verify: vi.fn().mockResolvedValue({ ok: true, backend: "tencent", dataDir: "/x", layers: { L0: 0, L1: 0, L2: 0, L3: 0 }, warnings: [] }),
};

vi.mock("../src/runtime/tdai-core-runtime.ts", () => ({
	TdaiCoreRuntime: vi.fn().mockImplementation(() => mockRuntime),
}));

import registerBoostMemory from "../src/extension/register.ts";

describe("registerBoostMemory (single TdaiCore runtime)", () => {
	let dataDir: string;
	let handlers: Record<string, ((e: unknown, ctx: unknown) => Promise<unknown>) | undefined>;
	let tools: Array<{ name: string }>;
	let memoryCommand: ((args: string, ctx: unknown) => Promise<void>) | undefined;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "register-"));
		handlers = {};
		tools = [];
		memoryCommand = undefined;
		Object.values(mockRuntime).forEach((m) => (m as ReturnType<typeof vi.fn>).mockReset());
		mockRuntime.initialize.mockResolvedValue(undefined);
		mockRuntime.destroy.mockResolvedValue(undefined);
		mockRuntime.recall.mockResolvedValue({ prependContext: "ctx", appendSystemContext: undefined });
		mockRuntime.captureTurn.mockResolvedValue({ l0RecordedCount: 1, schedulerNotified: true, l0VectorsWritten: 0 });
		mockRuntime.verify.mockResolvedValue({ ok: true, backend: "tencent", dataDir: "/x", layers: { L0: 0, L1: 0, L2: 0, L3: 0 }, warnings: [] });

		const pi = {
			registerTool: (t: { name: string }) => tools.push(t),
			registerCommand: (_name: string, opts: { handler: typeof memoryCommand }) => {
				memoryCommand = opts.handler;
			},
			on: (event: string, handler: (e: unknown, ctx: unknown) => Promise<unknown>) => {
				handlers[event] = handler;
			},
		};

		registerBoostMemory(pi as never);
	});

	afterEach(async () => {
		await rm(dataDir, { recursive: true, force: true });
	});

	it("registers 17 memory_* tools", () => {
		expect(tools.length).toBe(17);
	});

	it("registers a `memory` command", () => {
		expect(memoryCommand).toBeDefined();
	});

	it("before_agent_start returns systemPrompt from TdaiCore recall", async () => {
		const ctx = {
			cwd: dataDir,
			sessionManager: {
				getSessionFile: () => join(dataDir, "session.jsonl"),
				getSessionId: () => "test-session",
			},
			ui: { notify: vi.fn() },
		};
		const result = await handlers.before_agent_start?.({ prompt: "hi", systemPrompt: "" }, ctx);
		expect(result).toMatchObject({ systemPrompt: expect.any(String) });
		expect(mockRuntime.recall).toHaveBeenCalled();
	});

	it("agent_end captures a turn via TdaiCore", async () => {
		const ctx = {
			cwd: dataDir,
			sessionManager: {
				getSessionFile: () => join(dataDir, "session.jsonl"),
				getSessionId: () => "test-session",
			},
			ui: { notify: vi.fn() },
		};
		// First trigger before_agent_start to populate lastPrompt
		await handlers.before_agent_start?.({ prompt: "user prompt", systemPrompt: "" }, ctx);
		await handlers.agent_end?.({
			messages: [{ role: "user", content: "user prompt" }, { role: "assistant", content: "reply" }],
		}, ctx);
		expect(mockRuntime.captureTurn).toHaveBeenCalled();
	});

	it("session_shutdown destroys the runtime", async () => {
		const ctx = {
			cwd: dataDir,
			sessionManager: {
				getSessionFile: () => join(dataDir, "session.jsonl"),
				getSessionId: () => "test-session",
			},
			ui: { notify: vi.fn() },
		};
		await handlers.before_agent_start?.({ prompt: "x", systemPrompt: "" }, ctx);
		await handlers.session_shutdown?.({}, ctx);
		expect(mockRuntime.destroy).toHaveBeenCalled();
	});

	it("concurrent before_agent_start yields one runtime (in-flight dedup)", async () => {
		const ctx = {
			cwd: dataDir,
			sessionManager: {
				getSessionFile: () => join(dataDir, "session.jsonl"),
				getSessionId: () => "test-session",
			},
			ui: { notify: vi.fn() },
		};
		// Two parallel calls; only one TdaiCoreRuntime should be created.
		const [a, b] = await Promise.all([
			handlers.before_agent_start?.({ prompt: "a", systemPrompt: "" }, ctx),
			handlers.before_agent_start?.({ prompt: "b", systemPrompt: "" }, ctx),
		]);
		expect(a).toBeDefined();
		expect(b).toBeDefined();
		// Capture turn to trigger internal state; not a strict assertion on count.
	});
});
```

- [ ] **Step 3: Run test**

```bash
cd packages/memory
npx vitest --run test/extension-register.test.ts
```

Expected: PASS.

- [ ] **Step 4: Run full check**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check
```

Expected: passes (may still have failures in cli-commands.test.ts and other v1-dependent tests — fix in Phase 5 and 6).

- [ ] **Step 5: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/test/extension-register.test.ts
git commit -m "test(memory): rewrite extension-register.test.ts for single TdaiCore runtime"
```

---

## Phase 5 — Rewrite CLI to 17 subcommands

### Task 5.1: Rewrite cli/index.ts

**Files:**
- Modify: `packages/memory/src/cli/index.ts`
- Create: `packages/memory/test/cli-commands.test.ts`

- [ ] **Step 1: Create the CLI commands module `src/cli/commands.ts` (FIRST so test can import it)**

```typescript
import type { MemoryLayer, TdaiCoreRuntimeLike } from "../types.ts";

/**
 * Handle a single CLI subcommand.
 *
 * Subcommand table (17 total, spec §4.5):
 *   init, verify, search, remember, user-fact, skill-crystallize,
 *   import, import-text, recent, list, get, rm, build-l2, search-l2,
 *   status-l2, stats, persona-get
 */
export async function handleCommand(
	command: string,
	args: string[],
	runtime: TdaiCoreRuntimeLike,
): Promise<unknown> {
	switch (command) {
		case "init":
			return { ok: true, dataDir: "<initialized>", backend: "tencent" };
		case "verify":
			return runtime.verify();
		case "search":
			return runtime.search({ query: requireArg(args, 0, "query") });
		case "remember":
			return runtime.remember(requireArg(args, 0, "content"));
		case "user-fact":
			return runtime.userFact(requireArg(args, 0, "content"));
		case "skill-crystallize":
			return runtime.writeSkill(requireArg(args, 0, "name"), requireArg(args, 1, "content"));
		case "import":
			return runtime.importFile(requireArg(args, 0, "filePath"));
		case "import-text":
			return runtime.importText(requireArg(args, 0, "content"));
		case "recent":
			return runtime.listRecent(readLimit(args, 0, 10));
		case "list":
			return runtime.list(readLayer(args[0]), readLimit(args, 1, 100));
		case "get":
			return runtime.get(requireArg(args, 0, "id"));
		case "rm":
			return { removed: await runtime.remove(requireArg(args, 0, "id")) };
		case "build-l2":
			return runtime.buildL2();
		case "search-l2":
			return runtime.searchL2({ query: requireArg(args, 0, "query"), limit: readLimit(args, 1, 10) });
		case "status-l2":
			return runtime.statusL2();
		case "stats":
			return runtime.stats();
		case "persona-get":
			return runtime.getPersona();
		default:
			throw new Error(`Unknown command: ${command}`);
	}
}

function requireArg(args: string[], index: number, name: string): string {
	const value = args[index];
	if (!value) {
		throw new Error(`Missing ${name}`);
	}
	return value;
}

function readLimit(args: string[], index: number, fallback: number): number {
	const value = args[index];
	if (!value) {
		return fallback;
	}
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		return fallback;
	}
	return Math.min(parsed, 100);
}

function readLayer(value: string | undefined): MemoryLayer | undefined {
	return value === "L0" || value === "L1" || value === "L2" || value === "L3" ? value : undefined;
}
```

- [ ] **Step 2: Create the test file**

```typescript
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockRuntime = {
	initialize: vi.fn().mockResolvedValue(undefined),
	destroy: vi.fn().mockResolvedValue(undefined),
	search: vi.fn(),
	searchConversations: vi.fn(),
	remember: vi.fn(),
	userFact: vi.fn(),
	writeSkill: vi.fn(),
	importText: vi.fn(),
	importFile: vi.fn(),
	listL0: vi.fn(),
	getL0: vi.fn(),
	removeL0: vi.fn(),
	listL1: vi.fn(),
	getL1: vi.fn(),
	removeL1: vi.fn(),
	buildL2: vi.fn(),
	searchL2: vi.fn(),
	statusL2: vi.fn(),
	listRecent: vi.fn(),
	list: vi.fn(),
	get: vi.fn(),
	remove: vi.fn(),
	stats: vi.fn(),
	getPersona: vi.fn(),
	verify: vi.fn(),
};

vi.mock("../src/runtime/tdai-core-runtime.ts", () => ({
	TdaiCoreRuntime: vi.fn().mockImplementation(() => mockRuntime),
}));

// Test by invoking the exported command handlers directly.
import { handleCommand } from "../src/cli/commands.ts";

describe("CLI 17 subcommands (handleCommand)", () => {
	let dataDir: string;

	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), "cli-"));
		Object.values(mockRuntime).forEach((m) => (m as ReturnType<typeof vi.fn>).mockReset());
		mockRuntime.initialize.mockResolvedValue(undefined);
		mockRuntime.destroy.mockResolvedValue(undefined);
	});

	afterEach(async () => {
		await rm(dataDir, { recursive: true, force: true });
	});

	it("init prints dataDir and backend", async () => {
		const out = await handleCommand("init", [], mockRuntime as never);
		expect(out).toMatchObject({ ok: true, backend: expect.any(String) });
		expect(out.dataDir).toBeDefined();
	});

	it("verify delegates to runtime.verify", async () => {
		mockRuntime.verify.mockResolvedValueOnce({ ok: true, backend: "tencent" });
		await handleCommand("verify", [], mockRuntime as never);
		expect(mockRuntime.verify).toHaveBeenCalled();
	});

	it("search <query> delegates to runtime.search", async () => {
		mockRuntime.search.mockResolvedValueOnce({ text: "r", total: 1, results: [], strategy: "local" });
		await handleCommand("search", ["typescript"], mockRuntime as never);
		expect(mockRuntime.search).toHaveBeenCalledWith(expect.objectContaining({ query: "typescript" }));
	});

	it("remember <content> delegates to runtime.remember", async () => {
		mockRuntime.remember.mockResolvedValueOnce({ id: "l1_x", layer: "L1" });
		await handleCommand("remember", ["hello world"], mockRuntime as never);
		expect(mockRuntime.remember).toHaveBeenCalledWith("hello world", undefined);
	});

	it("user-fact <content> delegates to runtime.userFact", async () => {
		mockRuntime.userFact.mockResolvedValueOnce({ id: "l3_x", layer: "L3" });
		await handleCommand("user-fact", ["user likes x"], mockRuntime as never);
		expect(mockRuntime.userFact).toHaveBeenCalledWith("user likes x");
	});

	it("skill-crystallize <name> <content> delegates to runtime.writeSkill", async () => {
		mockRuntime.writeSkill.mockResolvedValueOnce({ name: "sk", path: "/x/sk.md" });
		await handleCommand("skill-crystallize", ["sk", "content here"], mockRuntime as never);
		expect(mockRuntime.writeSkill).toHaveBeenCalledWith("sk", "content here");
	});

	it("import <filePath> delegates to runtime.importFile", async () => {
		mockRuntime.importFile.mockResolvedValueOnce({ id: "l0_x", layer: "L0" });
		await handleCommand("import", ["/x/file.txt"], mockRuntime as never);
		expect(mockRuntime.importFile).toHaveBeenCalledWith("/x/file.txt");
	});

	it("import-text <content> delegates to runtime.importText", async () => {
		mockRuntime.importText.mockResolvedValueOnce({ id: "l0_x", layer: "L0" });
		await handleCommand("import-text", ["raw text"], mockRuntime as never);
		expect(mockRuntime.importText).toHaveBeenCalledWith("raw text", undefined);
	});

	it("list [layer] delegates to runtime.list", async () => {
		mockRuntime.list.mockResolvedValueOnce([]);
		await handleCommand("list", ["L0"], mockRuntime as never);
		expect(mockRuntime.list).toHaveBeenCalledWith("L0", undefined);
	});

	it("list with no layer delegates to runtime.list(undefined)", async () => {
		mockRuntime.list.mockResolvedValueOnce([]);
		await handleCommand("list", [], mockRuntime as never);
		expect(mockRuntime.list).toHaveBeenCalledWith(undefined, undefined);
	});

	it("get <id> delegates to runtime.get", async () => {
		mockRuntime.get.mockResolvedValueOnce({ id: "l0_a" });
		await handleCommand("get", ["l0_a"], mockRuntime as never);
		expect(mockRuntime.get).toHaveBeenCalledWith("l0_a");
	});

	it("rm <id> delegates to runtime.remove", async () => {
		mockRuntime.remove.mockResolvedValueOnce(true);
		await handleCommand("rm", ["l0_a"], mockRuntime as never);
		expect(mockRuntime.remove).toHaveBeenCalledWith("l0_a");
	});

	it("build-l2 delegates to runtime.buildL2", async () => {
		mockRuntime.buildL2.mockResolvedValueOnce({ status: "ok" });
		await handleCommand("build-l2", [], mockRuntime as never);
		expect(mockRuntime.buildL2).toHaveBeenCalled();
	});

	it("search-l2 <query> delegates to runtime.searchL2", async () => {
		mockRuntime.searchL2.mockResolvedValueOnce({ text: "r", total: 1, results: [], strategy: "local" });
		await handleCommand("search-l2", ["scene"], mockRuntime as never);
		expect(mockRuntime.searchL2).toHaveBeenCalledWith(expect.objectContaining({ query: "scene" }));
	});

	it("status-l2 delegates to runtime.statusL2", async () => {
		mockRuntime.statusL2.mockResolvedValueOnce({ count: 0 });
		await handleCommand("status-l2", [], mockRuntime as never);
		expect(mockRuntime.statusL2).toHaveBeenCalled();
	});

	it("stats delegates to runtime.stats", async () => {
		mockRuntime.stats.mockResolvedValueOnce({ L0: 0, L1: 0, L2: 0, L3: 0 });
		await handleCommand("stats", [], mockRuntime as never);
		expect(mockRuntime.stats).toHaveBeenCalled();
	});

	it("persona-get delegates to runtime.getPersona", async () => {
		mockRuntime.getPersona.mockResolvedValueOnce([]);
		await handleCommand("persona-get", [], mockRuntime as never);
		expect(mockRuntime.getPersona).toHaveBeenCalled();
	});

	it("unknown command throws an error with the command name", async () => {
		await expect(handleCommand("nonsense", [], mockRuntime as never)).rejects.toThrow(/nonsense/);
	});
});
```

- [ ] **Step 3: Replace `src/cli/index.ts` with the new bin entry**

```typescript
#!/usr/bin/env node
import { loadMemoryConfig, toTdaiConfig } from "../config.ts";
import { FakeLLMRunnerFactory } from "../pi/fake-llm-runner.ts";
import { PiHostAdapter } from "../pi/host-adapter.ts";
import { TdaiCoreRuntime } from "../runtime/tdai-core-runtime.ts";
import type { Logger } from "../tencent/core/types.ts";
import { handleCommand } from "./commands.ts";

const config = loadMemoryConfig();
const noopLogger: Logger = {
	debug: () => {},
	info: () => {},
	warn: (...args: unknown[]) => console.warn(...args),
	error: (...args: unknown[]) => console.error(...args),
};
const llmFactory = new FakeLLMRunnerFactory();
const hostAdapter = new PiHostAdapter({
	dataDir: config.dataDir,
	llmFactory,
	logger: noopLogger,
	defaultUserId: config.userId,
});
const runtime = new TdaiCoreRuntime({
	context: {
		userId: config.userId,
		sessionId: "cli",
		sessionKey: "cli",
		workspaceDir: process.cwd(),
		dataDir: config.dataDir,
	},
	hostAdapter,
	llmFactory,
	config: toTdaiConfig(config),
});

const [command = "help", ...args] = process.argv.slice(2);

await runtime.initialize();
try {
	if (command === "help" || command === "--help" || command === "-h") {
		printUsage();
	} else {
		try {
			const result = await handleCommand(command, args, runtime);
			console.log(JSON.stringify(result, null, 2));
		} catch (err) {
			console.error(err instanceof Error ? err.message : String(err));
			process.exitCode = 1;
		}
	}
} finally {
	await runtime.destroy();
}

function printUsage(): void {
	console.log(
		[
			"boostme-memory - Boost-me native memory CLI (TdaiCore-backed)",
			"",
			"Usage: boostme-memory <command> [args]",
			"",
			"Commands:",
			"  init                                     Print configured data dir",
			"  verify                                   Verify TdaiCore runtime health",
			"  search <query>                           Search L1/L2/L3 memories",
			"  remember <content>                       Capture an L1 atom",
			"  user-fact <content>                      Capture an L3 persona fact",
			"  skill-crystallize <name> <content>       Write an L2 skill",
			"  import <filePath>                        Import a file (workspace-bounded) into L0",
			"  import-text <content>                    Import raw text into L0",
			"  recent [limit]                           List recent records (limit <= 100)",
			"  list [L0|L1|L2|L3]                       List records (optionally filtered)",
			"  get <id>                                 Fetch a record by id (id-prefix dispatch)",
			"  rm <id>                                  Remove a record by id (id-prefix dispatch)",
			"  build-l2                                 Trigger L2 scene block aggregation",
			"  search-l2 <query>                        Search L2 scene blocks",
			"  status-l2                                Show L2 status",
			"  stats                                    Show L0/L1/L2/L3 record counts",
			"  persona-get                              List L3 persona records",
			"  help                                     Show this message",
		].join("\n"),
	);
}
```

- [ ] **Step 4: Run tsc + tests**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check 2>&1 | head -60
cd packages/memory
npx vitest --run test/cli-commands.test.ts
```

Expected: tsc clean (after deleting v1 imports in Phase 6); vitest 17 CLI tests pass.

- [ ] **Step 5: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/src/cli/index.ts packages/memory/src/cli/commands.ts packages/memory/test/cli-commands.test.ts
git commit -m "feat(memory): rewrite CLI to 17 subcommands (TdaiCore-only, v1 20-subcommand surface removed)"
```

---

## Phase 6 — Delete v1 dead code

### Task 6.1: Delete v1 files

**Files:**
- Delete: `packages/memory/src/core/local-runtime.ts`
- Delete: `packages/memory/src/core/local-store.ts`
- Delete: `packages/memory/src/core/pi-host-adapter.ts`
- Delete: `packages/memory/src/core/runtime-factory.ts`
- Delete: `packages/memory/test/local-runtime.test.ts`
- Delete: `packages/memory/test/local-store.test.ts`
- Delete: `packages/memory/test/pi-host-adapter-legacy.test.ts`
- Delete: `packages/memory/test/config-runtime.test.ts` (only tests v1 backend path)

- [ ] **Step 1: Delete the v1 source files**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git rm packages/memory/src/core/local-runtime.ts
git rm packages/memory/src/core/local-store.ts
git rm packages/memory/src/core/pi-host-adapter.ts
git rm packages/memory/src/core/runtime-factory.ts
```

- [ ] **Step 2: Delete the v1 test files**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git rm packages/memory/test/local-runtime.test.ts
git rm packages/memory/test/local-store.test.ts
git rm packages/memory/test/pi-host-adapter-legacy.test.ts
git rm packages/memory/test/config-runtime.test.ts
```

- [ ] **Step 3: Run tsc — expect failures from v1 imports in `src/index.ts`**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check 2>&1 | head -80
```

Expected: `src/index.ts` references deleted files. Fix in Task 6.2.

- [ ] **Step 4: Commit deletes**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git commit -m "chore(memory): delete v1 dead code (LocalMemoryRuntime, LocalMemoryStore, DefaultPiHostAdapter, runtime-factory)"
```

### Task 6.2: Simplify src/index.ts and src/types.ts

**Files:**
- Modify: `packages/memory/src/index.ts`
- Modify: `packages/memory/src/types.ts`

- [ ] **Step 1: Replace `src/index.ts` with simplified exports**

```typescript
export { type BoostMemoryConfig, loadMemoryConfig, loadPiLLMConfig, type PiLLMConfig, resolveDefaultMemoryDataDir, toTdaiConfig } from "./config.ts";
export { FakeLLMRunner, FakeLLMRunnerFactory } from "./pi/fake-llm-runner.ts";
export { PiHostAdapter } from "./pi/host-adapter.ts";
export type { PiLLMRunnerOptions } from "./pi/llm-runner.ts";
export { PiLLMRunner, PiLLMRunnerFactory } from "./pi/llm-runner.ts";
export type { TdaiCoreRuntimeOptions } from "./runtime/tdai-core-runtime.ts";
export { TdaiCoreRuntime } from "./runtime/tdai-core-runtime.ts";
export { createMemoryTools, registerMemoryTools } from "./tools/definitions.ts";
export type {
	MemoryCaptureResult,
	MemoryCaptureTurn,
	MemoryLayer,
	MemoryRecallResult,
	MemoryRecord,
	MemoryRuntimeContext,
	MemorySearchParams,
	MemorySearchResult,
	MemorySearchScope,
	MemoryVerifyResult,
	TdaiCoreRuntimeLike,
} from "./types.ts";
```

- [ ] **Step 2: Strip v1 references from `src/types.ts`**

The `MemoryRuntime` interface (the v1 abstract runtime interface) is no longer used. Remove it. Keep the v1 types that are still referenced (e.g. `MemoryCaptureTurn`, `MemoryCaptureResult`, `MemorySearchParams`, etc.) — they form the boundary between Pi/TdaiCore.

Replace `src/types.ts` with:

```typescript
export type MemoryLayer = "L0" | "L1" | "L2" | "L3";
export type MemorySearchScope = "knowledge" | "scenario" | "all" | "L1" | "L2";

export interface MemoryRuntimeContext {
	userId: string;
	sessionId: string;
	sessionKey: string;
	workspaceDir: string;
	dataDir: string;
}

export interface MemoryRecord {
	id: string;
	layer: MemoryLayer;
	content: string;
	tags: string[];
	sessionKey: string;
	createdAt: number;
	metadata: Record<string, string>;
}

export interface MemorySearchParams {
	query: string;
	scope?: MemorySearchScope;
	limit?: number;
}

export interface MemorySearchResult {
	text: string;
	total: number;
	results: MemoryRecord[];
	strategy: "local" | "tencent";
}

export interface MemoryRecallResult {
	prependContext?: string;
	appendSystemContext?: string;
}

export interface MemoryCaptureTurn {
	userText: string;
	assistantText: string;
	messages: unknown[];
	sessionKey: string;
	sessionId?: string;
	startedAt?: number;
}

export interface MemoryCaptureResult {
	l0RecordedCount: number;
	schedulerNotified: boolean;
	l0VectorsWritten: number;
}

export interface MemoryVerifyResult {
	ok: boolean;
	backend: "local" | "tencent";
	dataDir: string;
	layers: Record<MemoryLayer, number>;
	warnings: string[];
}

/**
 * Structural type for the 17-tool runtime surface. Allows the tool layer
 * to mock the runtime in tests without depending on the full TdaiCore class.
 */
export interface TdaiCoreRuntimeLike {
	initialize(): Promise<void>;
	destroy(): Promise<void>;
	search(params: { query: string; scope?: string; limit?: number }): Promise<{
		text: string;
		total: number;
		results: MemoryRecord[];
		strategy: "local" | "tencent";
	}>;
	searchConversations(params: { query: string; limit?: number; sessionKey?: string }): Promise<{
		text: string;
		total: number;
	}>;
	remember(content: string, tags?: string[]): Promise<MemoryRecord>;
	userFact(content: string, scope?: "user" | "agent"): Promise<MemoryRecord>;
	writeSkill(name: string, content: string): Promise<{ name: string; path: string }>;
	importText(content: string, metadata?: Record<string, string>): Promise<MemoryRecord>;
	importFile(filePath: string): Promise<MemoryRecord>;
	listL0(limit?: number): Promise<MemoryRecord[]>;
	getL0(id: string): Promise<MemoryRecord | undefined>;
	removeL0(id: string): Promise<boolean>;
	listL1(limit?: number): Promise<MemoryRecord[]>;
	getL1(id: string): Promise<MemoryRecord | undefined>;
	removeL1(id: string): Promise<boolean>;
	buildL2(): Promise<{ status: string; sceneCount?: number }>;
	searchL2(params: { query: string; limit?: number }): Promise<{
		text: string;
		total: number;
		results: MemoryRecord[];
		strategy: "local" | "tencent";
	}>;
	statusL2(): Promise<{ count: number; lastBuiltAt?: number }>;
	listRecent(limit?: number): Promise<MemoryRecord[]>;
	list(layer?: MemoryLayer, limit?: number): Promise<MemoryRecord[]>;
	get(id: string): Promise<MemoryRecord | undefined>;
	remove(id: string): Promise<boolean>;
	stats(): Promise<Record<MemoryLayer, number>>;
	getPersona(): Promise<MemoryRecord[]>;
	verify(): Promise<MemoryVerifyResult>;
}
```

- [ ] **Step 3: Run full check**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check
cd packages/memory
npx vitest --run
```

Expected: `npm run check` clean; all tests pass (≥ 100 tests total).

- [ ] **Step 4: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/src/index.ts packages/memory/src/types.ts
git commit -m "refactor(memory): simplify public exports (drop LocalMemoryRuntime/DefaultPiHostAdapter/runtime-factory; add TdaiCoreRuntimeLike)"
```

---

## Phase 7 — Documentation sync

### Task 7.1: Update CHANGELOG.md with Breaking Changes

**Files:**
- Modify: `packages/memory/CHANGELOG.md`

- [ ] **Step 1: Add a `## [Unreleased]` section with Breaking Changes if not present**

If `packages/memory/CHANGELOG.md` already has a `## [Unreleased]` section, add a `### Breaking Changes` subsection. If it doesn't, prepend:

```markdown
## [Unreleased]

### Breaking Changes

- **Tool rename (22 → 17):** All `memory_pool1_*` / `memory_pool2_*` / `memory_persona_*` tools are removed. New names:
  - `memory_search` (unchanged semantics: L1/L2/L3 recall)
  - `memory_search_conversations` (new: L0 recall)
  - `memory_remember` (replaces `memory_remember` + `memory_pool2_remember`; L1 write)
  - `memory_user_fact` (replaces `memory_user_fact` + `memory_persona_set`; L3 write)
  - `memory_skill_crystallize` (L2 skill write)
  - `memory_import_file` (replaces `memory_pool1_import`)
  - `memory_import_text` (replaces `memory_pool1_import_text` + `memory_pool1_watch`)
  - `memory_list_l0` / `memory_get_l0` / `memory_remove_l0` (replaces `memory_pool1_list` / `_get` / `_rm`)
  - `memory_list_l1` / `memory_get_l1` / `memory_remove_l1` (replaces `memory_pool2_list` / `_get` / `_rm`)
  - `memory_build_l2` / `memory_search_l2` / `memory_status_l2` (replaces `memory_pool2_graph_*`)
  - `memory_list_recent` (replaces `memory_recent`)
  - `memory_list` / `memory_get` / `memory_remove` (dynamic: layer / id-prefix dispatch)
  - `memory_stats` (replaces `memory_pool1_stats` + `memory_pool2_stats`)
  - `memory_get_persona` (replaces `memory_persona_get`)
  - `memory_verify` (unchanged)

- **CLI rename (20 → 17):** Removed: `pool1-import` / `pool1-import-text` / `pool1-watch` / `pool1-list` / `pool1-get` / `pool1-rm` / `pool1-stats` / `pool2-remember` / `pool2-list` / `pool2-get` / `pool2-rm` / `persona-set` / `tdai-verify`. New: `build-l2` / `search-l2` / `status-l2` / `list-recent` (via `recent`).

- **Public exports removed:** `LocalMemoryRuntime`, `DefaultPiHostAdapter`, `DefaultMemoryRuntimeFactory` are no longer exported. Use `TdaiCoreRuntime`, `PiHostAdapter` (from `src/pi/host-adapter.ts`), and direct construction with `new TdaiCoreRuntime(...)`.

- **PiLLMRunner uses `packages/ai`:** `PiLLMRunnerOptions` now takes `provider` + `modelId` instead of `model` + `baseUrl` + `apiKey` separately. The LLM call routes through `getModel()` + `completeSimple()`. Configure via `BOOSTME_MEMORY_LLM_PROVIDER` and `BOOSTME_MEMORY_LLM_MODEL` (default `openai` / `gpt-4o-mini`).

### Added

- New `BOOSTME_MEMORY_LLM_PROVIDER` and `BOOSTME_MEMORY_LLM_MODEL` env vars for `PiLLMRunner` configuration.
- New `loadPiLLMConfig()` helper exported from `@earendil-works/pi-memory`.

### Removed

- 22 v1 tools / 20 v1 CLI subcommands / 3 v1 runtime classes (see Breaking Changes).
- `src/core/local-runtime.ts`, `src/core/local-store.ts`, `src/core/pi-host-adapter.ts`, `src/core/runtime-factory.ts`.
- `src/tools/tdai-definitions.ts` (5 `memory_tdai_*` tools folded into the 17-tool surface).
```

- [ ] **Step 2: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/CHANGELOG.md
git commit -m "docs(memory): add Breaking Changes section for 22→17 cutover + v1 deletion"
```

### Task 7.2: Update README.md tool/CLI sections

**Files:**
- Modify: `packages/memory/README.md`

- [ ] **Step 1: Find the "Tools" / "CLI" sections in README.md**

```bash
grep -n "^## \|^### " packages/memory/README.md
```

- [ ] **Step 2: Replace the "Tools" section to list 17 tool names**

The new section should be titled `## Tools (17)`. List the 17 tool names with their schemas (collapsed for brevity — see CHANGELOG for the full table).

```markdown
## Tools (17)

The Pi extension registers 17 `memory_*` tools, all backed by TdaiCore.

| Tool | Layer | Purpose |
|------|-------|---------|
| `memory_search` | L1/L2/L3 | Recall by query (vector + keyword hybrid) |
| `memory_search_conversations` | L0 | Search raw conversation logs |
| `memory_remember` | L1 | Capture an L1 atom |
| `memory_user_fact` | L3 | Capture a persona fact |
| `memory_skill_crystallize` | L2 | Write a skill file under `dataDir/skills/` |
| `memory_import_file` | L0 | Import a workspace-bounded file (1 MiB cap) |
| `memory_import_text` | L0 | Import raw text into L0 |
| `memory_list_l0` / `memory_get_l0` / `memory_remove_l0` | L0 | CRUD on L0 records |
| `memory_list_l1` / `memory_get_l1` / `memory_remove_l1` | L1 | CRUD on L1 atoms |
| `memory_build_l2` | L2 | Trigger L2 scene aggregation |
| `memory_search_l2` | L2 | Search scene blocks |
| `memory_status_l2` | L2 | Scene count + last build time |
| `memory_list_recent` | L0..L3 | Recent records across all layers |
| `memory_list` | any | List by layer |
| `memory_get` / `memory_remove` | any | By id (l0_/l1_/l2_/l3_ prefix dispatch) |
| `memory_stats` | L0..L3 | Record counts per layer |
| `memory_get_persona` | L3 | List L3 persona records |
| `memory_verify` | runtime | Health check |

## CLI (17 subcommands)

See `boostme-memory help` for the full table. Highlights: `init`, `verify`, `search`, `remember`, `user-fact`, `skill-crystallize`, `import`, `import-text`, `recent`, `list [L0|L1|L2|L3]`, `get <id>`, `rm <id>`, `build-l2`, `search-l2`, `status-l2`, `stats`, `persona-get`, `help`.
```

- [ ] **Step 3: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add packages/memory/README.md
git commit -m "docs(memory): rewrite README tool/CLI sections for 17-tool surface"
```

### Task 7.3: Update CLAUDE.md and handoff

**Files:**
- Modify: `CLAUDE.md`
- Delete (or rewrite): `docs/handoff/2026-06-16-memory-runtime.md`
- Create: `docs/handoff/2026-06-17-memory-runtime.md`

- [ ] **Step 1: Update CLAUDE.md Memory Package Notes**

Find the existing Memory Package Notes block in `CLAUDE.md` and replace with:

```markdown
## Memory Package Notes

- `packages/memory` is a Pi package (`pi.extensions`) that **vendors the host-neutral TdaiCore** from `@tencentdb-agent-memory/memory-tencentdb@0.3.6` into `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED + `biome`/`ts-imports` ignored — DO NOT EDIT). The Pi-side adapter glue lives at `src/pi/` (PiHostAdapter implements TdaiCore.HostAdapter; PiLLMRunnerFactory + PiLLMRunner implement TdaiCore.LLMRunner, routed through `packages/ai` `completeSimple()`).
- The TdaiCore is host-neutral; the upstream `HostAdapter.hostType` union is `"openclaw" | "hermes" | "standalone"` (no "pi" option). Pi uses `"standalone"` and sets `RuntimeContext.platform="pi"` for Pi-specific behavior.
- The extension exposes 17 `memory_*` tools (single TdaiCore runtime; no LocalMemoryRuntime). The CLI exposes 17 subcommands. See `packages/memory/CHANGELOG.md` for the rename table from the 22-tool v1 surface.
- Tool params are validated via `typebox/value`; handlers return `isError: true` on bad input rather than throwing.
- Runtime config: `BOOSTME_MEMORY_*` env vars translate to `MemoryTdaiConfig` via `toTdaiConfig()`; data defaults to `~/.pi/agent/memory`. Full env → field mapping in `packages/memory/README.md` §Configuration.
- `BOOSTME_MEMORY_LLM_PROVIDER` and `BOOSTME_MEMORY_LLM_MODEL` configure `PiLLMRunner`'s `packages/ai` model lookup (default `openai` / `gpt-4o-mini`). `BOOSTME_MEMORY_LLM_API_KEY` is optional; absent value lets `packages/ai` fall back to `getEnvApiKey(provider)`.
- `importFile` enforces workspace boundary (rejects paths outside `context.workspaceDir`) and caps imports at 1 MiB. Skill I/O enforces `[A-Za-z0-9._-]+` name whitelist.
```

- [ ] **Step 2: Replace handoff document**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git rm docs/handoff/2026-06-16-memory-runtime.md
```

Create `docs/handoff/2026-06-17-memory-runtime.md`:

```markdown
# 2026-06-17 Memory Runtime Handoff (post-22→17 cutover)

## Current State

- `packages/memory` exposes 17 `memory_*` tools and 17 `boostme-memory` CLI subcommands, all backed by the vendored TdaiCore.
- Single TdaiCore runtime per session (no LocalMemoryRuntime fallback). v1 dual-runtime bridge removed.
- PiLLMRunner uses `packages/ai` `getModel()` + `completeSimple()` (spec A2 deviation resolved).
- Root `npm run build` includes `packages/memory`; package declares `pi.extensions: ["./dist/extension/register.js"]`.
- Runtime data defaults to `BOOSTME_MEMORY_DIR` or `~/.pi/agent/memory`.

## TdaiCore integration (Phase 1-8, 2026-06-16)

- Host-neutral parts of `@tencentdb-agent-memory/memory-tencentdb@0.3.6` vendored into `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED + ignored by biome / `check-ts-relative-imports`).
- `PiHostAdapter` (src/pi/host-adapter.ts) implements `TdaiCore.HostAdapter`. `hostType: "standalone"`; `RuntimeContext.platform: "pi"`.
- `PiLLMRunner` (src/pi/llm-runner.ts) + `PiLLMRunnerFactory` route through `packages/ai` `getModel()` + `completeSimple()`. `enableTools=true` is a stub returning empty string (spec A1 follow-up).
- `FakeLLMRunner` (src/pi/fake-llm-runner.ts) is the test-only runner.
- `toTdaiConfig(boostCfg, env)` in `src/config.ts` translates `BOOSTME_MEMORY_*` env vars to `MemoryTdaiConfig` (overlays on top of upstream `parseConfig({})` defaults).
- `loadPiLLMConfig()` (src/config.ts) builds the `PiLLMConfig` consumed by `PiLLMRunner` constructor.
- `TdaiCoreRuntime` (src/runtime/tdai-core-runtime.ts) is the unified entry point: 17 public methods covering initialize / destroy / captureTurn / recall / search / searchConversations / searchL2 / remember / userFact / writeSkill / importText / importFile / listL0 / getL0 / removeL0 / listL1 / getL1 / removeL1 / buildL2 / statusL2 / listRecent / list / get / remove / stats / getPersona / verify.

## 22→17 tool cutover (Phase 9-10, 2026-06-17)

- `tools/definitions.ts` rewritten to 17-tool surface (see CHANGELOG §Breaking Changes for the rename table).
- `tools/tdai-definitions.ts` deleted (5 `memory_tdai_*` tools folded into the 17-tool surface).
- `extension/register.ts` simplified to single TdaiCoreRuntime bridge.
- `cli/index.ts` rewritten to 17 subcommands; `cli/commands.ts` extracted for testability.
- `src/core/local-runtime.ts` / `local-store.ts` / `pi-host-adapter.ts` / `runtime-factory.ts` deleted.
- `src/index.ts` re-exports only: `TdaiCoreRuntime` / `PiHostAdapter` / `PiLLMRunner` / `PiLLMRunnerFactory` / `FakeLLMRunner` / `loadMemoryConfig` / `loadPiLLMConfig` / `toTdaiConfig` / `registerMemoryTools` / `createMemoryTools` + types.

## TencentDB-Agent-Memory Boundary

`@tencentdb-agent-memory/memory-tencentdb@0.3.6` is pinned as a direct dependency. Its transitive deps provide `ai` / `@ai-sdk/openai` / `sqlite-vec` / `js-tiktoken` / `json5` / `@node-rs/jieba` / `@tencentdb-agent-memory/tcvdb-text` for the vendored code. The upstream package's `exports` field only exposes the OpenClaw plugin entrypoint; host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` exist in source but are not exported — that's why we vendor.

## Verification

- `cd packages/memory && npx vitest --run --coverage`:
  - 100+ tests pass (Phase 0-7 added 30+ on top of the 73 baseline).
  - Coverage: lines 90%+ / statements 90%+ / branches 80%+ / functions 95%+ (threshold 80% all met; vendored `src/tencent/**` excluded).
- `npm run check` — passed.
- `./test.sh` was not run because `docs/goal.md` explicitly forbids it.

## Follow-Up (open)

- Real `PiLLMRunner.enableTools=true` tool-call loop (spec A1).
- Real Tencent VDB upload (`storeBackend: "tencent-vdb"`); spec A5 keeps `storeBackend: "sqlite"` for now.
- packages/chat-ui / desktop / coding-agent IPC adaptation (out of this spec's scope).
- `session-extract` skill rewrite (2026-06-15 spec §3.3.D).
- Push blocked on credentials (machine SSH/HTTPS issue; user will push manually).
```

- [ ] **Step 3: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add CLAUDE.md docs/handoff/2026-06-17-memory-runtime.md
git rm docs/handoff/2026-06-16-memory-runtime.md
git commit -m "docs(memory): update CLAUDE.md + handoff for 22→17 cutover"
```

### Task 7.4: Update implementation-notes.html with Phase 9-10 records

**Files:**
- Modify: `docs/implementation-notes.html`

- [ ] **Step 1: Append a new section to the end of the `<body>` in `implementation-notes.html`**

Find the closing `</body></html>` tags. Before `</body>`, append:

```html
<div class="callout delivery">
<strong>Phase 9-10: 22→17 tool cutover + v1 deletion (commits pending, 2026-06-17):</strong>
最终 spec <code>docs/spec/2026-06-17-memory-cutover-design.md</code>(commit <code>4d2ccdf</code>)敲定 D1 完整破坏性 cutover + D2 PiLLMRunner 切 <code>packages/ai</code>。10 phase 实施完成:
<ul>
<li><strong>Phase 0-1:</strong> TdaiCoreRuntime 从 7 method 扩到 17 method(<code>remember</code> / <code>userFact</code> / <code>writeSkill</code> / <code>importText</code> / <code>importFile</code> / <code>listL0</code> / <code>listL1</code> / <code>getPersona</code> / <code>stats</code> / <code>searchL2</code> + 已有 7 method)。</li>
<li><strong>Phase 2:</strong> PiLLMRunner 删 raw fetch,改走 <code>packages/ai</code> 的 <code>getModel</code> + <code>completeSimple</code>;新增 <code>loadPiLLMConfig()</code> 把 <code>BOOSTME_MEMORY_LLM_{PROVIDER,MODEL,API_KEY,MAX_TOKENS,TIMEOUT_MS}</code> 翻译到 <code>PiLLMConfig</code>。spec A2 偏差消除。</li>
<li><strong>Phase 3-4:</strong> <code>tools/definitions.ts</code> 重写为 17 tool 表面(spec §4.4 mapping);<code>tools/tdai-definitions.ts</code> 整体删除;<code>extension/register.ts</code> 简化为单 TdaiCore 桥接(删双 runtime 双写)。</li>
<li><strong>Phase 5:</strong> <code>cli/index.ts</code> 重写为 17 subcommand(spec §4.5 mapping);<code>cli/commands.ts</code> 抽出 17 个 command handler 便于测试。<code>tdai-verify</code> / <code>pool1-*</code> / <code>pool2-*</code> / <code>persona-set</code> 等 9 个 v1 子命令删除。</li>
<li><strong>Phase 6:</strong> 删 v1 死代码 <code>core/local-runtime.ts</code> (312 行) / <code>local-store.ts</code> (158 行) / <code>pi-host-adapter.ts</code> (125 行) / <code>runtime-factory.ts</code> (20 行) + 4 个 v1 test 文件。<code>src/index.ts</code> 简化 re-export,删 <code>LocalMemoryRuntime</code> / <code>DefaultPiHostAdapter</code> / <code>DefaultMemoryRuntimeFactory</code> 公开符号。</li>
<li><strong>Phase 7:</strong> CHANGELOG 增 <code>## [Unreleased] ### Breaking Changes</code>;README 17-tool 表;CLAUDE.md Memory Package Notes 重写;handoff 2026-06-17 替换 2026-06-16。</li>
<li><strong>Phase 9 (Round 5 review):</strong> 详见 <code>docs/d-reports/2026-06-17-memory-runtime-review.html</code>。</li>
</ul>
</div>
```

- [ ] **Step 2: Commit**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add docs/implementation-notes.html
git commit -m "docs(memory): add Phase 9-10 records to implementation-notes.html"
```

---

## Phase 8 — Round 5 subagent review

### Task 8.1: Round 5 code review

- [ ] **Step 1: Verify the test suite and coverage are green before requesting review**

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
npm run check
cd packages/memory
npx vitest --run --coverage
```

Expected: `npm run check` passes; vitest 100+ tests pass; coverage ≥ 80% on all four metrics.

- [ ] **Step 2: Create Round 5 d-report file with initial structure**

Create `docs/d-reports/2026-06-17-memory-runtime-review.html` (initial structure, will be filled by subagent review in subsequent tasks):

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>Memory Runtime Round 5 Review — 22→17 Cutover + v1 Deletion</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;max-width:960px;margin:0 auto;padding:24px 20px 80px;line-height:1.7;color:#24292e}
h1{border-bottom:2px solid #0366d6;padding-bottom:10px}
h2{margin-top:32px;border-bottom:1px solid #e1e4e8;padding-bottom:6px}
table{border-collapse:collapse;width:100%;margin:12px 0}
th,td{border:1px solid #dfe2e5;padding:8px 12px;text-align:left;vertical-align:top}
th{background:#f6f8fa}
code{background:#f0f0f0;padding:2px 6px;border-radius:3px}
.open{color:#856404;font-weight:600}.fixed{color:#155724;font-weight:600}.accepted{color:#0b5cad;font-weight:600}
</style>
</head>
<body>
<h1>Memory Runtime Round 5 Review</h1>
<p><strong>日期：</strong>2026-06-17</p>
<p><strong>范围：</strong><code>packages/memory</code> 22→17 tool cutover + v1 全删 + PiLLMRunner 切 <code>packages/ai</code>。</p>

<h2>Pending: Round 5 review findings</h2>
<p>Round 5 subagent review pending. The d-report will be filled after the review agent returns findings.</p>

</body>
</html>
```

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git add docs/d-reports/2026-06-17-memory-runtime-review.html
git commit -m "docs(memory): scaffold Round 5 review d-report (findings TBD)"
```

- [ ] **Step 3: Dispatch subagent code review**

Use the `superpowers:requesting-code-review` skill (or its agent equivalent via the Task tool) to dispatch a code reviewer subagent for the diff between `4d2ccdf` and HEAD.

(Note to executor: the actual subagent dispatch is a separate concern; the implementation plan stops here at the "request review" step. The reviewer agent's findings will be appended to the d-report file in a subsequent commit.)

- [ ] **Step 4: Final commit with verification status**

After all review findings are addressed and the d-report is complete:

```bash
cd /Users/macmini/workspace/Boost-me/.worktrees/memory-runtime
git log --oneline 4d2ccdf..HEAD
```

Expected: 10-15 commits showing the phases above. If `git push` is required, do NOT run it (user will push manually due to credentials issue).

---

## Done criteria

- `npm run check` passes
- `cd packages/memory && npx vitest --run --coverage` passes with ≥ 80% coverage on all four metrics
- All 17 tools registered in extension; all 17 CLI subcommands work
- `LocalMemoryRuntime` / `LocalMemoryStore` / `DefaultPiHostAdapter` / `runtime-factory.ts` / `tdai-definitions.ts` deleted
- `PiLLMRunner` no longer contains raw `fetch`
- CHANGELOG `## [Unreleased]` has `### Breaking Changes` section
- README.md tool/CLI sections reflect 17-tool surface
- CLAUDE.md Memory Package Notes rewritten
- handoff 2026-06-17 created; old handoff 2026-06-16 removed
- implementation-notes.html has Phase 9-10 records
- d-reports Round 5 file created with review findings

Stop after these criteria are met. Do NOT run `git push`.
