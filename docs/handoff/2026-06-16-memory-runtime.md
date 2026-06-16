# 2026-06-16 Memory Runtime Handoff

## Current State

- Added `packages/memory` as `@earendil-works/pi-memory`.
- The package declares a Pi package manifest with `pi.extensions: ["./dist/extension/register.js"]`.
- Root `npm run build` now includes `packages/memory`.
- The extension registers memory tools and lifecycle hooks:
  - `before_agent_start`: injects L0-L3 guidance and recalled memory context.
  - `agent_end`: captures completed Pi turns into L0 (full messages array serialized as a `<transcript>` block since round 2).
  - `session_shutdown`: closes the runtime.
- The extension exposes 22 `memory_*` tools covering L0/L1/L2/L3, verification, user facts, and skill crystallization. **Spec target: 17 tools aligned to TdaiCore real APIs** (Phase 4+).
- The `boostme-memory` CLI exposes 20 operational subcommands for init/verify/search/import/list/get/rm/pool/persona/graph flows.
- The runtime stores local compatibility data in `BOOSTME_MEMORY_DIR` or `~/.pi/agent/memory`.

## TdaiCore vendor (Phase 1-3, 2026-06-16)

The host-neutral parts of `@tencentdb-agent-memory/memory-tencentdb@0.3.6` are vendored into `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED + ignored by biome / `check-ts-relative-imports`). Pi-side adapter glue is at `src/pi/`:

- `PiHostAdapter` implements `TdaiCore.HostAdapter`. `hostType: "standalone"` (upstream literal union does not allow "pi"); `RuntimeContext.platform: "pi"`. Skill I/O path-traversal protection from round 2 preserved.
- `PiLLMRunner` + `PiLLMRunnerFactory` implement `TdaiCore.LLMRunner` with direct OpenAI-compatible HTTP fetch. `enableTools=true` is a stub returning empty string (spec A1).
- `FakeLLMRunner` + `FakeLLMRunnerFactory` are test-only runners returning canned responses.
- `toTdaiConfig(boostCfg, env)` in `src/config.ts` translates `BOOSTME_MEMORY_*` env vars to `MemoryTdaiConfig` (overlays on top of upstream `parseConfig({})` defaults).

The TdaiCore is not yet wired into `extension/register.ts` / `tools/definitions.ts` / `cli/index.ts` — those still use the round-2 `LocalMemoryRuntime` / `LocalMemoryStore` / `TencentCompatibleMemoryRuntime` shim. The TdaiCoreRuntime wiring is Phase 4+ per `docs/spec/2026-06-16-boost-me-memory-tdai-vendor-plan.md`.

## TencentDB-Agent-Memory Boundary

`@tencentdb-agent-memory/memory-tencentdb@0.3.6` is pinned as a direct dependency (and remains so — its transitive deps provide `ai` / `@ai-sdk/openai` / `sqlite-vec` / `js-tiktoken` / `json5` / `@node-rs/jieba` / `@tencentdb-agent-memory/tcvdb-text` for the vendored code). The upstream package's `exports` field only exposes the OpenClaw plugin entrypoint; host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` exist in source but are not exported — that's why we vendor. `TencentCompatibleMemoryRuntime` (round-2 fake) is still active until Phase 8 deletion.

## Verification (as of Phase 3)

- `cd packages/memory && npx vitest --run --coverage`
  - 66 tests passed (round-2: 45 → Phase 2: +7 → Phase 3: +14).
  - Coverage: lines 90.81% / statements 90.81% / branches 82.01% / functions 96.19% (threshold 80% all met; vendored `src/tencent/**` excluded from coverage).
- `npm run check` — passed.
- `./test.sh` was not run because `docs/goal.md` explicitly forbids it.

## Follow-Up

- Phase 4+ in `docs/spec/2026-06-16-boost-me-memory-tdai-vendor-plan.md`: TdaiCoreRuntime wraps vendored TdaiCore; rewrite `extension/register.ts` → `register-v2.ts`; rewrite `tools/definitions.ts` → 17 TdaiCore-backed tools; rewrite `cli/index.ts` → `commands-v2.ts`; delete `LocalMemoryRuntime` / `LocalMemoryStore` / `TencentCompatibleMemoryRuntime`.
- Replace `PiLLMRunner` raw fetch with `packages/ai` provider facade (spec §4.2 / A2). Skipped in Phase 3 to keep the glue minimal; tests use `FakeLLMRunner` to avoid real LLM dependency.
- Real `PiLLMRunner.enableTools=true` tool-call loop (spec A1 stub currently returns empty).
- Real Tencent VDB upload (`storeBackend: "tencent-vdb"`); spec A5 keeps `storeBackend: "sqlite"` for now.
- Decide whether `packages/ai/src/image-models.generated.ts` formatting churn from `npm run check` should be accepted or generated upstream.
- Push blocked on credentials — see `docs/implementation-notes.html` §5.
