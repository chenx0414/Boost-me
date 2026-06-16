# @earendil-works/pi-memory

Boost-me native memory package for Pi, backed by the host-neutral `TdaiCore` vendored from `@tencentdb-agent-memory/memory-tencentdb@0.3.6`.

> **Status (2026-06-16, post-Phase 8)**: The vendored TdaiCore + Pi-side adapter glue + TdaiCoreRuntime + dual-runtime Pi extension + 5 `memory_tdai_*` tools + `tdai-verify` CLI subcommand are in place. The round-2 v1 surface (22 tools, 20 CLI subcommands, `LocalMemoryRuntime`) remains active in parallel with the TdaiCore integration; full 22 -> 17 tool cutover and v1 deletion are deferred to a follow-up release per `docs/spec/2026-06-16-boost-me-memory-tdai-vendor-plan.md`.

## Architecture

```
src/
├── tencent/         # Vendored TdaiCore (Phase 1, ~19k lines, ignored by biome/tsgo)
├── pi/              # Pi-side adapter glue (Phase 3)
│   ├── host-adapter.ts    # PiHostAdapter implements TdaiCore.HostAdapter
│   ├── llm-runner.ts      # PiLLMRunner + PiLLMRunnerFactory (raw fetch)
│   └── fake-llm-runner.ts # FakeLLMRunner + Factory (test-only)
├── runtime/         # TdaiCoreRuntime (Phase 4 unified entry point)
├── tools/
│   ├── definitions.ts      # v1 22-tool surface (round-2; source of truth until Phase 8 cleanup)
│   └── tdai-definitions.ts # 5 memory_tdai_* tools (Phase 6 additive)
├── extension/register.ts   # Phase 5 dual-runtime bridge (v1 + TdaiCore)
├── cli/index.ts            # v1 20-subcommand surface + tdai-verify (Phase 7)
├── config.ts               # BoostMemoryConfig + toTdaiConfig() (Phase 2)
├── types.ts
└── index.ts
```

The TdaiCore is **vendored** (not imported from npm) because `@tencentdb-agent-memory/memory-tencentdb@0.3.6` does not expose the host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` subpaths in its package `exports` field. See `src/tencent/README.md` for the rebase procedure.

## Configuration

Env-driven via `BOOSTME_MEMORY_*`:

| Variable | Maps to | Default |
|---|---|---|
| `BOOSTME_MEMORY_DATA_DIR` | `dataDir` | `~/.pi/agent/memory` |
| `BOOSTME_MEMORY_USER_ID` | `RuntimeContext.userId` | `default_user` |
| `BOOSTME_MEMORY_BACKEND` | (recorded; runtime uses sqlite regardless per spec A5) | `local` |
| `BOOSTME_MEMORY_RECALL_LIMIT` | `recall.maxResults` | `5` |
| `BOOSTME_MEMORY_MAX_CONTEXT_CHARS` | `recall.maxTotalRecallChars` | `4000` |
| `BOOSTME_MEMORY_LLM_BASE_URL` | enables `llm.enabled` + `baseUrl` | unset → LLM stub |
| `BOOSTME_MEMORY_LLM_API_KEY` | `llm.apiKey` | — |
| `BOOSTME_MEMORY_LLM_MODEL` | `llm.model` | — |
| `BOOSTME_MEMORY_EMBEDDING_PROVIDER` | `embedding.provider` | `none` |
| `BOOSTME_MEMORY_EMBEDDING_MODEL` | `embedding.model` | — |
| `BOOSTME_MEMORY_EMBEDDING_DIM` | `embedding.dimensions` | `0` (disabled) |

## CLI

`boostme-memory <command> [args]` — round-2 20 subcommands + Phase 7's `tdai-verify` (smoke test for the TdaiCore integration). The v1 20-subcommand surface remains the source of truth; the full 20-subcommand cutover to TdaiCore API is deferred to a follow-up release that follows the Phase 6 17-tool TdaiCore cutover. See `CHANGELOG.md` for the full history.

## Hardening history

- **Round 2 (2026-06-16)**: closed path traversal in `importFile` / skill I/O, silent data-loss on corrupt store JSON, `getRuntime` race, schema/CLI mismatches. See `CHANGELOG.md` Fixed section + `docs/d-reports/2026-06-16-memory-runtime-review.html`.
- **Phase 1-3 (2026-06-16)**: vendored TdaiCore (19k lines into `src/tencent/`) + added Pi-side adapter glue (`PiHostAdapter`, `PiLLMRunner`, `FakeLLMRunner`, `toTdaiConfig`). See `docs/implementation-notes.html` §Phase 1-3.
- **Phase 4-8 (2026-06-16)**: added `TdaiCoreRuntime` (unified entry point) + wired the Pi extension as a dual-runtime bridge (v1 LocalMemoryRuntime + new TdaiCoreRuntime run in parallel) + added 5 additive `memory_tdai_*` tools + `tdai-verify` CLI subcommand + deleted the round-2 `TencentCompatibleMemoryRuntime` fake shim. See `docs/implementation-notes.html` §Phase 4-8 and `docs/d-reports/2026-06-16-memory-runtime-review.html` Round 4.
