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

### Changed

- `vitest.config.ts` excludes `src/tencent/**` from coverage reporting (vendored 19k lines are exercised through the TdaiCoreRuntime layer in Phase 4+, not yet wired).
- `biome.json` adds `!packages/memory/src/tencent` to skip biome on vendored files (preserves upstream formatting verbatim).
- `scripts/check-ts-relative-imports.mjs` adds `tencent` to `ignoredDirectories` to allow vendored code's relative `.js` imports.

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
- `tools/definitions.ts` `tool()` helper now runs `Value.Check` on every call; invalid params return `isError: true` with the first validation error instead of throwing on `params.query.trim()`. `searchSchema` now accepts the `L1` / `L2` literal scopes exposed by `MemorySearchScope`.
- `cli/index.ts` now routes through `DefaultMemoryRuntimeFactory` (so `BOOSTME_MEMORY_BACKEND=tencent` is honored), exposes a `help` subcommand, and caps `readLimit` at 100.
- Biome `useLiteralKeys` lint info in `FakeLLMRunner.run()`: use `.default` instead of `["default"]` for object access on the taskId map fallback.

### Removed

