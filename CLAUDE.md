# CLAUDE.md

This file provides guidance to Claude Code when working on **Boost-me** — a desktop shell built on top of the Pi coding-agent runtime.

## Project Overview

Boost-me is a self-extensible AGENT built on Pi. This repository is a fork of
the upstream `pi-monorepo` (earendil-works/pi-mono) with Boost-me-specific
additions living under `packages/app/`. The upstream packages
(`packages/ai`, `packages/agent`, `packages/coding-agent`, `packages/tui`) are
the consumed Pi runtime — **treat them as vendored code, do not modify them
from a Boost-me worktree.**

Worktree branches in this repo: `wt/app-shell` (Electron desktop shell),
`wt/gateway`, `wt/memory`, `wt/cron` (planned). Always work in a worktree
branch, never on `main`.

> **Do not edit `AGENTS.md`** — it is an upstream-pinned contributor ruleset;
> any local change would conflict on the next rebase. Put Boost-me rules here
> in `CLAUDE.md` instead.

## Critical Rules

### 1. Code Organization

- Many small files over few large files
- High cohesion, low coupling
- 200-400 lines typical, 800 max per file
- Organize by feature/domain, not by type

### 2. Code Style

- No emojis in code, comments, or documentation
- Immutability always - never mutate objects or arrays
- No `console.log` in production code
- Proper error handling with try/catch
- Input validation with Zod or similar

### 3. Testing

- TDD: Write tests first
- 80% minimum coverage (verified with `vitest --coverage`)
- Unit tests for utilities
- Integration tests for IPC handlers
- Component tests with `@testing-library/react` + happy-dom (renderer) or node (main)

### 4. Security

- No hardcoded secrets
- Environment variables for sensitive data
- Validate all user inputs
- Parameterized queries only
- **Electron baseline (app-shell)**: every `BrowserWindow.webPreferences` MUST
  set `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
  Expose APIs to the renderer only through `contextBridge.exposeInMainWorld` in
  the preload. **Do not use `require()` from ESM main-process code** — use
  top-level `import` from `electron`.

### 5. Concurrent operations

- Any code that mutates `PiSdkClient.activeId` / `activeSession` must go
  through the `opChain` promise (see `src/main/pi-client.ts`). Skipping it
  reintroduces a race the subagent review caught and fixed.

## Key Patterns

- **IPC envelope**: every handler returns `ApiResult<T> = {ok: true, data} | {ok: false, error}`.
  The renderer never sees raw throws. See `src/shared/api.ts`.
- **opChain serialization**: `PiSdkClient.openSession` chains all opens through a
  single `opChain` promise to prevent concurrent calls from clobbering each
  other's `activeId` / `activeSession`.
- **Chat reducer**: pure `chatReducer` in `src/shared/message-reducer.ts` is the
  single source of truth for the renderer's chat state.

## Environment Variables

| Var | Purpose | Default |
|-----|---------|---------|
| `BOOST_ME_CWD` | CWD passed to Pi SDK for session storage | `process.cwd()` |

Pi manages its own auth via `~/.pi/agent/auth.json`; see
`packages/coding-agent/docs/sdk.md` and `examples/sdk/09-api-keys-and-oauth.ts`.

## Testing Strategy

```bash
cd packages/app/electron-app
npx vitest --run                      # 87 tests
npx vitest --run --coverage           # + v8 coverage report
npx vitest --run test/main/pi-client.test.ts   # one suite

# Type-check (three independent tsconfigs)
npx tsc -p tsconfig.main.json --noEmit
npx tsc -p tsconfig.preload.json --noEmit
npx tsc -p tsconfig.renderer.json --noEmit
```

- Renderer tests **must** use the `// @vitest-environment happy-dom` pragma.
- Tests that need a fake `window.api` should **mutate** the existing
  `globalThis.window` in place (`window.api = …`), never replace the whole
  object — replacing breaks happy-dom's `document` reference and `waitFor`
  fails with "container is undefined".

## Dependencies

For Boost-me-specific deps, install only into the app subpackage:

```bash
npm install --ignore-scripts --no-save <deps> --prefix packages/app/electron-app
```

Do not run root `npm install` from a worktree (see `AGENTS.md` "Multiple pi
sessions" rule).

## Deep-dive docs

- [`docs/goal.md`](docs/goal.md) — current development goal + acceptance criteria
- [`docs/implementation-notes.html`](docs/implementation-notes.html) — per-requirement journal
- [`docs/handoff/`](docs/handoff/) — session handoff docs (read first when resuming)
- [`docs/spec/`](docs/spec/) — design specs
- [`docs/goal存档/`](docs/goal存档/) — completed / archived goals
- `packages/coding-agent/docs/sdk.md` — Pi SDK reference
- `packages/coding-agent/examples/sdk/` — 13 worked SDK examples (start at `01-minimal.ts`)
