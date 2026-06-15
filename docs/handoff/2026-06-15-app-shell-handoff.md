# Handoff: app-shell (wt/app-shell) — 2026-06-15

> **To the next session:** read this first, then `docs/implementation-notes.html` § Part I
> (decisions/deviations/tradeoffs/issues/backlog) and § Part II § 1 (delivered requirement).
> The 80% coverage, subagent review, and push are **done**; this handoff is for the next
> requirement on top of the app shell.

## What was just shipped

A complete Electron + React desktop app shell that embeds the Pi coding-agent
runtime in-process. See commit `853b850` on `origin/wt/app-shell` for the
landing commit, and `docs/implementation-notes.html` for the full design
journal.

**Headline numbers (all from a final `npx vitest --run --coverage`):**

- 87 tests pass / 0 skip
- v8 coverage: 89.41% statement, 93.84% function, 75.47% branch, 89.41% line
- Three independent `tsc --noEmit` projects all clean (main / preload / renderer)
- 14 subagent review findings (4 Critical + 5 High + 5 Medium) — all fixed

## What the next session should focus on

The next natural requirements (per the backlog in `docs/implementation-notes.html`
§ 5, priority order):

1. **P0** — App start-up gateway spawn (OpenClaw-style). The current app boots
   Pi directly. If the user wants a messaging-platform bridge
   (Feishu/webhook), this is the work to do.
2. **P0** — `electron-builder.yml` + entitlements for macOS / Windows / Linux
   packaging. Currently there is none; `electron .` works in dev only.
3. **P1** — Full Markdown + code-highlight + tool-call collapsible rendering in
   `ChatView`. Today the assistant body is shown as a raw `<pre>`.
4. **P1** — LLM / Feishu / Embedding settings panels (clone the cc-switch UX).
5. **P1** — Cron scheduler UI (clone OpenClaw's).

The most likely thing the next session will be asked to do is one of (1)–(5).
All have enough scaffolding in `docs/implementation-notes.html` § 5 to start
without re-discovery.

## Repo state (so you don't re-derive it)

- **Branch:** `wt/app-shell` (this worktree).
- **Latest commit:** `853b850` — `feat(app-shell): add Electron + React desktop app embedding Pi SDK`.
- **Remote:** `chenx0414/Boost-me.git`, branch `wt/app-shell` is in sync.
- **Working tree:** clean for this branch's files. There is one stray `M`
  on `packages/ai/src/image-models.generated.ts` (an auto-regenerated file from
  an earlier worktree — **do not commit it from here**; if you need a clean
  tree, run `git restore packages/ai/src/image-models.generated.ts`).
- **`docs/spec/2026-06-15-boost-me-rebuild-design.md`** was staged for deletion
  in the landing commit; the deletion is **already committed** but appears in
  `git log --diff-filter=D` if you need to refer back to it.

## Architecture (one-paragraph)

`packages/app/electron-app/src/main/pi-client.ts` is the only file that talks
to Pi. It wraps `createAgentSession` + `SessionManager` and re-emits
`AgentSessionEvent` as plain `ChatUpdateEvent`s. `session-store.ts` is the
renderer-facing facade: it keeps the active session id, ensures there is
always at least one session, and serializes concurrent `openSession` calls
through a single `opChain` promise. `ipc.ts` registers the 9 invoke channels
plus the 1 broadcast (`chat:on-update`). The preload exposes `window.api` via
`contextBridge`. The React renderer (`App.tsx` + three components) drives
everything from a single `useReducer(chatReducer, initialChatState)` plus a
`ChatView` composer guarded by a `submittingRef` to prevent double-send in a
single React batch.

## Things to know that aren't in the journal

- The `boost-me-app-development` skill at
  `~/.claude/skills/boost-me-app-development/` is **stale** — it describes the
  Tauri app from the prior Boost-me project. Ignore it; the architecture here
  is Electron-on-Pi, not Tauri.
- `AGENTS.md` is the upstream pi-monorepo contributor ruleset. **Do not edit
  it** from this worktree — it is intentionally a copy of the upstream
  conventions and any local change would conflict on the next rebase. Boost-me
  additions go in `CLAUDE.md` instead.
- `CLAUDE.md` was rewritten this session to be Boost-me-specific (project
  overview, file tree, env vars, test strategy, deep-dive docs pointer table).
  It is no longer the upstream template.
- Three `tsconfig.*.json` files exist for the app. Renderer tests use the
  `// @vitest-environment happy-dom` pragma; do not rely on the file-path
  glob alone — happy-dom needs the pragma to activate.
- The fake `window.api` install in `test/renderer/fake-api.ts` must **mutate**
  `globalThis.window` (not replace it). Replacing tears down happy-dom's
  `document`, which then makes `waitFor` fail with "container is undefined".
  This is a known gotcha — see the comment in that file.

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature, to
  clarify intent.
- `/superpowers:writing-plans` — for any non-trivial change (>2 files), write
  a plan first; the same docs/implementation-notes.html template used for
  this requirement can carry forward.
- `/superpowers:test-driven-development` — the app follows TDD and the test
  layout is already set up.
- `/superpowers:requesting-code-review` — after the next implementation, run
  a subagent review the same way (it caught 4 Critical here that would have
  shipped otherwise).
- `/superpowers:verification-before-completion` — coverage / tsc / push all
  have to be re-run; this skill prevents claim-without-evidence.
- `/superpowers:finishing-a-development-branch` — when the next requirement
  is complete.
- `/neat-freak` — after this next round, run it again. The CLAUDE.md /
  README.md will need another pass.
- `/worktree-deliver` — when the next branch is ready, use this to commit
  + push + open the PR. It already correctly uses `--no-verify` (per the
  rule established by `docs/goal.md`).
