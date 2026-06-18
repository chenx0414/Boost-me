# Vendor Rebase Procedure (TdaiCore 0.3.x → 0.3.x+1)

> **Audience:** Boost-me maintainer performing a vendor rebase when upstream `@tencentdb-agent-memory/memory-tencentdb` releases a new version.

> **Goal:** Automated / semi-automated rebase of `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked VENDORED + `// @ts-nocheck` + ignored by biome / `check-ts-relative-imports`) from upstream source.

## 0. When to rebase

- Upstream releases a new version on npm (currently tracking `0.3.6`)
- A new vendored file appears upstream that Boost-me needs (e.g. new L0/L1/L2/L3 method)
- A bugfix in vendored code (security / correctness)

Do NOT rebase for cosmetic upstream changes that don't affect Boost-me's host-neutral usage. TdaiCore's exported surface is limited; many upstream files are unused.

## 1. Pre-flight

1. Confirm upstream source is available locally:
   ```bash
   ls /Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main
   git -C /Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main log --oneline -5
   ```

2. Confirm `packages/memory/src/tencent/VENDORED_FROM` matches the current vendor:
   ```
   @tencentdb-agent-memory/memory-tencentdb@0.3.6
   Source: /Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main/src
   ```

3. Confirm `package.json` has the same version pinned:
   ```bash
   grep "memory-tencentdb" packages/memory/package.json package.json package-lock.json
   ```

4. Run baseline checks on the current state (record for comparison after rebase):
   ```bash
   cd packages/memory && npx vitest --run --coverage
   ```

## 2. Automated rebase

`scripts/vendor-rebase.mjs` walks the vendored tree and upstream source, diffs file-by-file, and applies the VENDORED header on any new/updated content.

### 2.1 Dry-run

```bash
node scripts/vendor-rebase.mjs --upstream /Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main --version 0.3.7 --dry-run
```

Output looks like:
```
+ offload/pipelines/l2-mermaid.ts  (would add)
M utils/clean-context-runner.ts  (would modify)
- legacy/deprecated-feature.ts  (manual review required; not auto-deleted)

=== Summary ===
Added:     50
Modified:  4
Removed:   0  (review manually)
Unchanged: 50
```

Review the diff. Pay attention to:

- **`Modified` files**: did the upstream change break any of Pi's assumptions? (e.g. changed `Context` field names, changed `LLMRunner` interface)
- **`Added` files**: are they under `core/`, `utils/`, `config.ts`, `adapters/standalone/`, `adapters/openclaw/`, etc? If yes and they're host-neutral, vendoring is safe. If they import from `openclaw/plugin-sdk/*` or other host-specific paths, they need an `openclaw-stub` shim.
- **`Removed` files**: the script does NOT auto-delete vendored files that no longer exist upstream. Manual review required.

### 2.2 Apply

```bash
node scripts/vendor-rebase.mjs --upstream /Users/macmini/workspace/Boost-me依赖/TencentDB-Agent-Memory-main --version 0.3.7
```

The script:
- Copies all added/modified files into `packages/memory/src/tencent/`
- Applies the `// @ts-nocheck` + `// VENDORED FROM ... — DO NOT EDIT` header
- Updates `packages/memory/src/tencent/VENDORED_FROM` with the new version
- Does NOT touch `openclaw-stub.ts` (it's a local patch, not vendored)
- Does NOT delete removed files

### 2.3 Update biome / ts-imports ignore

When the rebase adds new files (typically 50+ in a major bump), update:

- `biome.json` `files.includes` → add `!packages/memory/src/tencent/<new-subdir>` if not already covered
- `scripts/check-ts-relative-imports.mjs` `ignoredDirectories` → add `<new-subdir>`

The current ignore list is `["tencent"]` (recursive) so the entire vendored tree is ignored; new subdirs are automatically covered. But verify:

```bash
node scripts/check-ts-relative-imports.mjs
```

## 3. Verification

### 3.1 Type-check

```bash
cd /Users/macmini/workspace/Boost-me
npm run check
```

Vendored code is `// @ts-nocheck`'d so tsc errors are limited to Pi-side glue (`src/pi/`, `src/runtime/`, `src/tools/`, etc). Look for:

- Imports that no longer resolve (`from "../tencent/core/x.ts"` where `x.ts` was renamed upstream)
- Type signature changes in `LLMRunner` / `HostAdapter` / `MemoryRecord` that need Pi-side adaptation
- `openclaw-stub.ts` references that need to be added/removed

### 3.2 Test

```bash
cd packages/memory && npx vitest --run --coverage
```

Coverage should remain ≥ 80% (or higher). If it drops, the rebase likely changed vendored file structure and the exclude glob needs updating.

### 3.3 Runtime smoke

```bash
cd packages/memory && npx tsgo  # builds dist/ via tsgo
node --experimental-strip-types packages/memory/src/cli/index.ts verify
```

Should print JSON with `ok: true` (or similar — see `verify` subcommand).

## 4. Commit

```bash
git add packages/memory/src/tencent/ packages/memory/VENDORED_FROM
git commit -m "chore(memory): rebase vendored TdaiCore to v0.3.7"
```

If the rebase required Pi-side glue updates (e.g. `openclaw-stub.ts` change, new type adaptation), commit those separately:

```bash
git add packages/memory/src/pi/ packages/memory/src/runtime/
git commit -m "feat(memory): adapt Pi glue to TdaiCore 0.3.7 changes"
```

## 5. Common issues

### 5.1 `openclaw/plugin-sdk/*` import missing

Upstream may add a new vendored file that imports from `openclaw/plugin-sdk/core` (or similar). The vendor rebase script preserves the import verbatim, so tsc / runtime will fail.

**Fix:** create a stub in `packages/memory/src/tencent/openclaw-stub.ts` (or add an export to the existing one) and rewrite the import in the new file to point to the stub. Document the change in commit message.

### 5.2 `// @ts-nocheck` header is missing after rebase

If you see TS errors flooding the build, the header is missing. The `applyHeader()` function in `vendor-rebase.mjs` should handle this — verify by checking the first 2 lines of any modified file.

### 5.3 Biome / ts-imports suddenly flags vendored files

The vendored directory should be in the ignore list. If upstream added a new top-level subdir, the recursive `["tencent"]` ignore should still cover it. If not, update `biome.json` and `check-ts-relative-imports.mjs`.

### 5.4 Package.json lockfile conflict

If upstream `memory-tencentdb` added transitive deps (e.g. new `ai-sdk` provider), `npm install` will rewrite `package-lock.json`. This is normal; commit the lockfile changes alongside the rebase.

## 6. Future improvements

- [ ] Capture upstream `CHANGELOG.md` breaking changes and suggest Pi-side adaptations
- [ ] Add unit test that vendors still produce identical AST (modulo header) to upstream — guards against accidental local edits
- [ ] Auto-detect new `openclaw/*` imports and prompt for stub creation
- [ ] Run the script in CI on a cron against upstream main branch (catch upstream changes early)
