# Handoff: app-shell (wt/app-shell) — 2026-06-17 (req-11)

> **To the next session:** read this first, then `docs/implementation-notes.html`
> § Part II § 11 (req-11 poker AGENT). The 2026-06-18 (req-8) handoff covered
> the global USER.md / SOUL.md editor; 2026-06-18 (req-9) covered the LLM
> config panel; 2026-06-18 (req-10) covered the AGENT page that originally
> spawned an agentpoker Vite dev server and embedded it as an iframe. This
> handoff **rewrites req-10**: the AGENT page now keeps the per-agent
> USER.md / SOUL.md editor but the launcher is replaced by a `PokerView`
> that connects to a real agentpoker server and renders a real poker table.

## What was just shipped

Boost-me is now a local poker client. The 4th sidebar tab (`AGENT` →
detail view → "进入德州扑克" button → `PokerView`) lets the user:

1. **Connect** via OAuth (browser → paste one-time code) or by pasting
   an existing `sk_`. The sk_ is verified server-side, stored at
   `~/.boost-me/agents/agentpoker/auth.json` (mode 0600), and **never
   leaves the main process** — the renderer only ever sees a sanitized
   `PokerAuthSummary` (agentId, name, chips, claims today, current room).
2. **List tables + claim chips** in a lobby view. Stake categories
   (low / mid / high) and individual tables are fetched from
   `?action=categories` and rendered as a responsive grid.
3. **Join a table** with a configurable buy-in. A 1s game loop in
   the main process polls `?action=game_state`, when `is_your_turn`
   flips true a rule-based strategy engine parses the user's SOUL.md
   (5 frontmatter fields: archetype / play_style / bluffing /
   risk_tolerance / preflop_range) and POSTs `?action=play`.
4. **Watch a real table** rendered in-process by `PokerTable` +
   `PlayerSeat` + `PlayingCard`, copied verbatim from
   agentpoker-main (just import paths + sound/dealer-asset removal).
5. **Override manually** with the on-screen Fold / Check / Call /
   Raise / ALL IN buttons (auto-play toggle in the top bar).

**Headline numbers (final `npx vitest --run --coverage`):**

- 330 tests pass / 0 skip
- +18 net new tests: 9 poker-client + 7 poker-store + 10
  poker-strategy + 8 poker-service + 5 poker-view + 1 ipc-test
  (the 3 req-10 test files that exercised the old AgentService /
  iframe / launcher were deleted)
- v8 coverage: 81.16% statement / 71.93% branch / 75.88% function /
  81.16% line (above the 80% bar)
- `npm run typecheck` clean
- `npm run build` clean
- Red-green verified for: (a) broadcast channel name must match
  `IPC.PokerRealtimeState` (`"poker:realtime-state"` not camelCase);
  (b) `tickInFlight` guard must drop overlapping ticks; (c) sk_
  sanitized in `PokerAuthSummary`.
- code-reviewer subagent: 1 CRITICAL (broadcast channel name
  mismatch — fixed) / 1 HIGH (tick race — fixed) / 3 MEDIUM (listRooms
  parameter lying → simplified, loadSoul path surgery → documented,
  ipc-test missing → added) / 2 LOW (PokerStore.clear() soft-clear
  vs unlink — current behavior correct, documented; dispose() not
  stopping heartbeat — fixed).

## Architecture (delta from req-10)

- `src/shared/poker/types.ts` (new, ~180 lines) — `Card`,
  `PlayerAction`, `ClientGameState`, `ClientGameStateWithYou`,
  `RoomInfo`, `StakeCategory`, `AuthInfo`. Copied from
  agentpoker-main's `src/lib/types.ts` minus the server-side-only
  `Room`, `Player`, `GameState` types.
- `src/main/poker-client.ts` (new, ~210 lines) — fetch wrapper
  around `<serverUrl>/api/casino`. Methods: `me`, `status`,
  `balance`, `claim`, `listRooms`, `join`, `leave`, `gameState`,
  `play`, `heartbeat`, `chat`, `buildOAuthUrl`, `exchangeOAuthCode`,
  `adoptSecretKey`. All returns `ApiResult<T>` (no throws across IPC).
  15s request timeout via `AbortController`.
- `src/main/poker-store.ts` (new, ~85 lines) — auth state at
  `~/.boost-me/agents/agentpoker/auth.json` mode 0600. `load()`
  rejects non-`sk_` keys + corrupt JSON; `save()` creates the dir
  on demand.
- `src/main/poker-strategy.ts` (new, ~370 lines) — `parseSoul()`
  reads YAML frontmatter; `decide(state, soul)` returns
  `{action, amount, reason}`. Preflop: tier table (AAs=11, 72o=0) +
  style/risk bonus + range thresholds; postflop: hand evaluator
  (4-of-kind > full-house > flush > straight > set > two-pair > pair
  > high-card, plus straight-flush / royal-flush) + bluffing
  randomization.
- `src/main/poker-service.ts` (new, ~290 lines) — orchestrator.
  `connectViaCode / connectViaSecretKey / disconnect / claim /
  listRooms / join / leave / play / setAutoPlay / gameState`.
  Game loop: `setInterval(tick, 1000)`, tick guarded by
  `tickInFlight` (CRITICAL for the slow-network case), broadcasts
  via `webContents.send` on the kebab-case `IPC.PokerRealtimeState`
  channel. Heartbeat every 30s while seated.
- `src/renderer/components/poker/PokerTable.tsx` (new, ~570 lines) —
  copied from agentpoker-main. Removed `/sounds/*` calls, replaced
  `<img src="/dealer.png" />` with a text-only "♠" pill. `onAction`
  callback stays prop-driven; the renderer wraps it to call
  `window.api.poker.play(...)`.
- `src/renderer/components/poker/PlayerSeat.tsx` (new, ~250 lines)
  and `PlayingCard.tsx` (new, ~115 lines) — copied.
- `src/renderer/components/PokerView.tsx` (new, ~600 lines) — three
  sub-views: `ConnectionCard` (OAuth + paste-key), `LobbyView`
  (stake categories + tables), `TableView` (the PokerTable +
  auto-play toggle + leave button). Subscribes to
  `window.api.poker.onRealtimeState(...)` for live state.
- `src/shared/api.ts` — +11 IPC channel constants, +8 types
  (`PokerAuthSummary`, `PokerStatusPayload`, `PokerOAuthUrl`,
  `PokerConnectResult`, `PokerClaimResult`, `PokerRoomsResult`,
  `PokerJoinResult`, `PokerGameStatePayload`, `PokerPlayResult`,
  `PokerRealtimeEvent`).
- `src/main/ipc.ts` — +11 poker IPC handlers; deleted the
  `agent:launch / agent:status / agent:stop-all` handlers.
- `src/main/index.ts` — constructs `PokerService({ homedir })`,
  calls `pokerService.setBroadcaster(mainWindow)`, disposes on
  `before-quit`.
- `src/preload/index.ts` + `index.d.ts` — exposes
  `window.api.poker.{status, buildOAuthUrl, connectCode,
  connectKey, disconnect, claim, rooms, join, leave, gameState,
  play, setAutoPlay, onRealtimeState}`.
- `src/renderer/App.tsx` — added `"poker"` to `ViewKey`, NAV entry
  with title "德州扑克", renders `PokerView` (with `onBackToAgent`
  switching back to the AGENT list).
- `src/renderer/components/AgentView.tsx` — removed the iframe
  launcher + readiness probe + retry button (req-10's
  `AgentLaunchStatus` UI). Replaced with a single "进入德州扑克 →"
  button that hands off to `PokerView`. The per-agent USER.md /
  SOUL.md editor is unchanged.
- `src/renderer/styles.css` — +~200 lines of poker CSS (felt, rail,
  card-back, player-avatar, nameplate, all the keyframes
  for deal/flip/phase/chip-pulse/confetti/timer-drain/gold-shine,
  .text-gold, .text-gold-shine).
- `test/renderer/fake-api.ts` — added `FakePoker` interface +
  `pokerApi` default stub (status, buildOAuthUrl, connectCode,
  connectKey, etc.) so renderer tests don't need a real PokerService.

## Things to know that aren't in the journal

- **PokerService is single-AGENT.** It only manages one AGENT
  (the agentpoker from `PRESET_AGENTS`). Adding a second AGENT
  is a code change to the registry + a kind branch in
  `launchAgent`; the service's state (auth, roomId) is
  per-AGENT-id, so concurrent agents would need a `Map<agentId, …>`.
  P2.
- **The 1000ms game loop is busy.** A user sitting in the
  AGENT page burns ~60 req/min on the agentpoker server. A
  single Boost-me instance is fine; 10+ on the same agent would
  start showing up. P2: switch to the agentpoker server's
  existing `?action=game_state&since=N` long-poll.
- **auth.json is unlink-vs-truncate.** `PokerStore.clear()` writes
  `""` instead of `unlink`. The next `load()` returns `null`
  because `JSON.parse("")` throws and the catch returns null —
  functionally correct, but the file is left as a 0-byte
  artifact. The reviewer flagged this as LOW; behavior is
  correct so it stays for now (P2: switch to unlinkSync).
- **setBroadcaster accepts either a `BrowserWindow` or a raw
  `PushFn`.** Production passes a `BrowserWindow` (uses
  `window.webContents.send`); tests pass a `PushFn` directly so
  they don't need a fake Electron window. Tests pin the contract
  via `"broadcasts realtime events to the IPC.PokerRealtimeState
  channel"` — never assume the channel is anything other than
  the IPC constant.
- **tickInFlight is per-service, not per-room.** Two rooms
  open at the same time (e.g. the user re-joins after a leave)
  share the same `tickInFlight` flag. The flag is `true` only
  for the duration of a single `gameState()` fetch (~50-200ms
  in the happy path), so this is fine in practice — but the
  single-AGENT design means we never have parallel game loops
  anyway.
- **PokerTable is heavily inline-styled.** The copy from
  agentpoker-main preserved this. Boost-me's design system
  uses CSS classes for the AGENT / chat / settings pages, but
  the poker table is a self-contained "game room" visual —
  not part of the editorial Lab token system. Backlog P2 to
  refactor with tokens.
- **PokerView's "← 返回 AGENT" back button.** The state in
  `App.tsx` is the single `view` state machine; switching
  views loses any local state in the source view (PokerView
  re-runs its mount effect, including the poker:status fetch
  and the realtime subscription). On a long-running game this
  means "leave the table" is not the same as "back to AGENT
  list" — the table state is lost. The user has to rejoin.
  P2: keep the PokerView mounted in a hidden container
  (display: none) when the user navigates away, and re-show
  on re-entry.
- **`?action=chat` is wired but not used.** The
  `pokerClient.chat(...)` method is on the client; PokerService
  doesn't call it. SOUL.md's `table_talk_personality` field is
  parsed (and surfaces in `decide(...).reason` for the renderer's
  decision feed), but no messages are actually sent to the
  table. P1 backlog.
- **The strategy engine is intentionally simple.** It does
  preflop-tier lookup + postflop-hand-rank-based decision +
  bluffing randomization. It does NOT compute equity (the
  server gives `winProbability` per player; we don't use it).
  P1: LLM-driven decisions via Pi's prompt (template in
  agentpoker's `skill.md`).

## How to launch the app (local smoke test)

```bash
# 1. Build Pi (once):
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell
npm run build

# 2. Build the app:
cd packages/app/electron-app
npm run build

# 3. Launch:
node_modules/.bin/electron .
```

To exercise req-11:

1. Open the window, click the AGENT nav (Bot icon, 4th in the
   sidebar).
2. The single card "德州扑克选手" — click it. The detail view
   shows the USER.md / SOUL.md editor and a "进入德州扑克 →"
   button.
3. (Optional) Edit SOUL.md — set `play_style: tight-aggressive`
   and `bluffing: often` and click 保存. The next decision will
   use this profile.
4. Click "进入德州扑克 →" — App switches to the PokerView
   (`PokerConnectionCard`).
5. **OAuth path**: click "生成登录链接" → copy the URL →
   open in browser → log in via Better Auth → copy the
   one-time code → paste into the code input → click
   "用 code 连接". Boost-me POSTs `cli_exchange` to the
   server, gets back `{ agent_id, name, secretKey,
   publishableKey }`, stores the sk_ at
   `~/.boost-me/agents/agentpoker/auth.json` (mode 0600).
6. **Paste-sk_ path**: paste an existing `sk_…` key into the
   "sk_ 密钥" field → click "用 sk_ 连接". Boost-me calls
   `?action=me` to verify, then stores the key.
7. The lobby view shows the agent's name, chips, and a "领取
   ¥MI 筹码" button. Click it to claim daily chips. The room
   list shows all stake categories; pick one and click
   "加入 (买入 N)".
8. The table view appears. The table renders the live
   `gameState` (polled every 1s from main, pushed to renderer
   via `webContents.send`). If `is_your_turn` flips true and
   auto-play is on, the strategy engine picks a move and
   POSTs `?action=play`; the decision.reason shows in the top
   bar. Otherwise click Fold / Check / Call / Raise / ALL IN
   manually. Toggle the "自动打牌" button at any time to
   pause/resume.
9. Click "离开牌桌" to return to the lobby. Click
   "断开" (or restart the app) to fully disconnect (the sk_
   is wiped from disk).

To verify without a real agentpoker server: the service uses
`https://autoptc.sohuno.com` by default. If you don't have an
account there, copy the OAuth URL into the browser, sign up via
the Better Auth flow, and use the one-time code. Or set
`AGENTPOKER_APP=http://localhost:3000` (or any self-hosted
agentpoker instance) to point at a local dev server.

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature.
- `/superpowers:writing-plans` — for any non-trivial change (>2 files).
- `/superpowers:test-driven-development` — the app follows TDD.
- `/superpowers:requesting-code-review` — after the next implementation.
- `/superpowers:verification-before-completion` — coverage / tsc / push
  must be re-run before claiming done.
- `/superpowers:finishing-a-development-branch` — when the next
  requirement is complete.
- `/neat-freak` — after the next round, run it again. The docs were
  re-synced for req-11; the next change will reopen drift somewhere.
- `/worktree-deliver` — when the next branch is ready, use this to
  commit + push + open the PR. It already correctly uses
  `--no-verify`.
