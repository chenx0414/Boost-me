# 2026-06-16 Memory Runtime Handoff

## Current State

- Added `packages/memory` as `@earendil-works/pi-memory`.
- The package declares a Pi package manifest with `pi.extensions: ["./dist/extension/register.js"]`.
- Root `npm run build` includes `packages/memory`.
- The extension runs two runtimes in parallel:
  - `LocalMemoryRuntime` (round-2) keeps the v1 22-tool surface working.
  - `TdaiCoreRuntime` (Phase 4) feeds the L0->L1->L2->L3 pipeline.
- The extension exposes 22 v1 `memory_*` tools + 5 new `memory_tdai_*` tools (Phase 6 additive set demonstrating the TdaiCore integration end-to-end).
- The `boostme-memory` CLI exposes 20 v1 subcommands + `tdai-verify` (Phase 7 smoke).
- The runtime stores local compatibility data in `BOOSTME_MEMORY_DIR` or `~/.pi/agent/memory`.

## TdaiCore vendor + integration (Phase 1-8, 2026-06-16)

The host-neutral parts of `@tencentdb-agent-memory/memory-tencentdb@0.3.6` are vendored into `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED + ignored by biome / `check-ts-relative-imports`). Pi-side adapter glue is at `src/pi/`:

- `PiHostAdapter` implements `TdaiCore.HostAdapter`. `hostType: "standalone"` (upstream literal union does not allow "pi"); `RuntimeContext.platform: "pi"`. Skill I/O path-traversal protection from round 2 preserved.
- `PiLLMRunner` + `PiLLMRunnerFactory` implement `TdaiCore.LLMRunner` with direct OpenAI-compatible HTTP fetch. `enableTools=true` is a stub returning empty string (spec A1).
- `FakeLLMRunner` + `FakeLLMRunnerFactory` are test-only runners returning canned responses.
- `toTdaiConfig(boostCfg, env)` in `src/config.ts` translates `BOOSTME_MEMORY_*` env vars to `MemoryTdaiConfig` (overlays on top of upstream `parseConfig({})` defaults).
- `TdaiCoreRuntime` (`src/runtime/tdai-core-runtime.ts`) is the unified entry point: initialize / destroy (idempotent) / captureTurn / recall / search / searchConversations / verify.
- The Pi extension (`src/extension/register.ts`) creates a TdaiCoreRuntime lazily per session in parallel with the v1 LocalMemoryRuntime. `before_agent_start` tries TdaiCore recall first and falls back to LocalMemoryRuntime's keyword recall when TdaiCore returns no context. `agent_end` writes to both runtimes.
- 5 new `memory_tdai_*` tools (`src/tools/tdai-definitions.ts`) demonstrate the TdaiCore integration: `memory_tdai_search` / `memory_tdai_recall` / `memory_tdai_capture_turn` / `memory_tdai_import_file` / `memory_tdai_verify`. The 12 remaining tools from spec §4.4 (list_l0/get_l0/remove_l0/list_l1/get_l1/remove_l1/build_l2/search_l2/status_l2/list_recent/get_persona) land in follow-up.
- `tdai-verify` CLI subcommand runs the TdaiCoreRuntime end-to-end (initialize + verify + destroy) as a smoke check. Cannot be smoke-tested via `node --experimental-strip-types` because vendored code uses `.js` import specifiers that require the `tsgo` build step.
- `TencentCompatibleMemoryRuntime` (round-2 fake) is deleted (Phase 8 partial). `DefaultMemoryRuntimeFactory` no longer branches on `BOOSTME_MEMORY_BACKEND=tencent` (spec A5: both backends now go through `LocalMemoryRuntime`; the real Tencent path lives in `TdaiCoreRuntime`).

## TencentDB-Agent-Memory Boundary

`@tencentdb-agent-memory/memory-tencentdb@0.3.6` is pinned as a direct dependency (and remains so — its transitive deps provide `ai` / `@ai-sdk/openai` / `sqlite-vec` / `js-tiktoken` / `json5` / `@node-rs/jieba` / `@tencentdb-agent-memory/tcvdb-text` for the vendored code). The upstream package's `exports` field only exposes the OpenClaw plugin entrypoint; host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` exist in source but are not exported — that's why we vendor.

## Verification (as of Phase 8)

- `cd packages/memory && npx vitest --run --coverage`
  - 73 tests passed (round-2: 45 → Phase 2: +7 → Phase 3: +14 → Phase 4: +7).
  - Coverage: lines 90.81% / statements 90.81% / branches 82.01% / functions 96.19% (threshold 80% all met; vendored `src/tencent/**` excluded from coverage).
- `npm run check` — passed.
- `./test.sh` was not run because `docs/goal.md` explicitly forbids it.

## Follow-Up

- Complete the Phase 6 17-tool TdaiCore cutover: replace the 22 v1 tool surface with the remaining 12 TdaiCore-backed tools. This will unblock Phase 8's full deletion of `LocalMemoryRuntime` / `LocalMemoryStore` / `DefaultPiHostAdapter` / v1 CLI.
- Replace `PiLLMRunner` raw fetch with `packages/ai` provider facade (spec §4.2 / A2). Skipped in Phase 3 to keep the glue minimal; tests use `FakeLLMRunner` to avoid real LLM dependency.
- Real `PiLLMRunner.enableTools=true` tool-call loop (spec A1 stub currently returns empty).
- Real Tencent VDB upload (`storeBackend: "tencent-vdb"`); spec A5 keeps `storeBackend: "sqlite"` for now.
- Decide whether `packages/ai/src/image-models.generated.ts` formatting churn from `npm run check` should be accepted or generated upstream.
- Push blocked on credentials — see `docs/implementation-notes.html` §5.

## Round 2 — Subagent Code Review Addendum

`docs/d-reports/2026-06-16-memory-runtime-review.html` Round 2 table records 17 findings (5 HIGH / 11 MEDIUM / 1 LOW) and the resolution for each. Highlights:

- `LocalMemoryStore` corruption path raises `MemoryStoreCorruptedError` instead of silently writing `{records:[]}` on top of bad JSON.
- Per-instance `runExclusive` write chain serializes append/remove/replace and makes `append` idempotent on duplicate ids.
- `importFile` enforces workspace boundary + 1 MiB cap; previously the LLM tool surface could read `/etc/passwd` into L0.
- `extractAssistantText` joins all assistant messages and accepts both string and array content shapes.
- `getRuntime` uses an in-flight promise to prevent two concurrent `before_agent_start` events from creating two runtimes for the same session.
- Tool handler `tool()` now runs `Value.Check`; `searchSchema` accepts the `L1` / `L2` literal scopes.
- CLI uses `DefaultMemoryRuntimeFactory` (so `BOOSTME_MEMORY_BACKEND=tencent` is honored), adds `help`, caps `readLimit` at 100.
- `mapSessionToMemoryKey` falls back to `sessionId` for Windows cross-drive / cwd-external session files.
- `pi-host-adapter` `readSkill` / `writeSkill` validate name against `[A-Za-z0-9._-]+` to close a path traversal.

## Round 3 — TdaiCore Vendor (Phase 1-8) Addendum

`docs/d-reports/2026-06-16-memory-runtime-review.html` Round 3 table records 9 findings from the Phase 1-3 review and 5 follow-on items from Phase 4-8. Highlights:

- vendored 19k lines pass through biome / `check-ts-relative-imports` / tsgo via ignore rules + `// @ts-nocheck`.
- `HostAdapter.hostType` literal union workaround: `hostType: "standalone"` + `RuntimeContext.platform: "pi"`.
- `PiLLMRunner` raw fetch instead of `packages/ai` provider facade (spec §4.2 / A2 deviation).
- `PiLLMRunner.enableTools=true` stub (spec A1).
- Plan's "remove `tencentdb-agent-memory` direct dep" was reverted; the upstream package's transitive deps are needed by vendored code.
- Plan's 5 separate `cp` commits were merged into one (`969b808`).
- vitest coverage excludes `src/tencent/**` (vendored 19k lines not yet exercised).
- Plan's "commit failing test first" was impossible under `tsgo --noEmit` pre-commit; merged with implementation.
- 22->17 tool rename deferred (Phase 6 partial completion; 5 `memory_tdai_*` tools added, 12 remaining).

## Round 4 — Post-Phase-8 (TBD)

`docs/d-reports/2026-06-16-memory-runtime-review.html` Round 4 table (future) will record the Phase 6 17-tool cutover and full Phase 8 deletion.
