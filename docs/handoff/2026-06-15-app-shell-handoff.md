# Handoff: app-shell (wt/app-shell) — 2026-06-15

> **To the next session:** read this first, then `docs/implementation-notes.html` § Part I
> (decisions/deviations/tradeoffs/issues/backlog) and § Part II § 1 (delivered requirement).
> The 80% coverage, subagent review, push, **and a smoke-tested launch on macOS** are
> all done. The next requirement can build on top of the running app shell.

## What was just shipped

A complete Electron + React desktop app shell that talks to the Pi coding-agent
runtime **over an RPC subprocess** (no in-process import of the ESM-only SDK).
See commits `853b850` (initial), `c2f1a27` (RPC switch), `6d4b4eb` (sessionId
reconciliation) on `origin/wt/app-shell`. `docs/implementation-notes.html`
holds the full design journal.

**Headline numbers (final `npx vitest --run --coverage`):**

- 83 tests pass / 0 skip
- v8 coverage: 83.42% statement, 89.85% function, 75.47% branch
- Three independent `tsc --noEmit` projects all clean (node / preload / web)
- 14 subagent review findings (4 Critical + 5 High + 5 Medium) — all fixed
- 2 follow-up unit tests added for the sessionId reconciliation fix
- Electron window confirmed launching on macOS; main + GPU + renderer
  processes alive, no stderr errors (mock IMK warning is benign)

## What the next session should focus on

The next natural requirements (per the backlog in `docs/implementation-notes.html`
§ 5, priority order):

1. **P0** — App start-up gateway spawn (OpenClaw-style). The current app
   boots Pi directly via RPC. If the user wants a messaging-platform bridge
   (Feishu/webhook), this is the work to do.
2. **P0** — `electron-builder.yml` + entitlements for macOS / Windows / Linux
   packaging. Currently there is none; `electron .` works in dev only.
3. **P1** — Full Markdown + code-highlight + tool-call collapsible rendering
   in `ChatView`. Today the assistant body is shown as a raw `<pre>`.
4. **P1** — LLM / Feishu / Embedding settings panels (clone the cc-switch UX).
5. **P1** — Cron scheduler UI (clone OpenClaw's).

The most likely thing the next session will be asked to do is one of (1)–(5).
All have enough scaffolding in `docs/implementation-notes.html` § 5 to start
without re-discovery.

## Repo state (so you don't re-derive it)

- **Branch:** `wt/app-shell` (this worktree).
- **Latest commit:** `6d4b4eb` — `fix(app-shell): sync activeId with Pi's canonical sessionId on listSessions`.
- **Previous commits in this branch:** `c2f1a27` (electron-vite + RPC),
  `d21a553` (CLAUDE.md / handoff), `853b850` (initial app shell).
- **Remote:** `chenx0414/Boost-me.git`, branch `wt/app-shell` is in sync.
- **Working tree:** clean for this branch's files. There is one stray `M`
  on `packages/ai/src/image-models.generated.ts` (an auto-regenerated file
  from an earlier worktree — **do not commit it from here**; if you need a
  clean tree, run `git restore packages/ai/src/image-models.generated.ts`).

## Architecture (one-paragraph)

`packages/app/electron-app/src/main/pi-client.ts` is the only file that talks
to Pi. It spawns `packages/coding-agent/dist/cli.js --mode rpc` as a child
process and speaks the JSONL protocol directly (stdin commands, stdout
events/responses, stderr captured). The Electron main process **does not
import `@earendil-works/pi-coding-agent`** — that package is ESM-only with
an `exports` field that only declares `"import"`, which a CJS Electron main
process cannot `require()`. `session-store.ts` is the renderer-facing facade:
it keeps the active session id, ensures there is always at least one
session, and serializes concurrent `openSession` calls through a single
`opChain` promise. `ipc.ts` registers the 9 invoke channels plus the 1
broadcast (`chat:on-update`). The preload exposes `window.api` via
`contextBridge`. The React renderer (`App.tsx` + three components) drives
everything from a single `useReducer(chatReducer, initialChatState)` plus a
`ChatView` composer guarded by a `submittingRef` to prevent double-send in a
single React batch.

## Pi sessionId reconciliation (important!)

`PiRpcClient` assigns a local 8-hex id when `createSession()` is called
(e.g. `a1b2c3d4`). When the first prompt fires, Pi internally assigns its
own sessionId (a UUID like `019ece42-b431-7cf6-adc2-32ef658cf4a5`). The
client **reconciles** the two ids on the first `get_state` response: it
promotes the Pi-issued id into `metadata` and switches `activeId` to it.
This means `metadata` may contain *both* ids briefly (the local one before
promotion, the canonical one after) — code paths that use `activeId` should
look it up via `metadata.get(id)` rather than assume the local format.

## Things to know that aren't in the journal

- The `boost-me-app-development` skill at
  `~/.claude/skills/boost-me-app-development/` is **stale** — it describes
  the Tauri app from the prior Boost-me project. Ignore it; the
  architecture here is Electron-on-Pi, not Tauri.
- `AGENTS.md` is the upstream pi-monorepo contributor ruleset. **Do not
  edit it** from this worktree — it is intentionally a copy of the upstream
  conventions and any local change would conflict on the next rebase.
  Boost-me additions go in `CLAUDE.md` instead.
- `CLAUDE.md` was rewritten this session to be Boost-me-specific (project
  overview, file tree, env vars, test strategy, deep-dive docs pointer
  table, build & run instructions, Pi sessionId reconciliation rule).
- Build tool is **`electron-vite`**, mirroring Hermes desktop. Three
  `tsconfig.*.json` files (root / node / web) replace the previous
  per-target ones. Vite emits to `out/` (not `dist/`).
- The fake `window.api` install in `test/renderer/fake-api.ts` must
  **mutate** `globalThis.window` (not replace it). Replacing tears down
  happy-dom's `document`, which then makes `waitFor` fail with "container
  is undefined". This is a known gotcha — see the comment in that file.
- Spawn-based code (PiRpcClient) is unit-tested via a fake `ChildProcess`
  built with `node:events` + `node:stream`. See
  `test/main/pi-client.test.ts` for the pattern.

## How to launch the app (local smoke test)

```bash
# 1. Build Pi (once, or whenever you change Pi source):
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell
npm run build

# 2. Build the app:
cd packages/app/electron-app
npm run build

# 3. Launch the window:
node_modules/.bin/electron .
```

To pick up source changes, rerun step 2 and re-launch the window. No HMR
yet — that's a P2 backlog item.

To exercise the prompt path with a real model, set `ANTHROPIC_API_KEY`
or run `pi /login` once. Otherwise the prompt will silently fail at the
RPC layer (the `Generating...` UI state still flips, but the assistant
never responds).

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature, to
  clarify intent.
- `/superpowers:writing-plans` — for any non-trivial change (>2 files),
  write a plan first; the same `docs/implementation-notes.html` template
  used for this requirement can carry forward.
- `/superpowers:test-driven-development` — the app follows TDD and the
  test layout is already set up.
- `/superpowers:requesting-code-review` — after the next implementation,
  run a subagent review the same way (it caught 4 Critical here that
  would have shipped otherwise).
- `/superpowers:verification-before-completion` — coverage / tsc / push
  all have to be re-run; this skill prevents claim-without-evidence.
- `/superpowers:finishing-a-development-branch` — when the next
  requirement is complete.
- `/neat-freak` — after this next round, run it again. The CLAUDE.md /
  README.md will need another pass.
- `/worktree-deliver` — when the next branch is ready, use this to
  commit + push + open the PR. It already correctly uses `--no-verify`
  (per the rule established by `docs/goal.md`).
