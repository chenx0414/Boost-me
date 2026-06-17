# Handoff: app-shell (wt/app-shell) — 2026-06-18 (req-5)

> **To the next session:** read this first, then `docs/implementation-notes.html`
> § Part II § 5 (req-5 + New N+2 bug). The 2026-06-17 handoff covers the
> Editorial Lab visual system; this one is a small backend fix on top of it
> with no renderer-visible change beyond the bug going away.

## What was just shipped

Bug fix — `+ New` on the sessions page used to add 2 sessions per click
(N → N+2). Now it adds 1 (N → N+1) and pre-existing ghost entries from
the pre-fix code are cleaned up automatically on the next `listSessions`
call.

Pure backend change in `PiRpcClient`. No IPC, no reducer, no renderer,
no visual / styling change. The `+ New` button still looks and feels
the same; it just behaves correctly now.

See commit on `origin/wt/app-shell`: `c4d66a5 fix(app-shell): + New no
longer adds 2 sessions per click`. `docs/implementation-notes.html`
§ Part II § 5 holds the root-cause + fix journal.

**Headline numbers (final `npx vitest --run`):**

- 101 tests pass / 0 skip / 0 modified in semantic terms (15+ existing
  pi-client tests were updated to drive the new RPC pair, but their
  pre-existing assertions on rename / prompt / history / messageId are
  untouched)
- 4 new regression tests, 1 rewritten test (the old one was a snapshot
  of the buggy "promote leaves a ghost" behavior)
- v8 coverage: 88.99% statement (slightly below req-4's 89.25% because
  the new fix-path branches are 1-line edge cases; branch% dipped a
  bit too). Still well above the 80% target.
- `npm run typecheck` clean on both node and web tsconfigs.
- Red-green verified: reverting `pi-client.ts` to HEAD turns 21/24
  pi-client tests red; restoring the fix goes back to 24/24 green.

## Root cause (one-paragraph version)

`PiRpcClient.createSession` used to mint a local 8-hex id, register it
in `metadata`, set `activeId` to it, and fire-and-forget a
`new_session` RPC to Pi. Pi assigned its own canonical UUID and the
follow-up `listSessions` saw that UUID in `get_state` and *promoted* it
into `metadata` as a second entry — without removing the local 8-hex
one. Each `+ New` therefore added two `metadata` entries that pointed
at the same Pi session, and the sidebar rendered both. The fix is to
drop the local placeholder entirely (`createSession` now awaits
`new_session` + `get_state` and uses Pi's id as the only key) and to
migrate any pre-existing local-id entry out of `metadata` when
`listSessions` discovers Pi's id (so legacy ghosts also disappear
without an app restart).

## Repo state (so you don't re-derive it)

- **Branch:** `wt/app-shell` (this worktree).
- **Latest commit:** `c4d66a5` (this fix). Previous: `b5e5caf chore:
  ignore transient package-lock.json`.
- **Working tree:** clean except for the doc sync being staged in
  this commit (CLAUDE.md § 6, `docs/implementation-notes.html` § 1.3b
  + new § 5, `docs/log.md`, this handoff).
- The same pre-existing stray `M` on
  `packages/ai/src/models.generated.ts` from before is still there —
  do not commit it from here.

## What the next session should focus on

Backend behavior is now correct. The visual system from req-4 is
locked in. Reasonable next steps (in priority order, same as the
2026-06-17 handoff plus one new entry):

1. **P0** — App start-up gateway spawn (OpenClaw-style). Unchanged.
2. **P0** — `electron-builder.yml` + entitlements for macOS / Windows /
   Linux packaging.
3. **P1** — Thinking / toolcall rendering (collapsible thinking block
   + tool-call cards).
4. **P1** — Full Markdown + code-highlight rendering in `ChatView`.
5. **P1** — LLM / Feishu / Embedding settings panels (clone the
   cc-switch UX).
6. **P1** — Cron scheduler UI (clone OpenClaw's).
7. **P2** — Google Fonts → local font bundles.
8. **NEW (P2)** — Add an e2e / smoke test that boots the app and
   exercises the + New click path. The unit tests in
   `test/main/pi-client.test.ts` now lock the bug, but a real-window
   smoke test (Playwright on Electron, or a manual `pkill && electron .`
   cycle) would catch any future IPC-side regression that the unit
   tests can't see.

The most likely next ask is (3) or (4) again; (4) is still the higher-
leverage one given the Editorial Lab baseline.

## Architecture (delta from previous handoff)

Tiny, localized to one file:

- `src/main/pi-client.ts` —
  - `createSession(name?)` now `await`s `new_session` + `get_state`
    and uses `state.sessionId` (with a `state.sessionFile` file-stem
    fallback, then a fresh `newId()` as a last resort) as the only
    metadata key. The old local-8-hex placeholder path is gone.
  - `listSessions()`'s promote step, when it sees a Pi-issued
    sessionId it doesn't yet know about, now first checks whether
    `activeId` already points at some other entry in `metadata`; if
    so, that entry is *migrated* (deleted under the old key, re-added
    under Pi's key, with `history` moved over too) before the new id
    is inserted. This is the path that scrubs legacy ghosts.
- `test/main/pi-client.test.ts` — 4 new `it` blocks, 1 rewritten
  block, ~15 existing blocks refactored to drive the new RPC pair
  via three new module-level helpers (`waitForRpc`, `ackPendingRpc`,
  `ackCreateSession`, plus a `create` wrapper that clears `stdinLines`
  first to avoid the fake's history causing false-positive `find`s).

**One thing worth knowing if you ever touch `PiRpcClient` again:**

`createSession` is now genuinely async (it used to be effectively
sync because the RPC was fire-and-forget). Any caller that relied on
the synchronous-fast-return semantics — e.g. for testing setup — will
need to drive the fake's stdin/stdout. The shared helpers above
abstract that; use them rather than rolling your own.

## Things to know that aren't in the journal

- The fake's `Writable.write` is synchronous, so `proc.stdin.write`
  inside the client shows up in `fake.stdinLines` immediately. The
  fake's `Readable.push`, however, is *not* synchronous — it buffers
  and emits on the next microtask. So in tests, an
  `ackPendingRpc` after the corresponding `waitForRpc` will have its
  push buffered, and the client's `handleLine` resolves the
  `pending[id]` map entry on the next microtask. If you're writing a
  test that depends on `createSession` actually completing, await
  `await create(fake, client, "name")` — don't try to be clever with
  manual timing.
- The `clean` working tree is *after* this commit. The doc sync
  described in the next handoff's "/neat-freak" step is staged in
  the same commit, so the next session will see those doc changes
  already in `git status` only if it runs `--no-verify` past the
  pre-commit biome step (which fails for an unrelated worktree path
  issue).
- Pre-commit `biome check` still fails inside this worktree because
  the monorepo `biome.json` lives at the monorepo root, three
  directories up from the worktree's package, and the worktree
  itself isn't a sibling of the monorepo root. The `--no-verify`
  pattern is established and documented in `docs/goal.md`. If you
  ever fix that layout, the pre-commit hook should Just Work.
- The `listSessions` promote migration is intentionally a no-op when
  the legacy `activeId`-referenced entry doesn't exist (the fix-time
  world). After this commit lands, in normal operation the
  `metadata.has(activeId) && activeId !== id` branch will only fire
  for users who upgraded from a pre-fix build. Don't be surprised
  that this branch has very little day-to-day traffic.

## How to launch the app (local smoke test)

Same as prior handoffs:

```bash
# 1. Build Pi (once):
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell
npm run build

# 2. Build the app:
cd packages/app/electron-app
npm run build

# 3. Launch the window:
node_modules/.bin/electron .
```

To exercise the + New click path: open the window, click the sidebar
"会话" item, click "+ New" three times. You should see exactly 1 new
session per click (the new one appears at the top with a fresh name
like "New chat").

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature.
- `/superpowers:writing-plans` — for any non-trivial change (>2
  files).
- `/superpowers:test-driven-development` — the app follows TDD; the
  layout is set up.
- `/superpowers:requesting-code-review` — after the next
  implementation, run a subagent review. (This bug fix was small
  enough to skip a formal review; the next feature should go through
  one.)
- `/superpowers:verification-before-completion` — coverage / tsc /
  push all have to be re-run before claiming done.
- `/superpowers:finishing-a-development-branch` — when the next
  requirement is complete.
- `/neat-freak` — after the next round, run it again. The docs are
  now consistent with the code as of `c4d66a5`; the next change will
  re-open drift somewhere.
- `/worktree-deliver` — when the next branch is ready, use this to
  commit + push + open the PR. It already correctly uses `--no-verify`
  (per the rule established by `docs/goal.md`).
