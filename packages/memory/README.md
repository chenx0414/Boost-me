# @earendil-works/pi-memory

Boost-me native memory package for Pi, backed by the host-neutral `TdaiCore` vendored from `@tencentdb-agent-memory/memory-tencentdb@0.3.6`.

> **Status (2026-06-16)**: The vendored TdaiCore + Pi-side adapter glue (`PiHostAdapter`, `PiLLMRunner`, `FakeLLMRunner`, `toTdaiConfig`) is in place. The previous round-2 local JSONL backend (`LocalMemoryRuntime`, `LocalMemoryStore`, `TencentCompatibleMemoryRuntime`) is still wired in `extension/register.ts` and `cli/index.ts`; the TdaiCore-backed rewrite is Phase 4+ per `docs/spec/2026-06-16-boost-me-memory-tdai-vendor-plan.md`. The current 22-tool / 20-CLI surface is round-2; the spec target is 17 tools / 20 CLI aligned to TdaiCore real APIs.

## Architecture

```
src/
├── tencent/         # Vendored TdaiCore + standalone adapter + pipeline utils
│   ├── core/         (tdai-core, types, store, hooks, record, scene, persona, ...)
│   ├── adapters/standalone/
│   ├── utils/        (pipeline-factory, checkpoint, manifest, ...)
│   ├── openclaw-stub.ts
│   └── config.ts
├── pi/              # Pi-side adapter glue (new in Phase 3)
│   ├── host-adapter.ts    # PiHostAdapter implements TdaiCore.HostAdapter
│   ├── llm-runner.ts      # PiLLMRunner + PiLLMRunnerFactory (raw fetch)
│   └── fake-llm-runner.ts # FakeLLMRunner + Factory (test-only)
├── core/            # Round-2 legacy (to be deleted in Phase 8)
│   ├── local-store.ts
│   ├── local-runtime.ts
│   ├── pi-host-adapter.ts  (legacy DefaultPiHostAdapter)
│   ├── session-mapper.ts
│   ├── runtime-factory.ts
│   └── tencent-runtime.ts
├── extension/register.ts   # Round-2 Pi extension
├── tools/definitions.ts    # Round-2 22-tool surface
├── cli/index.ts            # Round-2 20-CLI surface
├── config.ts               # BoostMemoryConfig + toTdaiConfig() (new in Phase 2)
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

`boostme-memory <command> [args]` — round-2 20 subcommands. See `CHANGELOG.md` for the spec target (17-tool / 20-CLI aligned to TdaiCore real APIs in Phase 4+).

## Hardening history

- **Round 2 (2026-06-16)**: closed path traversal in `importFile` / skill I/O, silent data-loss on corrupt store JSON, `getRuntime` race, schema/CLI mismatches. See `CHANGELOG.md` Fixed section + `docs/d-reports/2026-06-16-memory-runtime-review.html`.
- **Phase 1-3 (2026-06-16)**: vendored TdaiCore + added Pi-side adapter glue. See `docs/implementation-notes.html` §Phase 1-3.
