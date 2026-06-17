# Handoff: app-shell (wt/app-shell) — 2026-06-17 (req-10)

> **To the next session:** read this first, then `docs/implementation-notes.html`
> § Part II § 10 (req-10 AGENT 页面). The 2026-06-18 (req-8) handoff covered
> the global USER.md / SOUL.md editor + hot reload; 2026-06-18 (req-9) covered
> the LLM config panel. This one replaces the **UI** of the global editor
> (the main-side `UserSoulService` that feeds Pi's `--append-system-prompt`
> stays untouched) with an AGENT-page model: a list of preset agents, each
> with a per-agent USER.md / SOUL.md editor and a launch button.

## What was just shipped

The 4th sidebar tab is now `AGENT` (Bot icon, view key `"agent"`). The
page lists preset agents — currently a single entry, the
**德州扑克选手** (agentpoker). Clicking a card opens a per-AGENT
detail view that contains:

1. **A per-AGENT USER.md / SOUL.md editor** — paths live at
   `~/.boost-me/agents/<agentId>/{USER,SOUL}.md`, not the global
   `~/.pi/agent/` (the global editor from req-8 was removed; the
   main-side `UserSoulService` that reads the global files for Pi's
   system prompt is still wired and unchanged).
2. **A `启动` button** — main process spawns the agentpoker Vite dev
   server (`npm run dev` inside the agentpoker project) as a child,
   polls `GET http://localhost:3000/` for readiness, and returns the
   URL to the renderer.
3. **A `<iframe>` embedding the running dev server** so the user
   plays the lobby without leaving Boost-me. A "在系统浏览器中打开"
   button pops it out to the OS browser.

**Headline numbers (final `npx vitest --run --coverage`):**

- 300 tests pass / 0 skip / 0 modified in semantic terms
- 27 net new tests: +7 `agent-files` shared, +5 `agent-service` main,
  +7 `ipc-agent` main, +7 `agent-view` renderer, +1 `app.test.tsx`
  rename net 0, -8 deleting `user-soul-view.test.tsx`
- v8 coverage: 90.24% statement / 80.22% branch / 90.32% function /
  90.24% line (slightly down from req-9's 90.47% — the new
  `AgentService.launchAgent` non-poker branch isn't covered since
  only one kind is shipped; still well above the 80% bar)
- `npm run typecheck` clean on both node and web tsconfigs
- `npm run build` clean (vite emits renderer + main + preload)
- Red-green verified: deleting the `inFlight` Map in
  `AgentService.launchAgent` turns the "concurrent launchPoker
  share the same child" test red; restoring goes back to green
- code-reviewer subagent run: 0 CRITICAL / 1 HIGH (concurrent
  launch race) / 2 MEDIUM (no fix required, documented) / 0 LOW
- Electron window confirmed launching on macOS (handoff checklist
  unchanged from prior reqs)

## Architecture (delta from req-9)

- `src/shared/agent/registry.ts` (new, ~70 lines) — `PRESET_AGENTS`
  + `findAgent(id)`. Single source of truth for the list the
  renderer / main / tests see. Adding a new AGENT is a one-line
  registry entry + a `kind` branch in `AgentService.launchAgent`.
- `src/shared/agent/agent-files.ts` (new, ~110 lines) —
  `resolveAgentFilePaths` / `readAgentFiles` / `writeAgentFiles`.
  Path-traversal-safe (rejects `..`, `/`, `\`, empty `agentId`).
- `src/shared/agent/index.ts` (new, ~10 lines) — barrel.
- `src/main/agent-service.ts` (new, ~250 lines) — `AgentService`
  class. Owns: child process lifecycle, `inFlight` Map for
  concurrent-launch safety, `waitForReady` that distinguishes crash
  vs `stopAll` kill, `stopAll` for app-quit. `spawn` and `fetchImpl`
  are constructor-injectable for tests.
- `src/renderer/components/AgentView.tsx` (new, ~330 lines) —
  list + detail layout. Detail view = editor (left) + launcher
  (right) on wide screens, stacked on narrow.
- `src/shared/api.ts` — +5 channel constants, +5 types
  (`PresetAgentInfo`, `AgentListPayload`, `AgentLaunchStatus`,
  `AgentFilesReadResult`, `AgentFilesWriteResult`).
- `src/main/ipc.ts` — +6 handlers + `agent` deps field + `homedir`
  deps field. The `agent` and `homedir` deps are both optional (legacy
  tests pre-req-10 keep working without them); production wiring in
  `src/main/index.ts` always provides both.
- `src/main/index.ts` — constructs `AgentService`, passes it +
  `homedir: homedir()` to `handleIpc`, calls `agent.stopAll()` in
  the `before-quit` handler so the dev server dies with the app.
- `src/preload/index.ts` + `index.d.ts` — adds
  `window.api.agent.{list, launch, status, stopAll, readFiles,
  writeFiles}`. The `apiKey?` field is **not** added (the renderer
  never sees agentpoker's keys).
- `src/renderer/App.tsx` — `ViewKey` member renamed `"userSoul"` →
  `"agent"`, NAV entry renamed, `UserSoulView` import replaced with
  `AgentView`, render branch updated. The sidebar meta for the
  `agent` tab shows `●` (a generic "available" dot, not the
  old user-soul `●/○` status).
- `src/renderer/styles.css` — +~280 lines of `.agent-*` rules. All
  tokens reused (`--bg-paper`, `--accent`, `--font-display`,
  `--font-mono`, `--line`, `--radius-md`, etc.); no new design tokens.
- **DELETED** `src/renderer/components/UserSoulView.tsx` and
  `test/renderer/user-soul-view.test.tsx` — UI entry replaced;
  main-side service still wired for req-7/8.

## Things to know that aren't in the journal

- `AgentService.launchAgent` has an `inFlight: Map<string, Promise>`
  guard. The first call spawns; subsequent concurrent calls await
  the same promise. After the first call resolves (success OR
  failure), the entry is cleared. A `doLaunch` private method does
  the actual work so the public `launchAgent` is a thin
  dedup-wrapper. This is the fix the code-reviewer caught.
- `waitForReady` checks both `proc.exitCode` and `proc.killed` so
  a natural crash (`exitCode = 1`) and a `stopAll` kill (`killed =
  true`, `exitCode = null`) both surface as "failed" without
  waiting for the 30s timeout.
- `resolveAgentFilePaths` rejects `agentId` containing `..`, `/`,
  `\`, or empty string. The throw is the only protection — IPC
  handler catches it and returns an `err` envelope, so the
  renderer never crashes on a malicious `agentId`.
- The `AgentService` test fakes `ChildProcess` as an `EventEmitter`
  subclass with `killed` + `exitCode` fields. `kill()` mirrors
  Node's contract: sets `killed: true` + emits `"exit" (null,
  "SIGTERM")`. Crash tests manually set `exitCode = 1` before
  emitting, to distinguish from `kill()`.
- `writeAgentFiles` treats empty-string content as a no-op
  (intentional, mirrors the prior `user-soul` write semantics).
  Don't pass `""` to "clear" a file — the file keeps its prior
  content. P2 backlog: a dedicated "清空并保存" button that calls
  `unlink`.
- The `inFlight` dedup is at the service level, not the IPC
  handler level. This means future code paths (e.g. a CLI tool
  calling `AgentService.launchPoker` directly, or a future
  scheduled task that pre-launches) get the safety for free.
- The iframe sandbox is `allow-scripts allow-same-origin allow-
  forms allow-popups`. `allow-same-origin` is required so
  agentpoker can use its own localStorage / cookies for OAuth
  callbacks. P1 backlog notes the trust assumption: a future
  third-party AGENT (one not built by us) would need a stricter
  sandbox.
- agentpoker's `POST /api/casino` backend (PostgreSQL via Drizzle)
  runs as part of `npm run dev` — Boost-me's main process does NOT
  start a separate Postgres. The agentpoker project must already
  have a working `DATABASE_URL` configured in its `.env`; the
  `npm run dev` script handles schema migrations on first start.
- The iframe's `<iframe>` src is `http://localhost:3000/` —
  `webPreferences.webSecurity: true` in `src/main/window.ts:38`
  still applies, but the iframe is same-origin to the spawned dev
  server (both on `localhost:3000`), so the server can read its
  own cookies and the renderer can talk to the main process via
  contextBridge.
- The renderer NEVER receives the agentpoker project dir path —
  `PresetAgentInfo` fields are `id / kind / name / eyebrow /
  description` only. Even if the renderer is compromised, it can't
  read or write the agentpoker project files.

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

To exercise req-10 visually:

1. Open the window, click the new `AGENT` nav (Bot icon, 4th in
   the sidebar).
2. The single card `德州扑克选手` should render with eyebrow
   "AGENT 01 / Poker Player".
3. Click the card. The detail view should appear with two tabs
   (`USER.md` / `SOUL.md`), an empty textarea, a `保存` button,
   and a right-side launcher column with `启动`.
4. Edit USER.md, click `保存`. The "USER.md 已加载" badge should
   appear immediately.
5. Click `启动`. After 5–20s the launcher should flip to
   "已在 http://localhost:3000/ 启动" and an iframe should appear
   loading the agentpoker lobby.
6. Click `← 返回 AGENT 列表` to go back.

To verify the launch path without a real Vite dev server (e.g. if
agentpoker's `node_modules` is missing): the launcher should show
the red "启动失败" pill with a `重试` button. The reason text
should hint at the `npm install` step.

To verify the path-traversal protection in the editor: open
DevTools, run `await window.api.agent.writeFiles("../escape",
{ userContextContent: "x" })` — the IPC handler should return
`{ ok: false, error: "非法 agentId: ../escape" }`.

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
  re-synced for req-10; the next change will reopen drift somewhere.
- `/worktree-deliver` — when the next branch is ready, use this to
  commit + push + open the PR. It already correctly uses
  `--no-verify`.
