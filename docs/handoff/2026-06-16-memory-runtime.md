# 2026-06-16 Memory Runtime Handoff

## Current State

- Added `packages/memory` as `@earendil-works/pi-memory`.
- The package declares a Pi package manifest with `pi.extensions: ["./dist/extension/register.js"]`.
- Root `npm run build` now includes `packages/memory`.
- The extension registers memory tools and lifecycle hooks:
  - `before_agent_start`: injects L0-L3 guidance and recalled memory context.
  - `agent_end`: captures completed Pi turns into L0 (full messages array serialized as a `<transcript>` block since round 2).
  - `session_shutdown`: closes the runtime.
- The extension exposes 22 `memory_*` tools covering L0/L1/L2/L3, verification, user facts, and skill crystallization.
- The `boostme-memory` CLI exposes 20 operational subcommands for init/verify/search/import/list/get/rm/pool/persona/graph flows.
- The runtime stores local compatibility data in `BOOSTME_MEMORY_DIR` or `~/.pi/agent/memory`.

## TencentDB-Agent-Memory Boundary

`@tencentdb-agent-memory/memory-tencentdb@0.3.6` is pinned as a direct dependency. Its published package currently exports only the OpenClaw plugin entrypoint, while the reusable `TdaiCore`/`HostAdapter` APIs exist only in source. `packages/memory/src/core/tencent-runtime.ts` keeps a Tencent-compatible boundary and falls back to the local L0-L3 store until upstream exports host-neutral subpaths and declarations. `TencentCompatibleMemoryRuntime` overrides `search` and `verify` to surface `strategy: "tencent"` plus a fallback warning so the `MemorySearchResult.strategy` union matches runtime behavior.

## Verification (as of round 2)

- `cd packages/memory && npx vitest --run --coverage`
  - 45 tests passed (up from 15 in round 1).
  - Coverage: 91.15% statements/lines, 82.26% branches, 98.86% functions (threshold 80% all met).
- `npm run check` — passed.
- `./test.sh` was not run because `docs/goal.md` explicitly forbids it.

## Follow-Up

- Replace `TencentCompatibleMemoryRuntime` internals with real `TdaiCore` calls once TencentDB-Agent-Memory publishes subpath exports for `src/core`/`src/adapters` plus declarations.
- Replace local graph summary behavior with graphify-backed `memory_pool2_graph_build/query` when graphify integration lands in this branch.
- Replace `DefaultPiHostAdapter.runLLM()` placeholder with Pi model registry/auth execution.
- Decide whether `packages/ai/src/image-models.generated.ts` formatting churn from `npm run check` should be accepted or generated upstream.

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

Commit: `fix(memory): address subagent code review findings (round 2)` (`85f6104` on `wt/memory-runtime`). Push pending — see implementation-notes §5 for credential status.
