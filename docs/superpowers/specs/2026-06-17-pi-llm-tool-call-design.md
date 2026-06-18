# PiLLMRunner Tool-Call Loop (spec A1 follow-up)

- **Date:** 2026-06-17
- **Status:** Draft — awaiting user review
- **Spec supersedes:** none (resolves 2026-06-16 spec A1 follow-up)
- **Scope:** `packages/memory/src/pi/llm-runner.ts` + `test/pi-llm-runner.test.ts`
- **Goal:** Replace the `enableTools=true` stub in `PiLLMRunner` (returns empty string) with a real tool-call loop driven by `packages/ai` `streamSimple` event stream. Expose 3 sandboxed file tools (`read_file` / `write_to_file` / `replace_in_file`) matching vendored `StandaloneLLMRunner` so TdaiCore's `scene-extractor` and `persona-generator` (the two known `enableTools=true` callers) can drive L2 scene aggregation and L3 persona sync through the Pi provider facade.

## 0. Decision record (Hard decisions)

| # | Decision | Alternative | Source |
|---|----------|-------------|--------|
| **D1** | `PiLLMRunner.run()` `enableTools=true` path implements a `streamSimple` event-stream loop, max 20 iterations | Use Vercel AI SDK `generateText` + `stepCountIs(20)` (drop `packages/ai` facade) | User confirmed 2026-06-17 brainstorming |
| **D2** | Expose 3 sandboxed file tools (`read_file` / `write_to_file` / `replace_in_file`) matching `StandaloneLLMRunner` | Expose TdaiCore memory tools (search_memories etc.) | User confirmed 2026-06-17 brainstorming |
| **D3** | Workspace dir = `params.workspaceDir ?? process.cwd()`; sandbox check `resolved.startsWith(workspaceDir)` | Per-tool workspace dir; absolute path policy | Match `StandaloneLLMRunner.resolveSandboxedPath` |
| **D4** | `MAX_TOOL_ITERATIONS = 20` (hard-coded; not configurable) | Configurable via env/options | User confirmed 2026-06-17 brainstorming |
| **D5** | `enableTools=false` path: refactored to use `streamSimple` once (loop 0 iterations) | Keep `completeSimple`; dual-path | User confirmed 2026-06-17 brainstorming |
| **D6** | Fix existing `Context.system` → `Context.systemPrompt` field name bug discovered during review (line 56) | Leave for separate PR; surgical change principle | User confirmed 2026-06-17 brainstorming |
| **D7** | Error policy: tool execution errors return `{ isError: true, content: errorText }` to LLM (LLM may retry); loop exceeding `MAX_TOOL_ITERATIONS` silently returns accumulated text; stream-level errors (network/timeout) throw to caller | Hard throw on any tool/loop error; tool soft + loop hard | User confirmed 2026-06-17 brainstorming |
| **D8** | Tool definitions use `typebox` schemas (consistent with `packages/ai.Tool<TParameters>`); parameter validation via `Value.Check` before execution | JSON Schema literals; untyped args | Match `packages/ai` API + consistency with `tools/definitions.ts` |
| **D9** | Test mock: `vi.hoisted` pattern + helper `mockStreamSimpleTextResponse(text, stopReason)` and `mockStreamSimpleToolUseSequence([{text, toolCalls}, {text, toolCalls}, ...])` | Manual event-stream construction; fixture-driven JSON | User confirmed 2026-06-17 brainstorming |
| **D10** | Public `PiLLMRunnerOptions` shape unchanged (no new required fields) | Add `tools`, `maxIterations`, `workspaceDir` options | Backward-compat; `LLMRunnerFactory` callers need no change |
| **D11** | Single deliverable: tool-call loop in `src/pi/llm-runner.ts` + updated test file + docs | Spec A1 follow-up also re-specs the LLM tool list globally | Keep this PR surgical to A1 |
| **D12** | `runLLM` placeholder in vendored code (if any) is **not** modified (DO NOT EDIT) | — | Vendor rebase discipline |

## 1. Background and motivation

### 1.1 Current state (2026-06-17 baseline)

`packages/memory/src/pi/llm-runner.ts` line 41-44:

```typescript
if (this.opts.enableTools) {
    console.warn(
        `[pi-memory] PiLLMRunner.enableTools=true is a stub (spec A1); returning empty for taskId=${params.taskId}`,
    );
    return "";
}
```

This means TdaiCore's two `enableTools=true` callers cannot drive LLM through Pi:

- `packages/memory/src/tencent/core/scene/scene-extractor.ts:210` — L2 scene block aggregation (timeout 5 min, `workspaceDir: sceneBlocksDir`).
- `packages/memory/src/tencent/core/persona/persona-generator.ts:151` — L3 persona sync (timeout 180 s, `workspaceDir: this.dataDir`).

When `PiLLMRunner` returns `""`, TdaiCore's L2/L3 pipelines get empty LLM output, fall through to error handling, and the L2 scene blocks + L3 persona facts are **not generated**. The L1 → L2 → L3 chain effectively stops at L1 (heuristic extraction only, no semantic compression).

The vendored `StandaloneLLMRunner` (`packages/memory/src/tencent/adapters/standalone/llm-runner.ts`) has a working tool-call loop using Vercel AI SDK (`generateText` + `stepCountIs(20)` + 3 sandboxed file tools). It serves as the reference implementation.

### 1.2 Why now

- **Goal #2 in docs/goal.md** (2026-06-17) explicitly lists this as Priority 1.
- Without it, Boost-me memory layer is "persistent conversation log + string matching search" — no semantic L1 extraction, no L2 scenes, no L3 persona. The local-only positioning is undermined.
- `packages/ai` already exposes the full tool-use API (`Tool<TParameters>`, `ToolCall`, `ToolResultMessage`, `Context.tools`); no upstream dependency work needed.

### 1.3 Why not just port `StandaloneLLMRunner`

`StandaloneLLMRunner` uses **Vercel AI SDK** (`ai` + `@ai-sdk/openai`); `PiLLMRunner` uses **`packages/ai` facade** (multi-provider, model catalog, env api-key fallback). Porting `StandaloneLLMRunner` to use `packages/ai` is the right move — preserves Phase 9-10 spec A2 resolution (raw fetch → `packages/ai`).

Vendoring `StandaloneLLMRunner` is excluded by **DO NOT EDIT** discipline (vendor is upstream 0.3.6; rebase would overwrite).

## 2. Goals / non-goals

### 2.1 In-scope

1. Replace `enableTools=true` stub in `PiLLMRunner.run()` with real tool-call loop using `streamSimple` event stream.
2. Expose 3 sandboxed file tools (`read_file` / `write_to_file` / `replace_in_file`), each with `typebox` parameter schema.
3. Workspace sandbox: `resolveSandboxedPath(workspaceDir, relativePath)`; reject paths that escape `workspaceDir` with `{ isError: true, content: error JSON }`.
4. Loop control: max 20 iterations; abort on `streamSimple` `error` event; accumulate text across all iterations; return joined text on `stop` / `length` / `toolUse`-exhausted.
5. Refactor `enableTools=false` path to use `streamSimple` (no `tools` in context). Loop body executes 0 times; same `AssistantMessage` text extraction.
6. Fix `Context.system` → `Context.systemPrompt` field name bug.
7. Add `test/pi-llm-runner.test.ts` test cases:
   - `enableTools=true` happy path: LLM calls `read_file` once, gets result, returns final text.
   - `enableTools=true` multi-step: 2 tool calls in sequence, each returning data the next prompt uses.
   - `enableTools=true` tool error: sandbox violation → LLM receives `{ isError: true }` and finishes.
   - `enableTools=true` max iterations exceeded: silent finish with accumulated text.
   - `enableTools=true` stream `error` event: throws to caller.
   - `enableTools=false` (refactored path): `streamSimple` called with `tools: undefined`; one-shot text response.
   - `Context.systemPrompt` field name: assert the right key in `streamSimple` call args.
8. Update `packages/memory/README.md` and `docs/handoff/2026-06-17-memory-runtime.md` to drop the "spec A1 stub" note.
9. Add `docs/d-reports/2026-06-17-pi-llm-tool-call.html` Round 6 review.

### 2.2 Out-of-scope (not this spec)

- Modifying vendored `src/tencent/**` (DO NOT EDIT).
- Adding new tools beyond the 3 file tools.
- Configuring `MAX_TOOL_ITERATIONS` via env.
- Replacing the `enableTools` flag with finer-grained tool lists.
- `session-extract` skill (user removed 2026-06-17).
- L3 Persona ↔ USER/SOUL.md sync (user removed 2026-06-17).
- Tencent VDB upload (user removed 2026-06-17).
- Vercel AI SDK / `@ai-sdk/openai` direct usage in `packages/memory` (regresses Phase 9-10 A2).
- E2E integration test driving real L1 → L2 → L3 chain (covered by TdaiCore's own tests in vendored code).

## 3. Architecture

### 3.1 Data flow

```
LLMRunParams { taskId, prompt, systemPrompt, workspaceDir?, timeoutMs? }
       │
       ▼
PiLLMRunner.run(params)
       │
       ├─ getModel(provider, modelId) → Model<TApi>
       ├─ context0 = {
       │     systemPrompt: params.systemPrompt,
       │     messages: [{ role: "user", content: params.prompt, timestamp }],
       │     tools: enableTools ? [read_file, write_to_file, replace_in_file] : undefined,
       │   }
       │
       ▼
[ loop iter = 0; max 20 ]
       │
       ├─ AbortController + setTimeout(abort, timeoutMs)
       ├─ assistantMsg = await streamSimple(model, context, { apiKey, maxTokens, signal })
       │     // consumes events: start → text_delta* → toolcall_end* → done | error
       │
       ├─ if assistantMsg.stopReason === "error" or "aborted" → throw
       ├─ text = join(text blocks from assistantMsg.content)
       │
       ├─ toolCalls = assistantMsg.content.filter(type === "toolCall")
       │
       ├─ if toolCalls.length === 0:
       │     // LLM finished (stop / length)
       │     return text
       │
       ├─ // execute each tool call (sequential, not parallel — match StandaloneLLMRunner)
       ├─ toolResults = []
       ├─ for tc in toolCalls:
       │     ├─ if !Value.Check(tool.parameters, tc.arguments):
       │     │     toolResult = { toolCallId: tc.id, toolName: tc.name,
       │     │                     content: [{type:"text",text:"Invalid args: ..."}],
       │     │                     isError: true }
       │     ├─ else:
       │     │     try { output = await tool.execute(tc.arguments, workspaceDir) }
       │     │     catch (err) {
       │     │         output = { error: err.message } JSON
       │     │         isError = true
       │     │     }
       │     │     toolResult = { toolCallId: tc.id, toolName: tc.name,
       │     │                     content: [{type:"text",text: output}],
       │     │                     isError }
       │     └─ toolResults.push(toolResult)
       │
       ├─ context.messages.push(assistantMsg)   // AssistantMessage
       ├─ context.messages.push(...toolResults) // ToolResultMessage[]
       │
       └─ iter++; continue loop
       │
       ▼ (after loop exits without return — max iterations hit)
       return accumulated text
```

### 3.2 Tool definitions

```typescript
const SANDBOXED_FILE_TOOLS: ReadonlyArray<Tool<TSchema>> = [
    {
        name: "read_file",
        description: "Read the contents of a file at the given relative path. Path must be inside the workspace directory.",
        parameters: Type.Object({
            path: Type.String({ minLength: 1, description: "Relative file path inside workspace." }),
        }),
        execute: async (args: { path: string }, workspaceDir: string): Promise<string> => {
            const resolved = resolveSandboxedPath(workspaceDir, args.path);
            if (!resolved) return JSON.stringify({ error: `Path "${args.path}" escapes workspace boundary.` });
            try {
                return await readFile(resolved, "utf8");
            } catch (err) {
                return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
            }
        },
    },
    {
        name: "write_to_file",
        description: "Write content to a file at the given relative path. Creates parent directories. Overwrites if exists.",
        parameters: Type.Object({
            path: Type.String({ minLength: 1 }),
            content: Type.String(),
        }),
        execute: async (args, workspaceDir) => {
            const resolved = resolveSandboxedPath(workspaceDir, args.path);
            if (!resolved) return JSON.stringify({ error: `Path "${args.path}" escapes workspace boundary.` });
            try {
                await mkdir(dirname(resolved), { recursive: true });
                await writeFile(resolved, args.content, "utf8");
                return JSON.stringify({ success: true });
            } catch (err) {
                return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
            }
        },
    },
    {
        name: "replace_in_file",
        description: "Replace an exact substring in a file with new content.",
        parameters: Type.Object({
            path: Type.String({ minLength: 1 }),
            old_str: Type.String({ minLength: 1, description: "Exact string to find; must be non-empty." }),
            new_str: Type.String(),
        }),
        execute: async (args, workspaceDir) => {
            const resolved = resolveSandboxedPath(workspaceDir, args.path);
            if (!resolved) return JSON.stringify({ error: `Path "${args.path}" escapes workspace boundary.` });
            if (!args.old_str) return JSON.stringify({ error: "old_str cannot be empty." });
            try {
                const existing = await readFile(resolved, "utf8");
                if (!existing.includes(args.old_str)) {
                    return JSON.stringify({ error: `old_str not found in file "${args.path}".` });
                }
                await writeFile(resolved, existing.replace(args.old_str, args.new_str), "utf8");
                return JSON.stringify({ success: true });
            } catch (err) {
                return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
            }
        },
    },
];
```

### 3.3 Sandbox helper

```typescript
function resolveSandboxedPath(workspaceDir: string, relativePath: string): string | null {
    const resolved = resolve(workspaceDir, relativePath);
    const root = resolve(workspaceDir);
    if (!resolved.startsWith(root + sep) && resolved !== root) {
        return null;
    }
    return resolved;
}
```

Match `StandaloneLLMRunner.resolveSandboxedPath` semantics: `resolved.startsWith(workspaceDir)` is the only check (note: `StandaloneLLMRunner` does **not** append `sep` — D3 keeps that permissive behavior for backward compat).

### 3.4 `Context` field name fix

Current code (line 56):
```typescript
const context = {
    ...(params.systemPrompt ? { system: params.systemPrompt } : {}),
    messages: [...],
};
```

`packages/ai` `Context` type (`packages/ai/src/types.ts:344-348`):
```typescript
export interface Context {
    systemPrompt?: string;
    messages: Message[];
    tools?: Tool[];
}
```

**The field is `systemPrompt`, not `system`.** This is silently ignored by `completeSimple` (no error) but **causes `Context.tools` to be ignored too** because the type contract breaks. Fix: `systemPrompt: params.systemPrompt` (D6).

## 4. Implementation phases (for writing-plans)

| Phase | Content | Verify |
|-------|---------|--------|
| **0** | Add failing tests in `test/pi-llm-runner.test.ts`: tool-call happy path, multi-step, sandbox violation, max-iter, stream error, `enableTools=false` refactored path, `systemPrompt` field name | RED |
| **1** | Refactor `enableTools=false` to use `streamSimple` (loop 0 iterations); fix `Context.systemPrompt` field | GREEN on the two false-path tests |
| **2** | Add 3 sandboxed file tool definitions + `resolveSandboxedPath`; add loop body in `enableTools=true` path; integrate `streamSimple` event consumption | GREEN on all `enableTools=true` tests |
| **3** | Add Round 6 d-report; update README + handoff to drop "spec A1 stub" note; `implementation-notes.html` append | docs + tests |

## 5. Test strategy

### 5.1 Unit tests (must pass)

`test/pi-llm-runner.test.ts` (rewrite for streamSimple):

- `enableTools=false`: 1 test — `streamSimple` called with `tools: undefined`, returns single text content; one-shot return.
- `enableTools=false`: 1 test — `Context.systemPrompt` (not `system`) field passed to `streamSimple`.
- `enableTools=true` happy path: 1 test — single `read_file` tool call → tool result fed back → final text returned.
- `enableTools=true` multi-step: 1 test — 2 sequential tool calls (read then write) → final text.
- `enableTools=true` sandbox violation: 1 test — LLM calls `read_file` with `path: "../etc/passwd"` → tool returns `{ isError: true }` JSON → LLM finishes with explanation.
- `enableTools=true` max iterations: 1 test — LLM keeps calling tools 20+ times → loop exits at 20, returns accumulated text.
- `enableTools=true` stream error: 1 test — `streamSimple` rejects / `error` event → throw.
- `enableTools=true` argument validation: 1 test — `write_to_file` called with `path: 123` (wrong type) → tool returns `{ isError: true }` JSON.
- `enableTools=true` no-op: 1 test — LLM responds with text only (no tool calls) → returns text immediately.
- FakeLLMRunner regression: 1 test (unchanged).

Total: ~10 tests; existing 8 test cases to be updated.

### 5.2 Mock helper

```typescript
// test/_helpers/mock-stream.ts
import { AssistantMessageEventStream } from "@earendil-works/pi-ai";

export function mockStreamTextResponse(text: string, model = makeModel()): AssistantMessageEventStream {
    const s = new AssistantMessageEventStream();
    const message: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text }],
        api: "openai-completions",
        provider: "openai",
        model: "gpt-4o-mini",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop",
        timestamp: Date.now(),
    };
    s.push({ type: "start", partial: { ...message, content: [] } });
    s.push({ type: "text_start", contentIndex: 0, partial: { ...message, content: [{ type: "text", text: "" }] } });
    s.push({ type: "text_delta", contentIndex: 0, delta: text, partial: message });
    s.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
    s.push({ type: "done", reason: "stop", message });
    return s;
}

export function mockStreamToolUseSequence(steps: Array<{ text: string; toolCalls: ToolCall[]; toolResults?: ToolResultMessage[] }>): AssistantMessageEventStream {
    // ... emit text + toolcall_end for first step, then done toolUse; caller appends toolResults and re-calls streamSimple
}
```

## 6. Risks and rollback

| Risk | Impact | Mitigation |
|------|--------|------------|
| `streamSimple` event-stream API differs across providers | tool-call loop only works for some providers | Test with `openai-completions` first; document provider support matrix |
| LLM hallucinates tool args that don't match schema | loop runs forever with garbage | `Value.Check` validation → return `{ isError: true }` to LLM (D7) |
| Tool execution slow (sync fs) | loop blocks between LLM turns | Sequential (not parallel) execution; LLM is the bottleneck anyway |
| 20 iterations × timeout 120s = up to 40min | caller times out | Caller's `timeoutMs` (scene-extractor 5min, persona-generator 3min) caps total; loop respects outer `AbortSignal` |
| `Context.systemPrompt` field fix regresses existing behavior | (none — currently bug, fix improves correctness) | Existing tests should pass after fix; round-2 review will catch regressions |

Rollback: revert single commit. No breaking public API changes (D10).

## 7. Explicit assumptions

- **A1:** `packages/ai` `streamSimple` is the right primitive for event-stream tool-call loop.
- **A2:** Workspace dir is always provided by TdaiCore `enableTools=true` callers (scene-extractor / persona-generator) — confirmed via grep.
- **A3:** Sequential tool execution (not parallel) — matches `StandaloneLLMRunner` behavior.
- **A4:** 20 iterations is sufficient for all known TdaiCore `enableTools=true` use cases.
- **A5:** Sandbox check `resolved.startsWith(workspaceDir)` (no `sep` append) matches `StandaloneLLMRunner`.
- **A6:** `Context.systemPrompt` field fix is non-breaking — no caller depends on the `system` key being absent.
- **A7:** Typebox schemas for tool parameters are acceptable (vs JSON Schema literals).
- **A8:** No need to add a per-call tool list filter (e.g. "only allow `read_file`"); all 3 tools always available when `enableTools=true`.
- **A9:** Error recovery policy (D7) is consistent with `StandaloneLLMRunner` semantics.

## 8. Follow-up (out of spec)

- Configurable `MAX_TOOL_ITERATIONS` via env (e.g. `BOOSTME_MEMORY_LLM_MAX_TOOL_ITERATIONS`).
- Parallel tool execution when LLM produces multiple tool calls in one turn.
- Per-call tool filter (e.g. read-only mode for `persona-generator`).
- Real integration test: drive L0 → L1 → L2 (scene) → L3 (persona) with mocked streamSimple responses asserting each layer.
- `packages/ai` `getModel` support for `mistral` / `cohere` etc. (only `openai-completions` tested).
