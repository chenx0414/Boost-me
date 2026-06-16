# Vendored TdaiCore

This directory contains code vendored from `@tencentdb-agent-memory/memory-tencentdb@0.3.6` (source at `/Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main/src`).

Vendored because the upstream package's `exports` field only exposes the OpenClaw plugin entrypoint, not the host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` interfaces. We need those directly to implement the Pi host adapter.

## Re-base procedure

When upstream releases a new version:

1. `cd /Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main && git fetch && git checkout vX.Y.Z`
2. For each file under `src/` that is vendored (see file list in `docs/spec/2026-06-16-boost-me-memory-tdai-core-design.md` §3.2.1):
   - `cp src/<path> packages/memory/src/tencent/<path>`
   - Manually re-apply any import path rewrites listed in Task 1.5 / 1.8
3. Run `cd packages/memory && npx vitest --run` to confirm nothing broke
4. Update the version string in `VENDORED_FROM` and `package.json` (if upstream version is bumped)
5. Commit with `chore(memory): rebase vendored TdaiCore to vX.Y.Z`
