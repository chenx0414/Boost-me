# 2026-06-16 Memory Runtime Handoff

## Current State

- Added `packages/memory` as `@earendil-works/pi-memory`.
- The package declares a Pi package manifest with `pi.extensions: ["./dist/extension/register.js"]`.
- Root `npm run build` now includes `packages/memory`.
- The extension registers memory tools and lifecycle hooks:
  - `before_agent_start`: injects L0-L3 guidance and recalled memory context.
  - `agent_end`: captures completed Pi turns into L0.
  - `session_shutdown`: closes the runtime.
- The extension exposes 22 `memory_*` tools covering L0/L1/L2/L3, verification, user facts, and skill crystallization.
- The `boostme-memory` CLI exposes 20 operational subcommands for init/verify/search/import/list/get/rm/pool/persona/graph flows.
- The runtime stores local compatibility data in `BOOSTME_MEMORY_DIR` or `~/.pi/agent/memory`.

## TencentDB-Agent-Memory Boundary

`@tencentdb-agent-memory/memory-tencentdb@0.3.6` is pinned as a direct dependency. Its published package currently exports only the OpenClaw plugin entrypoint, while the reusable `TdaiCore`/`HostAdapter` APIs exist only in source. `packages/memory/src/core/tencent-runtime.ts` keeps a Tencent-compatible boundary and falls back to the local L0-L3 store until upstream exports host-neutral subpaths and declarations.

## Verification

- `npm --prefix packages/memory test`
  - 15 tests passed.
  - Coverage: 95.37% statements/lines, 81.87% branches, 94.02% functions.
- `npm run check`
  - Passed.
- `./test.sh` was not run because `docs/goal.md` explicitly forbids it.

## Follow-Up

- Replace `TencentCompatibleMemoryRuntime` internals with real `TdaiCore` calls once TencentDB-Agent-Memory publishes subpath exports for `src/core`/`src/adapters` plus declarations.
- Replace local graph summary behavior with graphify-backed `memory_pool2_graph_build/query` when graphify integration lands in this branch.
- Replace `DefaultPiHostAdapter.runLLM()` placeholder with Pi model registry/auth execution.
- Decide whether `packages/ai/src/image-models.generated.ts` formatting churn from `npm run check` should be accepted or generated upstream.
