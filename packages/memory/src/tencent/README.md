# Vendored TdaiCore

This directory contains code vendored from `@tencentdb-agent-memory/memory-tencentdb@0.3.6` (source at `/Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main/src`).

Vendored because the upstream package's `exports` field only exposes the OpenClaw plugin entrypoint, not the host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` interfaces. We need those directly to implement the Pi host adapter.

> **All files in this directory are marked `// @ts-nocheck` + VENDORED + ignored by biome / `check-ts-relative-imports`. DO NOT EDIT.** If you need a local change, create a shim in the parent `src/pi/` or `src/runtime/` directory.

## Re-base procedure

**Full procedure: see `docs/superpowers/plans/vendor-rebase.md`.**

Quick start (semi-automated):

```bash
# 1. Dry-run
node scripts/vendor-rebase.mjs --upstream /path/to/TencentDB-Agent-Memory-main --version 0.3.7 --dry-run

# 2. Apply
node scripts/vendor-rebase.mjs --upstream /path/to/TencentDB-Agent-Memory-main --version 0.3.7

# 3. Verify
cd packages/memory && npx vitest --run --coverage
npm run check

# 4. Commit
git add packages/memory/src/tencent/
git commit -m "chore(memory): rebase vendored TdaiCore to v0.3.7"
```

The script handles:
- File-by-file diff (added / modified / removed)
- VENDORED + `// @ts-nocheck` header re-application
- `VENDORED_FROM` version update
- Skips `openclaw-stub.ts` (local patch, not vendored)
- Does NOT auto-delete removed files (manual review)

## Local patches in this directory

- `openclaw-stub.ts` — minimal stub for `openclaw/plugin-sdk/core` import (only `utils/clean-context-runner.ts` upstream uses this). Import path in vendored file is rewritten to `./openclaw-stub.js`. Re-apply manually after rebase if upstream touches this file.
