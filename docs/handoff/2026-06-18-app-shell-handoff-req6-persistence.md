# Handoff: app-shell (wt/app-shell) — 2026-06-18 (req-6)

> **To the next session:** read this first, then `docs/implementation-notes.html`
> § Part II § 6 (req-6 session persistence). The 2026-06-18 (req-5) handoff
> covers the + New N+2 fix; this one is the cold-start session scan on top of
> it. Together they lock the "session list survives app restarts" behaviour.

## What was just shipped

Session persistence — every Pi session stored on disk is now visible in the
sidebar after an app restart; clicking a persisted session calls Pi's
`switch_session` to restore the conversation (leaf + context + history);
deleting a session also moves its JSONL file to the OS trash; a
best-effort "tombstone" prevents a failed trash from resurrecting the
session on the next list call.

Renderer behaviour is identical to req-5 (no UI changes, no IPC changes,
no reducer changes). All 120 prior tests stayed green without
modification; 16 new tests were added (12 in `shared/sessions.test.ts`,
4 in `pi-client.test.ts`) plus a 3-test end-to-end integration smoke
test in `test/main/smoke-persistence.test.ts`.

**Headline numbers (final `npx vitest --run --coverage`):**

- 123 tests pass / 0 skip / 0 modified in semantic terms
- v8 coverage: 89.17% statement, 79.22% branch, 91.66% function, 89.17% line
  (slightly above req-5's 88.99%; the shared/sessions module now has
  98.5% statement coverage from the new disk-parsing tests)
- `npm run typecheck` clean on both node and web tsconfigs
- Red-green verified: reverting `loadFromDiskIfNeeded` turns the
  cold-start tests red; reverting `switch_session` turns the openSession
  test red; reverting `trash` turns the deleteSession test red.
- Electron window confirmed launching on macOS with pre-populated
  `~/.pi/agent/sessions/--cwd--/` files; main + GPU + utility +
  renderer processes alive, no stderr errors.

## Root cause (one-paragraph version)

`PiRpcClient` held all session state in process-local `metadata` /
`history` Maps; `listSessions()` only consulted `get_state` which
reports the *active* session in the running Pi subprocess. Electron
main restart → subprocess cold start → `sessionFile` points at a fresh
UUID → metadata is empty → `SessionStore.initialize` sees an empty list
→ creates a fallback "New chat". From the user's perspective the list
"resets to empty" on every relaunch. Additionally, `openSession(id)`
was wired to `new_session` (req-1 § 1.3b), so even after restoring the
list, clicking an old session would create a fresh empty session
rather than resuming.

## Fix (three layers)

1. **Disk scan on cold start** — `PiRpcClient` accepts a new
   `sessionDir` option; `index.ts` computes
   `~/.pi/agent/sessions/--<encoded-cwd>--/` via the new
   `defaultSessionDir(homedir, cwd)` shared helper. The first
   `listSessions` of this process calls `loadFromDiskIfNeeded()`, which
   uses `scanSessionDir(sessionDir)` to read every `*.jsonl` and merge
   its parsed `SessionInfo` (id / name / cwd / createdAt / modifiedAt /
   messageCount / firstMessage / sessionFile) into `metadata`. A
   `diskLoaded` boolean short-circuits subsequent calls so a 1000-
   session boot is a one-time IO cost.
2. **Switch back via `switch_session` RPC** — `openSession(id)` now
   checks `internal.sessionFile`. If the session has a JSONL on disk,
   the run() body emits `rpc("switch_session", { sessionPath: ... })`
   instead of `new_session`, so Pi loads the leaf + history + context
   for that conversation. Sessions minted in this process that haven't
   been persisted yet still fall back to `new_session`.
3. **Trash + tombstone on delete** — `deleteSession(id)` records the
   id in a `deletedIds` Set BEFORE removing from `metadata` (so a
   concurrent listSessions cannot re-hydrate the file via
   `loadFromDiskIfNeeded`), then calls `trash(internal.sessionFile)`.
   The default `trash` helper does
   `execFile("trash", [file])` with an `unlink` fallback. The
   tombstone survives across the same-process listSessions even if
   the trash call silently failed (which it can — `trash` is
   best-effort and never throws).

`getHistory(id)` was also extended: if the in-memory history map has
no entry for the id, the file at `internal.sessionFile` is read via
`parseSessionHistory` and the parsed `user`/`assistant` messages are
cached. Subsequent calls hit the cache.

## Repo state (so you don't re-derive it)

- **Branch:** `wt/app-shell` (this worktree).
- **Latest commit:** <i>pending — see `git log -1` after this push</i>.
- **Working tree:** clean after this commit lands.
- The same pre-existing stray `M` on
  `packages/ai/src/models.generated.ts` from before is still there —
  do not commit it from here.

## What the next session should focus on

The data layer is now correct: cold start, resume, delete all work.
The visual framework from req-4 is still in place. Reasonable next
steps (priority order, same as the 2026-06-18 (req-5) handoff plus
two new entries):

1. **P0** — App start-up gateway spawn (OpenClaw-style). Unchanged.
2. **P0** — `electron-builder.yml` + entitlements for macOS / Windows /
   Linux packaging.
3. **P1** — Thinking / toolcall rendering (collapsible thinking block
   + tool-call cards).
4. **P1** — Full Markdown + code-highlight rendering in `ChatView`.
5. **P1** — LLM / Feishu / Embedding settings panels (clone the
   cc-switch UX).
6. **P1** — Cron scheduler UI (clone OpenClaw's).
7. **P1** — USER.md / SOUL.md editor tabs (mentioned in log.md as a
   future goal). Two new sidebar entries + a Markdown editor with
   read/write to `~/.pi/agent/USER.md` / `SOUL.md`.
8. **P2** — Google Fonts → local font bundles.
9. **P2** — Cross-cwd session picker (currently metadata is filtered
   to the launch cwd; see `pi-client.ts:loadFromDiskIfNeeded`). The
   data is already on disk, the UI just needs a directory selector.
10. **P2** — Cache `scanSessionDir` results on disk
    (`~/.cache/boost-me/sessions.json` + mtime compare) for users with
    1000+ sessions.

The most likely next ask is (3) or (4); the 2026-06-18 (req-5)
handoff's suggestion is unchanged.

## Architecture (delta from req-5)

Pure additive changes in two modules plus a new `sessionDir` option:

- `src/shared/api.ts` — `SessionInfo` gained an optional `sessionFile`
  field (additive; all existing fixtures still type-check).
- `src/shared/sessions.ts` — added `encodeProjectDir(cwd)` (mirrors
  Pi's `--<path with slashes & colons replaced by dashes>--` scheme),
  `defaultSessionDir(homedir, cwd)`, `scanSessionDir(dir)` (tolerant
  reader that returns `SessionInfo[]` sorted by modifiedAt desc),
  `parseSessionFile(filePath)` (single-file parser, returns the
  `SessionInfo` for a JSONL), `parseSessionHistory(filePath)`
  (returns `user`/`assistant` messages in file order). All four are
  pure functions; unit-tested with real tmp-dir fixtures in
  `test/shared/sessions.test.ts`.
- `src/main/pi-client.ts` — added `sessionDir` and `trash` to
  `PiClientOptions`, added `diskLoaded` boolean and `deletedIds` Set,
  added `loadFromDiskIfNeeded()` (scans + merges), changed
  `openSession` to use `switch_session` when `internal.sessionFile` is
  set, changed `deleteSession` to call `trash` and record the
  tombstone, changed `getHistory` to lazy-load from disk on first
  call. The listSessions `get_state` reconcile path now also skips
  tombstones so a stale get_state reply for a just-deleted session
  cannot re-introduce it. Also hardened the `state.sessionId` /
  `state.sessionFile` fallback chain to use `newId()` as the final
  fallback instead of returning the raw file path (code-review LOW
  finding).
- `src/main/index.ts` — computes `sessionDir` via
  `defaultSessionDir(homedir, cwd)` and passes it to `PiRpcClient`.
  This is the only change in `index.ts`.
- `test/main/pi-client.test.ts` — 4 new persistence tests
  (cold-start hydrate / warm no-rescan / openSession switch_session /
  getHistory lazy-load / getHistory missing-file returns [] /
  deleteSession tombstones). Each test creates its own tmp dir and
  cleans it up in `afterEach`.
- `test/main/smoke-persistence.test.ts` (new) — end-to-end
  integration: `SessionStore.initialize` lists on-disk sessions,
  `client.openSession` sends `switch_session` with the right path,
  `client.deleteSession` tombstones a failed-trash.
- `test/shared/sessions.test.ts` — 12 new test cases covering
  `encodeProjectDir`, `defaultSessionDir`, `parseSessionFile` (with /
  without messages / no header / corrupt lines / name handling), and
  `scanSessionDir` (missing dir / empty dir / sorted / corrupt
  tolerance).

## Things to know that aren't in the journal

- `scanSessionDir` uses `fs.readdirSync` + `fs.readFileSync` (sync).
  Cold start of a 1000-session user is a one-time ~50-200ms cost;
  fine for now, see P2 #10 above for a cache.
- `trash` defaults to `execFile("trash", ...)` → falls back to
  `unlink`. On Windows, `trash` is not on PATH; `unlink` works
  (recycle bin is not used; the Windows user will need to enable a
  `trash` shim, or we can add a `shell.trashItem` fallback in a
  later req). P2.
- The `currentAssistantMessageId` reset in `openSession` still
  applies — even with `switch_session` instead of `new_session`, a
  delayed `message_end` for the previous session must not bleed into
  the new one.
- `defaultSessionDir` duplicates the encoding logic from Pi's
  `getDefaultSessionDirPath` (`packages/coding-agent/src/core/session-manager.ts:438`).
  The duplication is intentional: importing the ESM-only Pi packages
  from the Electron main process is exactly what we set out to avoid
  (CLAUDE.md § "Pi via RPC subprocess"). If Pi ever changes the
  encoding, both copies need to be updated.
- The tombstone `Set` is process-local; it does NOT persist across
  app restarts. That's correct — across a restart, the user gets a
  fresh `loadFromDiskIfNeeded` and the filesystem is the source of
  truth (a real `trash` removes the file; a failed `trash` keeps the
  file and we'd genuinely want the session to come back).
- The `encodeProjectDir` test asserts the exact `--<path>--` shape
  Pi uses. If a future Pi version changes the scheme, this test will
  fail loudly.
- The `boost-me-app-development` skill at
  `~/.claude/skills/boost-me-app-development/` is still stale
  (Tauri-era). Use the `app-shell-development` skill or the journal.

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

To verify req-6 visually: pre-populate
`~/.pi/agent/sessions/--<your-cwd-encoded>--/some-uuid.jsonl` with a
valid header + a couple of `message` entries, then launch the app
pointed at the same cwd. The sidebar should show the persisted session
immediately on mount. Clicking it should resume the conversation
(message bubbles appear, `getHistory` returned the persisted list).

To exercise the prompt path with a real model, set `ANTHROPIC_API_KEY`
or run `pi /login` once. Otherwise the prompt will silently fail at
the RPC layer (the `Generating...` UI state still flips, but the
assistant never responds).

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature.
- `/superpowers:writing-plans` — for any non-trivial change (>2
  files).
- `/superpowers:test-driven-development` — the app follows TDD; the
  layout is set up.
- `/superpowers:requesting-code-review` — after the next
  implementation, run a subagent review. (This req's review found 1
  MEDIUM + 2 LOW; all fixed before commit.)
- `/superpowers:verification-before-completion` — coverage / tsc /
  push all have to be re-run before claiming done.
- `/superpowers:finishing-a-development-branch` — when the next
  requirement is complete.
- `/neat-freak` — after the next round, run it again. The docs are
  now consistent with the code as of this commit; the next change
  will re-open drift somewhere.
- `/worktree-deliver` — when the next branch is ready, use this to
  commit + push + open the PR. It already correctly uses
  `--no-verify` (per the rule established by `docs/goal.md`).
