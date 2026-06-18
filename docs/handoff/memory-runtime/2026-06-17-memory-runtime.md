# 2026-06-17 Memory Runtime Handoff (post-22→17 cutover)

## Current State

- `packages/memory` exposes 23 `memory_*` tools and 17 `boostme-memory` CLI subcommands, all backed by the vendored TdaiCore.
- Single TdaiCore runtime per session. The Phase 5 dual-runtime bridge (v1 `LocalMemoryRuntime` + `TdaiCoreRuntime` running in parallel) is removed.
- `PiLLMRunner` routes LLM calls through `packages/ai` `getModel()` + `completeSimple()` (eliminates spec §4.2 A2 deviation).
- Root `npm run build` includes `packages/memory`; package declares `pi.extensions: ["./dist/extension/register.js"]`.
- Runtime data defaults to `BOOSTME_MEMORY_DIR` or `~/.pi/agent/memory`.

## TdaiCore integration (Phase 1-8, 2026-06-16 → 2026-06-17)

- Host-neutral parts of `@tencentdb-agent-memory/memory-tencentdb@0.3.6` vendored into `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED + ignored by biome / `check-ts-relative-imports`).
- `PiHostAdapter` (src/pi/host-adapter.ts) implements `TdaiCore.HostAdapter`. `hostType: "standalone"`; `RuntimeContext.platform: "pi"`.
- `PiLLMRunner` (src/pi/llm-runner.ts) + `PiLLMRunnerFactory` route through `packages/ai` `getModel()` + `streamSimple()`. `enableTools=true` runs a real tool-call loop (3 sandboxed file tools, max 20 iterations). See "Tool-call loop (Phase 11)" section below.
- `FakeLLMRunner` (src/pi/fake-llm-runner.ts) is the test-only runner.
- `toTdaiConfig(boostCfg, env)` in `src/config.ts` translates `BOOSTME_MEMORY_*` env vars to `MemoryTdaiConfig` (overlays on top of upstream `parseConfig({})` defaults).
- `loadPiLLMConfig()` (src/config.ts) builds the `PiLLMConfig` consumed by `PiLLMRunner` constructor.
- `TdaiCoreRuntime` (src/runtime/tdai-core-runtime.ts) is the unified entry point: 17 public methods covering initialize / destroy / captureTurn / recall / search / searchConversations / searchL2 / remember / userFact / writeSkill / importText / importFile / listL0 / getL0 / removeL0 / listL1 / getL1 / removeL1 / buildL2 / statusL2 / listRecent / list / get / remove / stats / getPersona / verify.

## 22 → 17 tool cutover (Phase 9-10, 2026-06-17)

- `tools/definitions.ts` rewritten to 23-tool surface (17 independent + 5 dynamic-dispatch + `memory_verify`). The 5 dynamic-dispatch tools (`memory_list` / `memory_get` / `memory_remove` / `memory_stats` / `memory_get_persona`) route by layer / id prefix.
- `tools/tdai-definitions.ts` deleted (5 `memory_tdai_*` tools folded into the 23-tool surface).
- `extension/register.ts` simplified to single TdaiCoreRuntime bridge (in-flight dedup preserved).
- `cli/index.ts` rewritten to 17 subcommands; `cli/commands.ts` extracted as a pure function for testability.
- `src/core/local-runtime.ts` / `local-store.ts` / `pi-host-adapter.ts` / `runtime-factory.ts` deleted.
- `src/index.ts` re-exports only: `TdaiCoreRuntime` / `PiHostAdapter` / `PiLLMRunner` / `PiLLMRunnerFactory` / `FakeLLMRunner` / `loadMemoryConfig` / `loadPiLLMConfig` / `toTdaiConfig` / `registerMemoryTools` / `createMemoryTools` + types.

## TencentDB-Agent-Memory Boundary

`@tencentdb-agent-memory/memory-tencentdb@0.3.6` is pinned as a direct dependency. Its transitive deps provide `ai` / `@ai-sdk/openai` / `sqlite-vec` / `js-tiktoken` / `json5` / `@node-rs/jieba` / `@tencentdb-agent-memory/tcvdb-text` for the vendored code. The upstream package's `exports` field only exposes the OpenClaw plugin entrypoint; host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` exist in source but are not exported — that's why we vendor.

## Verification

- `cd packages/memory && npx vitest --run --coverage`:
  - 89 tests pass (after v1 deletion). Round-2 baseline 73 + Phase 1-8 21 (10 new TdaiCoreRuntime + 9 PiLLMRunner + 2 misc) + Phase 3 11 + Phase 4 7 + Phase 5 19 = 89.
  - Coverage: lines/statements 90%+ / branches 80%+ / functions 95%+ (threshold 80% all met; vendored `src/tencent/**` excluded).
- `npm run check` — passed (biome + tsgo + pinned-deps + ts-imports + shrinkwrap + browser-smoke all green).
- `./test.sh` was not run because `docs/goal.md` explicitly forbids it.

## Follow-Up (open)

- ~~Real `PiLLMRunner.enableTools=true` tool-call loop (spec A1).~~ **Resolved in Phase 11 (2026-06-17) — see "Tool-call loop (Phase 11)" section below.**
- ~~Real Tencent VDB upload (`storeBackend: "tencent-vdb"`).~~ **Removed from scope (2026-06-17) — local-only product positioning, no multi-device memory sharing.**
- ~~`session-extract` skill rewrite (2026-06-15 spec §3.3.D).~~ **Removed from scope (2026-06-17) — skill not needed.**
- packages/chat-ui / desktop / coding-agent IPC adaptation (out of this spec's scope; CHANGELOG `## [Unreleased] ### Breaking Changes` section lists the rename table for downstream consumers). **Verified 2026-06-17: no downstream package imports `pi-memory`; no rename work needed.**
- Push blocked on credentials (machine SSH/HTTPS issue; user will push manually).

## Tool-call loop (Phase 11, 2026-06-17)

`PiLLMRunner` `enableTools=true` path now runs a real tool-call loop driven by `packages/ai` `streamSimple()`. The loop:

1. Builds a `Context` with `systemPrompt`, single user `messages[0]`, and `tools = [read_file, write_to_file, replace_in_file]` (3 sandboxed file tools).
2. Loops up to 20 times (matches `StandaloneLLMRunner.MAX_TOOL_ITERATIONS`).
3. Each iter: `streamSimple(model, context, opts)` → `stream.result()` → `AssistantMessage`.
4. If `stopReason === "error" | "aborted"`, throw with `errorMessage ?? "LLM call failed"`.
5. Extract text blocks (concatenate) and tool calls from `content`.
6. If no tool calls → return accumulated text.
7. Else: execute each tool call sequentially (typebox `Value.Check` validation + `resolveSandboxedPath` boundary check + executor; on error → `{ isError: true }`); push `AssistantMessage` + `ToolResultMessage[]` into `context.messages`; loop.

3 sandboxed file tools (workspace dir = `params.workspaceDir ?? process.cwd()`):

- `read_file({ path })` — read UTF-8 file; reject if path escapes workspace.
- `write_to_file({ path, content })` — write file (creates parent dirs); reject if path escapes workspace.
- `replace_in_file({ path, old_str, new_str })` — exact substring replacement; reject if path escapes workspace or `old_str` not found.

Error recovery: tool execution errors return `{ isError: true, content: <error JSON> }` to LLM (LLM may retry or finish). Loop exceeding 20 iterations silently returns accumulated text. Stream-level errors (network/timeout) throw to caller.

`enableTools=false` path was refactored to use the same `streamSimple` one-shot (no `tools` in `Context`); loop body executes 0 times. Single implementation path.

Also fixed during this phase: `Context.system` → `Context.systemPrompt` field name bug. `packages/ai` `Context` interface defines `systemPrompt?` (line 345 of `packages/ai/src/types.ts`), not `system?`. The old `completeSimple` code passed `system: params.systemPrompt`; the field was silently dropped (no error), but `Context.tools` would have been dropped too once the tool-call path was in use. The fix made the LLM see the system prompt AND the tool schema correctly.

**End of Phase 11.**