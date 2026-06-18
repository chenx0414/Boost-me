# Changelog

## [Unreleased]

### Breaking Changes

### Added

- Added the initial `@earendil-works/pi-memory` package with Boost-me native L0-L3 memory tools, Pi extension hooks, `boostme-memory` CLI, and TencentDB-Agent-Memory compatibility boundary.
- **Vendored upstream TdaiCore**: copied the host-neutral parts of `@tencentdb-agent-memory/memory-tencentdb@0.3.6` (54 .ts files, ~19k lines) into `packages/memory/src/tencent/`. Replaces the round-2 local JSONL compatibility backend with the real TdaiCore (L0 capture, L1 extraction, L2 scene blocks, L3 persona sync). Each vendored file is prefixed with `// @ts-nocheck` and marked `VENDORED FROM ... — DO NOT EDIT`; rebase procedure in `src/tencent/README.md`.
- **PiHostAdapter** (`src/pi/host-adapter.ts`): implements `TdaiCore.HostAdapter` for the Pi runtime. `hostType: "standalone"` (the upstream literal union is `"openclaw" | "hermes" | "standalone"`); `RuntimeContext.platform: "pi"` for Pi-specific behavior. Skill I/O path-traversal protection from round 2 preserved.
- **PiLLMRunner** + **PiLLMRunnerFactory** (`src/pi/llm-runner.ts`): implements `TdaiCore.LLMRunner` with direct OpenAI-compatible HTTP fetch (POST /chat/completions). `enableTools=true` is a stub returning empty string + log warning (spec A1; full tool-call loop is follow-up).
- **FakeLLMRunner** + **FakeLLMRunnerFactory** (`src/pi/fake-llm-runner.ts`): test-only runners returning canned responses (single string or `taskId -> response` map).
- **`toTdaiConfig(boostCfg, env)`** in `src/config.ts`: translates Boost-me's `BOOSTME_MEMORY_*` env vars to `MemoryTdaiConfig` by overlaying on top of upstream `parseConfig({})` defaults. Returns fully-typed `MemoryTdaiConfig`. Covers recall.maxResults / maxTotalRecallChars, llm.{enabled, baseUrl, apiKey, model, maxTokens, timeoutMs}, embedding.{provider, model, dimensions, enabled, baseUrl, apiKey}; `storeBackend` is hardcoded to `"sqlite"` regardless of `BOOSTME_MEMORY_BACKEND=tencent` (real VDB upload is follow-up, spec A5).
- **TdaiCoreRuntime** (`src/runtime/tdai-core-runtime.ts`): thin Pi-friendly wrapper around the vendored TdaiCore. Exposes initialize / destroy (idempotent) / captureTurn / recall / search / searchConversations / verify. The unified entry point used by both the Pi extension (Phase 5) and the CLI's `tdai-verify` subcommand (Phase 7).
- **Pi extension wired to TdaiCoreRuntime** (`src/extension/register.ts`): the Pi extension now runs two runtimes in parallel during the transition. The v1 LocalMemoryRuntime keeps the 22-tool surface in `tools/definitions.ts` working; TdaiCoreRuntime feeds the L0->L1->L2->L3 pipeline. `before_agent_start` prefers TdaiCore recall and falls back to LocalMemoryRuntime's keyword recall when TdaiCore returns no context. `agent_end` writes to both runtimes. Both are torn down on `session_shutdown`.
- **memory_tdai_* tools** (`src/tools/tdai-definitions.ts`): 5 new TdaiCore-backed tools (`memory_tdai_search`, `memory_tdai_recall`, `memory_tdai_capture_turn`, `memory_tdai_import_file`, `memory_tdai_verify`) added additively alongside the v1 22-tool surface. Demonstrates the TdaiCore integration end-to-end; the remaining 12 tools from spec §4.4 land in follow-up.
- **`tdai-verify` CLI subcommand** (`src/cli/index.ts`): runs the TdaiCoreRuntime end-to-end (initialize + verify + destroy) and prints the verify() result as JSON. The v1 20-subcommand CLI surface remains the source of truth; this is a smoke check. Cannot be smoke-tested via `node --experimental-strip-types` because vendored code uses `.js` import specifiers that require the `tsgo` build step.

### Changed

- `vitest.config.ts` excludes `src/tencent/**` from coverage reporting (vendored 19k lines are exercised through the TdaiCoreRuntime layer, not yet wired for every file).
- `biome.json` adds `!packages/memory/src/tencent` to skip biome on vendored files (preserves upstream formatting verbatim).
- `scripts/check-ts-relative-imports.mjs` adds `tencent` to `ignoredDirectories` to allow vendored code's relative `.js` imports.
- `extension/register.ts` runs both `LocalMemoryRuntime` (for 22 v1 tools) and `TdaiCoreRuntime` (for L0->L1->L2->L3 pipeline) in parallel. The v1 surface remains the source of truth; the 5 `memory_tdai_*` tools demonstrate the TdaiCore integration.

### Fixed

- Subagent code review round 2: `LocalMemoryStore` no longer silently overwrites a corrupted store; instead it raises `MemoryStoreCorruptedError`. Per-instance write chain serializes append/remove/replace and makes `append` idempotent on duplicate ids.
- `LocalMemoryRuntime.importFile` now enforces the workspace boundary (rejects paths outside `context.workspaceDir`) and caps imports at 1 MiB to avoid loading arbitrary files via the LLM tool surface.
- `LocalMemoryRuntime.recallForPrompt` honors the caller-supplied context and tags the prepend block with the active session key; the previous implementation silently dropped the context argument.
- `LocalMemoryRuntime.captureTurn` serializes the full `messages` array into the L0 record as a `<transcript>` block instead of only the user/assistant summary.
- `LocalMemoryRuntime.buildMemoryId` mixes a 4-byte random nonce into the hash so same-millisecond same-content writes no longer collide on the same id.
- `extension/register.ts`: `getRuntime` uses an in-flight promise to prevent two concurrent `before_agent_start` events from creating two runtimes for the same session; `agent_end` clears `lastPrompt` up front and surfaces capture failures via `ctx.ui.notify`.
- `extension/register.ts`: `extractAssistantText` joins all assistant messages and accepts both string and array content shapes (previously only the last assistant turn and only the array shape).
- `pi-host-adapter` `readSkill` / `writeSkill` now validate the skill name against `[A-Za-z0-9._-]+` and refuse to resolve outside `agentDir/skills/`, closing a path traversal.
- `session-mapper` `mapSessionToMemoryKey` falls back to `sessionManager.getSessionId()` when `path.relative` throws (Windows cross-drive) or yields a `..`-prefixed or absolute path.
- `tencent-runtime` now overrides `search` and `verify` to surface `strategy: "tencent"` plus a fallback warning, so the `MemorySearchResult.strategy` union matches runtime behavior.

## [Unreleased] — PiLLMRunner tool-call loop (spec A1)

### Added

- `PiLLMRunner` now runs a real tool-call loop when `enableTools=true` (previously a stub returning empty string). The loop uses `packages/ai` `streamSimple()` event-stream API and exposes 3 sandboxed file tools: `read_file` / `write_to_file` / `replace_in_file`. Max 20 iterations (matches `StandaloneLLMRunner`). Workspace dir comes from `params.workspaceDir ?? process.cwd()`; paths that escape the workspace return `{ isError: true, content: <error JSON> }` to the LLM (which may retry or finish). Sequential tool execution (matches `StandaloneLLMRunner`).
- TdaiCore's `scene-extractor` (L2 scene aggregation) and `persona-generator` (L3 persona sync) are now able to drive LLM through Pi (they had been getting empty string back from the stub).

### Changed

- `PiLLMRunner.run()` refactored to use `streamSimple` (one-shot for `enableTools=false`, loop for `enableTools=true`). Single implementation path.
- `packages/ai` `Context.systemPrompt` field used correctly (was `Context.system` — silently ignored by `completeSimple` and would have ignored `Context.tools` too once tool-call path is in use).

### Fixed

- `Context.system` field name bug: `packages/ai` `Context` interface defines `systemPrompt?` not `system?`. Old `completeSimple` code passed `system: params.systemPrompt`; the field was silently dropped, but `Context.tools` would have been dropped too in the tool-call path. Fixed.
- `tools/definitions.ts` `tool()` helper now runs `Value.Check` on every call; invalid params return `isError: true` with the first validation error instead of throwing on `params.query.trim()`. `searchSchema` now accepts the `L1` / `L2` literal scopes exposed by `MemorySearchScope`.
- `cli/index.ts` now routes through `DefaultMemoryRuntimeFactory` (so `BOOSTME_MEMORY_BACKEND=tencent` is honored), exposes a `help` subcommand, and caps `readLimit` at 100.
- Biome `useLiteralKeys` lint info in `FakeLLMRunner.run()`: use `.default` instead of `["default"]` for object access on the taskId map fallback.

### Removed

- `packages/memory/src/core/tencent-runtime.ts`: the round-2 `TencentCompatibleMemoryRuntime` fake shim (extended `LocalMemoryRuntime` to override `verify()` / `search()` and surface `strategy: "tencent"`). Replaced by `TdaiCoreRuntime` (Phase 4). The `DefaultMemoryRuntimeFactory` no longer branches on `BOOSTME_MEMORY_BACKEND=tencent` (spec A5: both backends now go through `LocalMemoryRuntime`; the real Tencent path lives in `TdaiCoreRuntime`).


## [Unreleased] — 22→17 tool full cutover + v1 deletion + PiLLMRunner→packages/ai

### Breaking Changes

- **22 → 17 tool surface** (renamed per spec §4.4):
  - Removed: `memory_pool1_*` (6 tools), `memory_pool2_*` (7 tools), `memory_pool2_graph_*` (3 tools), `memory_persona_*` (2 tools), `memory_recent` (1 tool), `memory_tdai_*` (5 tools).
  - Added: `memory_search` / `memory_search_conversations` / `memory_remember` / `memory_user_fact` / `memory_skill_crystallize` / `memory_import_file` / `memory_import_text` / `memory_list_l0` / `memory_get_l0` / `memory_remove_l0` / `memory_list_l1` / `memory_get_l1` / `memory_remove_l1` / `memory_build_l2` / `memory_search_l2` / `memory_status_l2` / `memory_list_recent` / `memory_list` / `memory_get` / `memory_remove` / `memory_stats` / `memory_get_persona` / `memory_verify` (23 tool names; `memory_list` / `memory_get` / `memory_remove` dispatch dynamically by layer / id prefix).
- **20 → 17 CLI subcommands** (renamed per spec §4.5):
  - Removed: `pool1-import` / `pool1-import-text` / `pool1-watch` / `pool1-list` / `pool1-get` / `pool1-rm` / `pool1-stats` / `pool2-remember` / `pool2-list` / `pool2-get` / `pool2-rm` / `persona-set` / `tdai-verify`.
  - Added: `build-l2` / `search-l2` / `status-l2` / `persona-get`. New 17-subcommand table: init, verify, search, remember, user-fact, skill-crystallize, import, import-text, recent, list, get, rm, build-l2, search-l2, status-l2, stats, persona-get, help.
- **Public exports removed**: `LocalMemoryRuntime`, `DefaultPiHostAdapter`, `DefaultMemoryRuntimeFactory`, `getMemorySystemSection` are no longer exported. Use `TdaiCoreRuntime`, `PiHostAdapter`, and direct `new TdaiCoreRuntime(...)` construction.
- **`PiLLMRunnerOptions` shape changed**: now takes `provider` + `modelId` (instead of `model` + `baseUrl` + `apiKey` separately). LLM calls route through `packages/ai` `getModel()` + `completeSimple()`. Configure via `BOOSTME_MEMORY_LLM_PROVIDER` and `BOOSTME_MEMORY_LLM_MODEL` env vars (default `openai` / `gpt-4o-mini`). Optional `BOOSTME_MEMORY_LLM_API_KEY` is passed through; absent value lets `packages/ai` fall back to `getEnvApiKey(provider)`.

### Added

- `loadPiLLMConfig()` helper exported from `@earendil-works/pi-memory`. Builds `PiLLMConfig` from `BOOSTME_MEMORY_LLM_{PROVIDER,MODEL,API_KEY,MAX_TOKENS,TIMEOUT_MS}` env vars.
- New `TdaiCoreRuntimeLike` structural interface in `types.ts`. The tool layer (and tests) mock the runtime through this interface, decoupling them from the full TdaiCore class.
- `TdaiCoreRuntime` extended from 7 to 17 public methods: `remember` / `userFact` / `writeSkill` / `importText` / `importFile` / `listL0` / `getL0` / `removeL0` / `listL1` / `getL1` / `removeL1` / `getPersona` / `stats` / `searchL2` / `listRecent` / `list` / `get` / `remove` / `buildL2` / `statusL2`. The 5 dynamic-dispatch methods (`list` / `get` / `remove` / `stats` / `getPersona`) route by layer / id-prefix (l0_/l1_/l2_/l3_/raw_/kn_).
- `cli/commands.ts` extracts the 17-subcommand dispatcher into a pure function (`handleCommand(command, args, runtime)`) for testability. `cli/index.ts` is the bin entry that constructs the TdaiCoreRuntime and dispatches.

### Changed

- `extension/register.ts` is now a single-runtime bridge. The Phase 5 dual-runtime bridge (`LocalMemoryRuntime` + `TdaiCoreRuntime` running in parallel) is removed. Round-2 safety mechanisms preserved: in-flight runtime dedup, lastPrompt cleanup, `PiHostAdapter` skill I/O `[A-Za-z0-9._-]+` whitelist, `mapSessionToMemoryKey` Windows cross-drive fallback.
- `PiLLMRunner` routes LLM calls through `packages/ai` (`getModel` + `completeSimple`) instead of raw `fetch`. Eliminates the spec §4.2 A2 deviation.
- `tools/definitions.ts` rewritten to 23-tool surface (17 independent + 5 dynamic-dispatch + `memory_verify`). The 5 `memory_tdai_*` tools from Phase 6 are folded in.
- `cli/index.ts` rewritten to 17-subcommand surface; `tdai-verify` removed (its implementation is now just `verify`).

### Removed

- `src/core/local-runtime.ts` (312 lines): v1 `LocalMemoryRuntime` class.
- `src/core/local-store.ts` (158 lines): v1 `LocalMemoryStore` class with per-instance write chain.
- `src/core/pi-host-adapter.ts` (125 lines): v1 `DefaultPiHostAdapter` (interface, not TdaiCore).
- `src/core/runtime-factory.ts` (20 lines): v1 `DefaultMemoryRuntimeFactory` (which forced `backend=tencent` through `LocalMemoryRuntime` per spec A5; that escape hatch is no longer needed).
- `src/tools/tdai-definitions.ts` (209 lines): 5 `memory_tdai_*` tools folded into the 23-tool surface.
- `test/local-runtime.test.ts`, `test/local-store.test.ts`, `test/pi-host-adapter-legacy.test.ts`, `test/config-runtime.test.ts`, `test/extension-tools.test.ts`: v1 test fixtures.
