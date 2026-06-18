# @earendil-works/pi-memory

Boost-me native memory package for Pi, backed by the host-neutral `TdaiCore` vendored from `@tencentdb-agent-memory/memory-tencentdb@0.3.6`.

> **Status (2026-06-17, post-Phase 9-10)**: Single TdaiCore runtime per session. 23-tool surface (17 independent + 5 dynamic-dispatch + `memory_verify`). 17-subcommand CLI. v1 `LocalMemoryRuntime` / `LocalMemoryStore` / `DefaultPiHostAdapter` / `runtime-factory` all deleted. `PiLLMRunner` now routes through `packages/ai` `getModel()` + `completeSimple()` (eliminates spec §4.2 A2 deviation). See `CHANGELOG.md` for the full Phase 9-10 entry and `docs/spec/2026-06-17-memory-cutover-design.md` for the design rationale.

## Architecture

```
src/
├── tencent/         # Vendored TdaiCore (Phase 1, ~19k lines, ignored by biome/tsgo)
├── pi/              # Pi-side adapter glue (Phase 3)
│   ├── host-adapter.ts    # PiHostAdapter implements TdaiCore.HostAdapter
│   ├── llm-runner.ts      # PiLLMRunner + PiLLMRunnerFactory (packages/ai facade)
│   └── fake-llm-runner.ts # FakeLLMRunner + Factory (test-only)
├── runtime/
│   └── tdai-core-runtime.ts  # TdaiCoreRuntime — single entry point (17 methods)
├── tools/
│   └── definitions.ts       # 23-tool surface (17 + 5 dynamic + verify)
├── extension/register.ts    # Single TdaiCore runtime bridge
├── cli/
│   ├── index.ts             # 17-subcommand bin entry
│   └── commands.ts          # handleCommand() pure dispatcher (testable)
├── config.ts                 # BoostMemoryConfig + toTdaiConfig() + loadPiLLMConfig()
├── types.ts                  # Pi-facing types + TdaiCoreRuntimeLike interface
├── errors.ts
├── hash.ts
├── id.ts
└── index.ts
```

The TdaiCore is **vendored** (not imported from npm) because `@tencentdb-agent-memory/memory-tencentdb@0.3.6` does not expose the host-neutral `TdaiCore` / `HostAdapter` / `LLMRunner` subpaths in its package `exports` field. See `src/tencent/README.md` for the rebase procedure.

## Configuration

Env-driven via `BOOSTME_MEMORY_*`:

| Variable | Maps to | Default |
|---|---|---|
| `BOOSTME_MEMORY_DIR` | `dataDir` | `~/.pi/agent/memory` |
| `BOOSTME_MEMORY_USER_ID` | `RuntimeContext.userId` | `default_user` |
| `BOOSTME_MEMORY_BACKEND` | (recorded; runtime uses sqlite regardless per spec A5) | `local` |
| `BOOSTME_MEMORY_RECALL_LIMIT` | `recall.maxResults` | `5` |
| `BOOSTME_MEMORY_MAX_CONTEXT_CHARS` | `recall.maxTotalRecallChars` | `4000` |
| `BOOSTME_MEMORY_LLM_PROVIDER` | `PiLLMRunner.provider` (passed to `getModel()`) | `openai` |
| `BOOSTME_MEMORY_LLM_MODEL` | `PiLLMRunner.modelId` (passed to `getModel()`) | `gpt-4o-mini` |
| `BOOSTME_MEMORY_LLM_API_KEY` | `PiLLMRunner.apiKey` (override; falls back to `packages/ai` env) | — |
| `BOOSTME_MEMORY_LLM_MAX_TOKENS` | `PiLLMRunner.maxTokens` | `2048` |
| `BOOSTME_MEMORY_LLM_TIMEOUT_MS` | `PiLLMRunner.timeoutMs` | `120000` |
| `BOOSTME_MEMORY_EMBEDDING_PROVIDER` | `embedding.provider` | `none` |
| `BOOSTME_MEMORY_EMBEDDING_MODEL` | `embedding.model` | — |
| `BOOSTME_MEMORY_EMBEDDING_DIM` | `embedding.dimensions` | `0` (disabled) |

## Tools (23)

The Pi extension registers 23 `memory_*` tools, all backed by TdaiCore. Of these, 17 are independent tool calls and 5 are dynamic-dispatch wrappers (counted in the 23).

### 17 independent tools

| Tool | Layer | Purpose |
|------|-------|---------|
| `memory_search` | L1/L2/L3 | Recall by query (vector + keyword hybrid) |
| `memory_search_conversations` | L0 | Search raw conversation logs |
| `memory_remember` | L1 | Capture an L1 atom |
| `memory_user_fact` | L3 | Capture a persona fact |
| `memory_skill_crystallize` | L2 | Write a skill file under `dataDir/skills/` |
| `memory_import_file` | L0 | Import a workspace-bounded file (1 MiB cap) |
| `memory_import_text` | L0 | Import raw text into L0 |
| `memory_list_l0` / `memory_get_l0` / `memory_remove_l0` | L0 | CRUD on L0 records |
| `memory_list_l1` / `memory_get_l1` / `memory_remove_l1` | L1 | CRUD on L1 atoms |
| `memory_build_l2` | L2 | Trigger L2 scene aggregation |
| `memory_search_l2` | L2 | Search scene blocks |
| `memory_status_l2` | L2 | Scene count + last build time |
| `memory_list_recent` | L0..L3 | Recent records across all layers |
| `memory_verify` | runtime | Health check |

### 5 dynamic-dispatch tools

| Tool | Routes by |
|------|-----------|
| `memory_list` | `layer` param (L0/L1/L2/L3) |
| `memory_get` | `id` prefix (`l0_` / `l1_` / `l2_` / `l3_` / `raw_` / `kn_`) |
| `memory_remove` | `id` prefix (same as `memory_get`) |
| `memory_stats` | none (returns counts for all layers) |
| `memory_get_persona` | none (lists all L3 records) |

## CLI (17 subcommands)

`boostme-memory <command> [args]` — see `boostme-memory help`:

```
init                Print configured data dir
verify              Verify TdaiCore runtime health
search <query>      Search L1/L2/L3 memories
remember <content>  Capture an L1 atom
user-fact <content> Capture an L3 persona fact
skill-crystallize <name> <content>
                    Write an L2 skill
import <filePath>   Import a file (workspace-bounded) into L0
import-text <content>
                    Import raw text into L0
recent [limit]      List recent records (limit <= 100)
list [L0|L1|L2|L3]  List records (optionally filtered)
get <id>            Fetch a record by id (id-prefix dispatch)
rm <id>             Remove a record by id (id-prefix dispatch)
build-l2            Trigger L2 scene block aggregation
search-l2 <query>   Search L2 scene blocks
status-l2           Show L2 status
stats               Show L0/L1/L2/L3 record counts
persona-get         List L3 persona records
help                Show this message
```

## Hardening history

- **Round 2 (2026-06-16)**: closed path traversal in `importFile` / skill I/O, silent data-loss on corrupt store JSON, `getRuntime` race, schema/CLI mismatches. See `CHANGELOG.md` Fixed section + `docs/d-reports/2026-06-16-memory-runtime-review.html`.
- **Phase 1-8 (2026-06-16)**: vendored TdaiCore (19k lines into `src/tencent/`) + added Pi-side adapter glue (`PiHostAdapter`, `PiLLMRunner` raw-fetch, `FakeLLMRunner`, `toTdaiConfig`) + `TdaiCoreRuntime` unified entry point + dual-runtime Pi extension bridge + 5 additive `memory_tdai_*` tools + `tdai-verify` CLI subcommand + deleted the round-2 `TencentCompatibleMemoryRuntime` fake shim. See `docs/implementation-notes.html` §Phase 1-8 and `docs/d-reports/2026-06-16-memory-runtime-review.html` Round 4.
- **Phase 9-10 (2026-06-17)**: 22 → 17 tool cutover (atomic; single TdaiCore runtime; v1 22 tools / 20 CLI subcommands / `LocalMemoryRuntime` / `LocalMemoryStore` / `DefaultPiHostAdapter` / `runtime-factory` / `tdai-definitions` / 4 v1 test files all deleted); `PiLLMRunner` raw fetch → `packages/ai` `getModel()` + `completeSimple()` (resolves spec §4.2 A2 deviation). See `CHANGELOG.md` Phase 9-10 entry, `docs/spec/2026-06-17-memory-cutover-design.md`, `docs/implementation-notes.html` §Phase 9-10, `docs/d-reports/2026-06-17-memory-runtime-review.html` (Round 5).
- **Phase 11 (2026-06-17)**: `PiLLMRunner.enableTools=true` tool-call loop implemented (resolves spec A1 follow-up). 3 sandboxed file tools (`read_file` / `write_to_file` / `replace_in_file`) exposed to LLM; max 20 iterations; `params.workspaceDir` enforces sandbox boundary. Also fixed `Context.system` → `Context.systemPrompt` field name bug. See `docs/spec/2026-06-17-pi-llm-tool-call-design.md`, `docs/d-reports/2026-06-17-pi-llm-tool-call.html` (Round 6).