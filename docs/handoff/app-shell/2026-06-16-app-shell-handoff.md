# Handoff: app-shell (wt/app-shell) — 2026-06-16

> **To the next session:** read this first, then `docs/implementation-notes.html` § Part I
> (decisions/deviations/tradeoffs/issues/backlog) and § Part II § 2 (the multi-turn fix).
> The previous handoff (`2026-06-15-app-shell-handoff.md`) still describes the initial app
> shell; this one covers the same branch after the multi-turn chat fix.

## What was just shipped

Fix for the multi-turn chat bug — the previous assistant reply was getting overwritten when
the user sent a second message. Root cause: `PiRpcClient.handleEvent` synthesized a per-session
assistant id (`${activeId}-assistant`) for every turn, so the reducer keyed all turns into
one bubble and `finalContent` from the new turn replaced the bubble wholesale.

See commit `fix(app-shell): mint a fresh assistant messageId per turn…` on
`origin/wt/app-shell`. `docs/implementation-notes.html` § Part II § 2 holds the design journal.

**Headline numbers (final `npx vitest --run --coverage`):**

- 88 tests pass / 0 skip (up from 83; +5 new tests covering multi-turn, openSession reset,
  `message_start.message.id` forward-compat, reducer accumulation, and DOM-level two bubbles).
- v8 coverage: 87.89% statement, 91.42% function, 87.89% line, 73.64% branch
  (statement up from 83.42%, well above the 80% line).
- Subagent review caught 1 HIGH (`openSession` did not reset the in-flight id — risk of
  delayed events leaking across sessions); fixed with a single-line reset and a new test.
- Electron window confirmed launching on macOS; main + GPU + utility + renderer processes
  alive, stderr clean.

## Repo state (so you don't re-derive it)

- **Branch:** `wt/app-shell` (this worktree).
- **Latest commit:** the `fix(app-shell): …` commit described above.
- **Remote:** `chenx0414/Boost-me.git`, branch `wt/app-shell` is in sync after this push
  (`git push --no-verify`).
- **Working tree:** clean for this branch's files. There is one stray `M` on
  `packages/ai/src/models.generated.ts` from the prior worktree — do not commit it from here
  (see the previous handoff for context).

## What the next session should focus on

Updated priority order (after the multi-turn fix):

1. **P0** — App start-up gateway spawn (OpenClaw-style). See previous handoff.
2. **P0** — `electron-builder.yml` + entitlements for macOS / Windows / Linux packaging.
3. **P1** — Thinking / toolcall rendering. `handleEvent` currently only handles `text_delta`
   and assistant `message_end`; Pi also emits `thinking_delta`, `toolcall_start`,
   `toolcall_delta`, `toolcall_end`, and `text_end`/`text_start`. The next step is to wire
   these through the reducer and ChatView (collapsible thinking block + tool-call cards).
4. **P1** — Full Markdown + code-highlight rendering in `ChatView`.
5. **P1** — LLM / Feishu / Embedding settings panels (clone the cc-switch UX).
6. **P1** — Cron scheduler UI (clone OpenClaw's).

The most likely next ask is (3) or (4); both have enough scaffolding in
`docs/implementation-notes.html` § 5 to start without re-discovery.

## Architecture (delta from previous handoff)

Same architecture as the previous handoff: `packages/app/electron-app/src/main/pi-client.ts`
spawns `pi --mode rpc` as a child process and speaks the JSONL protocol. The reducer in
`src/shared/message-reducer.ts` is unchanged in shape, but is now expected to receive
**per-turn** `messageId`s rather than the deterministic per-session id.

**Two new important behaviors in `PiRpcClient`:**

1. A private field `currentAssistantMessageId: string | null`. Set by `turn_start`
   (`newId()`), `message_start` with role=assistant (Pi's `message.id` if present, else
   no-op), or defensively on the first `text_delta`. Cleared by `turn_end` or by
   `message_end` for an assistant role. Every `ChatUpdateEvent.messageId` for the in-flight
   turn carries this id.
2. `openSession` and `deleteSession` reset `currentAssistantMessageId = null` so a delayed
   `message_end` for the previous session can never land in the next session's bubble.

`assistantIdFor(sessionId)` was moved from `shared/message-reducer.ts` to
`shared/messages.ts` (next to `newId`) and is the single source of truth for the
deterministic fallback id used when no turn boundary has been seen yet.

## Things to know that aren't in the journal

- The two consecutive `message_start` / `turn_start` events are emitted by Pi's RPC
  subprocess (see `packages/coding-agent/docs/rpc.md` § turn_start / message_end). If a
  future Pi version drops `turn_start`, the defensive `text_delta` mint keeps multi-turn
  working but each turn gets a fresh id on the first text delta — small extra latency.
- The Pi `AssistantMessage` type does **not** currently carry an `id` field, so the
  `message_start.message.id` branch is forward-compat only. There is a test for it so a
  future Pi version doesn't need a client change.
- `electron-vite` v7 + `vite` v7 are still in use; build emits to `out/` (not `dist/`).
  The 3 tsconfigs (`tsconfig.json` / `tsconfig.node.json` / `tsconfig.web.json`) still
  cover node / web only.
- Renderer tests **must** keep using the `// @vitest-environment happy-dom` pragma.
  `test/renderer/fake-api.ts` must continue to mutate `globalThis.window` in place.
- The `boost-me-app-development` skill at `~/.claude/skills/boost-me-app-development/`
  is still stale (describes the prior Tauri app). Ignore it; use the
  `app-shell-development` skill or read the journal directly.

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

To pick up source changes, rerun step 2 and re-launch the window. No HMR yet — that's a
P2 backlog item.

To exercise the prompt path with a real model and verify multi-turn visually, set
`ANTHROPIC_API_KEY` or run `pi /login` once. Otherwise the prompt will silently fail at
the RPC layer (the `Generating...` UI state still flips, but the assistant never responds).

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature.
- `/superpowers:writing-plans` — for any non-trivial change (>2 files); the same
  `docs/implementation-notes.html` template carries forward.
- `/superpowers:test-driven-development` — the app follows TDD and the layout is set up.
- `/superpowers:requesting-code-review` — after the next implementation, run a subagent
  review the same way (it caught a HIGH that would have shipped otherwise).
- `/superpowers:verification-before-completion` — coverage / tsc / push all have to be
  re-run; this skill prevents claim-without-evidence.
- `/superpowers:finishing-a-development-branch` — when the next requirement is complete.
- `/neat-freak` — after this next round, run it again. CLAUDE.md / README.md / handoff
  may need another pass.
- `/worktree-deliver` — when the next branch is ready, use this to commit + push + open
  the PR. It already correctly uses `--no-verify` (per the rule established by
  `docs/goal.md`).
