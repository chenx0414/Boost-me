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

- `packages/memory` is a Pi package (`pi.extensions`) exposing `memory_search`, `memory_remember`, L0 import/list/get/remove wrappers, L1 wrappers, and L2 graph status. Tool params are validated via `typebox/value`; handlers return `isError: true` on bad input rather than throwing.
- Runtime config uses `BOOSTME_MEMORY_*` environment variables and stores local compatibility data under `~/.pi/agent/memory` by default.
- `BOOSTME_MEMORY_BACKEND=tencent` selects the Tencent-compatible runtime boundary; the local compatibility backend remains active until `@tencentdb-agent-memory/memory-tencentdb` exports host-neutral `TdaiCore` subpaths. The Tencent runtime overrides `search` / `verify` to surface `strategy: "tencent"` plus a fallback warning.
- `importFile` is workspace-bounded (rejects paths outside `context.workspaceDir`) and capped at 1 MiB; the local store throws `MemoryStoreCorruptedError` on a corrupt JSON file instead of silently overwriting it.

