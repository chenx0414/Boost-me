# CLAUDE.md

This repository is a Pi monorepo with a Boost-me memory package. Follow `AGENTS.md` for authoritative development rules.

## Package Map

- `packages/ai`: provider/model facade.
- `packages/agent`: core agent runtime.
- `packages/coding-agent`: CLI, sessions, extensions, packages, TUI integration.
- `packages/memory`: Boost-me native L0-L3 memory package and Pi extension.
- `packages/tui`: terminal UI primitives.

## Commands

- Install/update dependencies with `npm install --ignore-scripts`.
- After code changes, run `npm run check`.
- Do not run `npm run build`, `npm test`, or `./test.sh` unless the user asks.
- For package-scoped tests, run the specific package command or a specific Vitest file from that package.

## Memory Package Notes

- `packages/memory` is a Pi package (`pi.extensions`) that **vendors the host-neutral TdaiCore** from `@tencentdb-agent-memory/memory-tencentdb@0.3.6` into `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED + `biome`/`ts-imports` ignored — DO NOT EDIT). The Pi-side adapter glue lives at `src/pi/` (PiHostAdapter implements TdaiCore.HostAdapter; PiLLMRunnerFactory + PiLLMRunner implement TdaiCore.LLMRunner). Rebase procedure in `src/tencent/README.md`.
- The TdaiCore is host-neutral; the upstream `HostAdapter.hostType` union is `"openclaw" | "hermes" | "standalone"` (no "pi" option). Pi uses `"standalone"` and sets `RuntimeContext.platform="pi"` for Pi-specific behavior.
- Tool params are validated via `typebox/value`; handlers return `isError: true` on bad input rather than throwing.
- Runtime config: `BOOSTME_MEMORY_*` env vars translate to `MemoryTdaiConfig` via `toTdaiConfig()`; data defaults to `~/.pi/agent/memory`. Full env → field mapping in `packages/memory/README.md` §Configuration.
- `BOOSTME_MEMORY_BACKEND=tencent` is accepted for forward compatibility (recorded in `verify()`) but the actual store is local sqlite per spec A5; real VDB upload is a follow-up. `PiLLMRunner.enableTools=true` is a stub returning empty string (spec A1); use `FakeLLMRunnerFactory` in tests to inject canned LLM responses.
- `importFile` enforces workspace boundary (rejects paths outside `context.workspaceDir`) and caps imports at 1 MiB. Skill I/O enforces `[A-Za-z0-9._-]+` name whitelist.

