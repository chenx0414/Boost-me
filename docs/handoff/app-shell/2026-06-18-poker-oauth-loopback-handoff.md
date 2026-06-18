# Handoff: app-shell (wt/poker-oauth-loopback) — 2026-06-18 (poker OAuth loopback)

> **To the next session:** read this first, then
> `docs/superpowers/specs/2026-06-18-poker-oauth-loopback-design.md` and
> `docs/implementation-notes.html` § Part III § 12 (req-11 poker
> client). The 2026-06-18 (req-8) handoff covered USER.md / SOUL.md
> editor + hot reload; the 2026-06-18 (req-11) poker client handoff
> (in `docs/handoff/`) is the parent of this work — read both.
> This handoff adds the OAuth loopback that req-11's P1 backlog
> pointed at.

## What was just shipped

One-click browser login for the poker agent. The user clicks
"用浏览器登录 agentpoker" in `ConnectionCard`; Boost-me spawns a
localhost HTTP listener on `127.0.0.1:<random>` and returns a
URL with `port=<random>&state=<csrf>` to the renderer. The
system browser opens that URL, the user completes the 搜狐
(Better Auth) login, agentpoker redirects to
`http://127.0.0.1:<port>/callback?code=...&state=...`, the
main process verifies `state`, exchanges the code via
`cli_exchange` for `sk_`, writes it to
`~/.boost-me/agents/agentpoker/auth.json` (mode 0600), and
pushes a `status` realtime event with
`connection: "connected"` — which the renderer uses to
auto-advance to the lobby. The user never has to copy/paste
a `sk_` again, and `sk_` still never leaves the main process.

**Headline numbers (state at the original 9-commit merge; the
review-fix commits that landed on top of it keep all numbers at
or above these):**

- 382 tests pass / 0 regressions (was 340 before this work)
- 9 commits on `wt/poker-oauth-loopback` for the original work
  (8 code + 1 spec); 3 additional review-fix commits on top
  (HIGH: server.on('error') resolves Promise; MEDIUM: remove
  dead PokerBuildOAuthUrl; MEDIUM: this handoff sync)
- v8 coverage on the 3 measurable core files:
  - `src/main/poker-client.ts` — 100% stmt / 100% fn / 71.25% branch
  - `src/main/poker-service.ts` — 94.58% stmt / 100% fn / 85.57% branch
  - `src/renderer/components/PokerView.tsx` — 86.98% stmt / 47.61% fn / 75% branch
  - all ≥ 80% statement; `preload/index.ts` is excluded by the
    vitest config (thin shim)
- `npm run build` (electron-vite build) clean — main 208.67 kB,
  preload 4.70 kB, renderer 664.23 kB / CSS 56.19 kB
- `npm run typecheck` clean on both node and web tsconfigs
- Manual smoke test: NOT yet executed in the live Electron
  window — the handoff recipient (human) does that step
  separately using the steps in § "How to launch the app"

## Root cause recap (why req-11's "copy/paste the code" flow failed)

req-11 shipped `PokerClient.buildOAuthUrl(state)` that
constructed `<server>/cli/connect?state=...` — it omitted
`port`. agentpoker's `/cli/connect` page (the Better Auth
landing for CLI agents) checks the query string for `port`
and, if absent, refuses to redirect back, rendering
"缺少连接参数" instead. Without the redirect, the user
is stranded on the agentpoker site with no way to return
the `code` to Boost-me — the previous "打开浏览器 → 复制
code → 粘贴回 Boost-me" flow required the user to read
`code=...` out of the URL bar. The fix: Boost-me must run
a localhost listener, hand agentpoker the port in the
query, receive the callback, validate the CSRF `state`,
and `cli_exchange` the code itself — all inside the main
process.

## Architecture (delta from req-11)

Pure additive change across four layers. No existing
public-API shape changed (the new `port` arg on
`PokerClient.buildOAuthUrl` is optional; legacy callers
keep working).

- `src/main/poker-client.ts` — `buildOAuthUrl(state, port?)`
  now appends `&port=<n>` when `port` is a positive integer.
  Everything else (base URL, query encoding, default
  behaviour) is unchanged. Tests in
  `test/main/poker/poker-client.test.ts` lock the new
  param down.
- `src/main/poker-service.ts` (~+119 lines) — adds:
  - `startOAuthLoopback(): Promise<ApiResult<{url, state}>>`
    — creates an `http.Server` listening on `127.0.0.1:0`,
    captures the system-assigned port, sets a 180s hard
    timeout, registers a `/callback` request handler, and
    resolves with the URL the renderer should `window.open`.
  - `cancelOAuthLoopback(): void` — user-initiated cancel
    (or programmatic teardown). Sends a `cancelled` phase
    event, clears the timeout, closes the server.
  - Private `handleOAuthCallback` — verifies `state`
    against the CSRF token, calls `PokerClient.cliExchange`
    on the `code`, writes the returned `sk_` to the
    poker auth file (mode 0600, via the existing
    `pokerStore`), and pushes a `status` event with
    `connection: "connected"`.
  - Private `cleanupOAuthLoopback` / `pushOAuthError` —
    tidy teardown. The `oauthLoopback` field holds
    `{server, port, state, timeout}` or `null`.
- `src/main/ipc.ts` — two new invoke handlers:
  `PokerStartOAuth` / `PokerOAuthCancel`. Both short-
  circuit to `err("PokerService is not configured")` when
  the service is not wired (legacy tests). The contract
  test `registers every invoke channel` is load-bearing.
- `src/preload/index.ts` + `index.d.ts` — adds
  `window.api.poker.startOAuth()` and
  `window.api.poker.cancelOAuth()`. `connectViaCode` and
  `connectViaKey` are still exposed (the manual paste-code
  path remains as a fallback).
- `src/shared/api.ts` — adds the two new IPC channel
  constants, `OAuthErrorReason` (string literal union:
  `"state_mismatch" | "code_missing" |
  "exchange_failed" | "timeout" | "listen_failed"`),
  and two new `PokerRealtimeEvent` members:
  `{ kind: "oauth_state"; phase: "waiting" | "cancelled" }`
  and `{ kind: "oauth_error"; reason: OAuthErrorReason;
  message: string }`.
- `src/renderer/components/PokerView.tsx` (~+122 lines) —
  `ConnectionCard` is rebuilt around a single OAuth button
  + waiting UI + cancel button + clipboard fallback. The
  "已选择/未选择" radio group is gone (the new flow is
  single-button). New testids: `poker-start-oauth`,
  `poker-oauth-waiting`, `poker-oauth-cancel`. The
  realtime subscription handles the two new event kinds
  and treats the existing `status` event with
  `connection === "connected"` as the lobby-advance
  trigger (replacing req-11's manual click-on-avatar
  pattern for the OAuth path).

## Things to know that aren't in the journal

- The HTTP server is on `127.0.0.1:0` (system-assigned
  port — the kernel picks an unused ephemeral port). No
  firewall concerns for a local loopback; the listener is
  bound to the loopback interface only, not `0.0.0.0`. The
  resolved port is the one Boost-me tells agentpoker in
  the `port=` query param, so the redirect back is always
  to the right place.
- 180s hard timeout. The OAuth listener auto-cleans if
  the user walks away from the browser tab. The timeout
  is also cleared by `cancelOAuthLoopback` and by a
  successful callback exchange — three teardown paths,
  all idempotent. The constant
  `OAUTH_LOOPBACK_TIMEOUT_MS` lives at the top of
  `poker-service.ts` for easy tuning.
- The renderer uses
  `window.open(url, "_blank", "noopener")`. If the system
  blocks the popup (some sandboxed Electron contexts,
  some browser-security configs), the renderer catches
  the rejection, falls back to
  `navigator.clipboard.writeText(url)`, and renders an
  error banner with the URL + a "已复制" pill. The user
  can paste the URL into a browser manually.
- The renderer subscribes to `IPC.PokerRealtimeState` and
  handles three new event shapes:
  - `oauth_state` with `phase: "waiting"` — flips
    `oauthWaiting = true`; the button becomes a "等待
    浏览器登录完成…" pill with a cancel button.
  - `oauth_state` with `phase: "cancelled"` — flips
    `oauthWaiting = false` and clears the error.
  - `oauth_error` with any reason — flips
    `oauthWaiting = false`, shows a red banner with
    `message`, and (for non-`cancelled` reasons) re-enables
    the button so the user can retry.
  - The existing `status` event with
    `connection: "connected"` is the auto-advance to the
    lobby. (The manual paste-code path still emits
    `status` for parity.)
- All req-11 security guarantees preserved: `sk_` is
  exchanged in main, written to
  `~/.boost-me/agents/agentpoker/auth.json` with mode
  0600, and **never** crosses the IPC boundary. The
  renderer never sees `secretKey` / `publishableKey` —
  the test `connectViaCode sanitizes the secretKey from
  the returned AuthInfo` still passes unchanged.
- The `oauthLoopback` field on `PokerService` is the
  single in-flight guard. A second
  `startOAuthLoopback` call hits the defensive
  `cleanupOAuthLoopback` at the top of the function
  before opening a new listener, so the previous
  listener is closed (and its port is no longer
  accepting connections) before the new one binds. The
  test `startOAuthLoopback called twice in flight
  cleans up the first listener` pins this contract.
- The 180s timeout is the wall clock from
  `startOAuthLoopback` returning. If the user pauses
  on the agentpoker login page for 3 minutes, Boost-me
  times out and the browser-side redirect lands on a
  closed listener — the callback handler returns
  `<h2>登录超时，请回到 Boost-me 重试。</h2>` and the
  user can click the OAuth button again. The
  `state_mismatch` page is similar.
- **Post-merge corrections (review-fix commits on top of
  the original merge).** The handoff above describes
  the state at the original 9-commit merge; the
  review-fix commits that landed on top of it
  tightened three things:
  - The `PokerBuildOAuthUrl` IPC channel, its
    `PokerBuildOAuthUrl` handler in `main/ipc.ts`, the
    `PokerOAuthUrl` type, the `buildOAuthUrl` bridge
    method in `preload/index.ts` and `index.d.ts`, the
    `FakePoker.buildOAuthUrl` override in
    `test/renderer/fake-api.ts`, and
    `PokerService.buildOAuthUrl` (the thin pass-through
    to the client) are all gone — the new
    `ConnectionCard` only uses `poker.startOAuth()`, so
    the helper chain was dead code. `PokerClient.buildOAuthUrl(state, port)`
    is the only remaining `buildOAuthUrl` and is still
    used by `PokerService.startOAuthLoopback`.
  - The 180s timeout does **not** help if the OAuth
    listener itself fails to start (Node emits an
    `error` event on the server before `listening`
    fires — file-descriptor exhaustion, IPv4 unavailable
    in a sandbox, etc.). The `server.on("error", ...)`
    handler now lives **inside** the
    `startOAuthLoopback` Promise constructor so the
    rejected `Promise<ApiResult<...>>` resolves with
    `{ ok: false, error: "启动 OAuth 监听器失败: ..." }`
    instead of hanging forever. The duplicate
    `pushOAuthError("listen_failed", ...)` push was
    removed in the same commit because the renderer
    already surfaces the error via the rejected
    `startOAuth` Promise (it sets the `poker-error`
    banner through the `setError` path in
    `startOAuth`). The test
    `server.on('error') inside the Promise resolves
    with an err envelope (no hung Promise on listen
    failure)` pins this contract.
  - The `OAuthErrorReason` string union (used by
    `oauth_error` realtime events) is exactly five
    values, each with one trigger:
    `state_mismatch` (callback's `state` query
    parameter doesn't match the CSRF token we minted),
    `code_missing` (callback's `code` query parameter
    is empty), `exchange_failed` (the
    `client.exchangeOAuthCode(code)` call returned an
    `err` envelope), `timeout` (the 180s window
    elapsed with no callback), `listen_failed` (the
    `server.on("error")` branch above).

## How to launch the app (local smoke test)

Same boot path as prior handoffs:

```bash
# 1. Build Pi (once, only if you haven't yet on this worktree):
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-poker-oauth-loopback
npm run build

# 2. Build the app:
cd packages/app/electron-app
node_modules/.bin/electron-vite build

# 3. Launch the window:
node_modules/.bin/electron .
```

To exercise the new OAuth loopback visually:

1. Open the window, click the `AGENT` sidebar tab.
2. Click the `德州扑克选手` card → click `进入德州扑克 →`.
3. `ConnectionCard` shows the single
   `用浏览器登录 agentpoker` button. Click it.
4. The system browser opens
   `https://autoptc.sohuno.com/cli/connect?port=...&state=...`.
5. Complete the 搜狐 OAuth flow. The browser redirects
   to `http://127.0.0.1:<port>/callback?code=...&state=...`.
6. Boost-me's `ConnectionCard` shows `等待 浏览器登录完成…`
   during steps 4-5 and auto-advances to the lobby view
   on success.
7. Check `~/.boost-me/agents/agentpoker/auth.json` — the
   `sk_` should be present, file mode `0600`.

Failure modes to verify (each is its own assertion):

- **Popup blocked.** Close all popups, click the button
  again. Electron should open the URL via the OS default
  browser (it usually does — Electron's `window.open`
  defers to the OS). If you see the clipboard-fallback
  banner, paste the URL into a browser manually.
- **Cancel mid-flow.** Click the OAuth button, then the
  cancel pill that replaces it. The `oauth_state` event
  with `phase: "cancelled"` should reset the button.
- **State mismatch.** Tweak the URL in the browser to
  flip a `state` byte, hit enter. The main process
  should push `oauth_error` with `reason: "state_mismatch"`
  and the renderer should show the red banner.

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next
  feature (per the developer policy). The
  `docs/superpowers/specs/2026-06-18-poker-oauth-loopback-design.md`
  is the latest in the brainstorming lineage.
- `/superpowers:writing-plans` — for any non-trivial
  change (>2 files). The OAuth loopback plan was 9
  commits; the next poker iteration (LLM-driven
  decisions, P1 in the req-11 backlog) will likely
  need the same planning depth.
- `/superpowers:test-driven-development` — this branch
  is 100% TDD. 42 new tests across
  `poker-client.test.ts` (14) /
  `poker-service.test.ts` (21+) / `poker-view.test.tsx`
  (7) / `ipc.test.ts` (2). The layout is set up.
- `/superpowers:requesting-code-review` — after the
  next implementation, run a subagent review. (This
  branch went through self-review only.)
- `/superpowers:verification-before-completion` —
  coverage / tsc / build / push all have to be re-run
  before claiming done.
- `/superpowers:finishing-a-development-branch` —
  when the next requirement is complete.
- `/neat-freak` — after this next round, run it again.
  The docs are consistent with the code as of this
  commit; the next change will re-open drift somewhere.
- `/worktree-deliver` — when the next branch is ready,
  use this to commit + push + open the PR. It already
  correctly uses `--no-verify` (per the rule
  established by `docs/goal.md`).
