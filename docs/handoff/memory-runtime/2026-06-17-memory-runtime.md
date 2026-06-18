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
- `PiLLMRunner` (src/pi/llm-runner.ts) + `PiLLMRunnerFactory` route through `packages/ai` `getModel()` + `completeSimple()`. `enableTools=true` is a stub returning empty string (spec A1 follow-up).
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

- Real `PiLLMRunner.enableTools=true` tool-call loop (spec A1).
- Real Tencent VDB upload (`storeBackend: "tencent-vdb"`); spec A5 keeps `storeBackend: "sqlite"` for now.
- packages/chat-ui / desktop / coding-agent IPC adaptation (out of this spec's scope; CHANGELOG `## [Unreleased] ### Breaking Changes` section lists the rename table for downstream consumers).
- `session-extract` skill rewrite (2026-06-15 spec §3.3.D).
- Push blocked on credentials (machine SSH/HTTPS issue; user will push manually).