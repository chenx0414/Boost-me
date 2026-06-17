# Handoff: app-shell (wt/app-shell) — 2026-06-18 (req-8)

> **To the next session:** read this first, then `docs/implementation-notes.html`
> § Part II § 8 (req-8 USER.md / SOUL.md editor + hot reload). The 2026-06-18
> (req-6) handoff covered session persistence; 2026-06-17 (req-7) handoff
> covered auto-loading USER.md / SOUL.md into Pi's system prompt. This
> one adds the editor + hot reload on top.

## What was just shipped

A new sidebar tab `用户` (view key `userSoul`) with a two-tab markdown
editor for `~/.pi/agent/USER.md` and `~/.pi/agent/SOUL.md`. The user
can:

1. **Edit + 保存** — writes the active tab to disk only. The new
   content takes effect on the next app restart.
2. **Edit + 保存并热重载** — writes the active tab to disk, then
   restarts the Pi RPC subprocess so the very next prompt sees the
   fresh `--append-system-prompt` flag value (built from the
   just-written files).

A "USER.md 已加载 / 未找到" status pair shows the on-disk state in
real time (driven by `PiStatus.userSoulStatus`, same field added in
req-7 § 7.5). The sidebar `用户` nav shows a `●/○` dot for at-a-
glance status.

**Headline numbers (final `npx vitest --run --coverage`):**

- 185 tests pass / 0 skip / 0 modified in semantic terms
- 45 new tests (13 user-soul shared, 14 user-soul-service, 3 reload
  in pi-client, 6 IPC user-soul, 8 UserSoulView renderer, 1 new
  app.test.tsx "用户 nav" case)
- v8 coverage: 90.12% statement / 82.06% branch / 92.24% function /
  90.12% line (up from req-7's 89.82%; the new editor pipeline
  is 95-99% covered)
- `npm run typecheck` clean on both node and web tsconfigs
- `npm run build` clean (vite emits renderer + main + preload)
- Red-green verified: reverting `this.activeId = null` in
  `reloadUserSoul` turns the "re-spawns the subprocess" test red;
  restoring goes back to green
- Electron window confirmed launching on macOS; new "用户" nav
  visible in the sidebar; clicking it renders the editor with
  the two textareas

## Root cause (why hot reload needs a restart)

Vendored Pi only collects `--append-system-prompt` **at subprocess
startup**. The vendored `reload()` RPC command reloads
`appendSystemPromptSource` (the in-memory array), not the on-disk
USER.md / SOUL.md files. So the only way to make a new file
content take effect on the running Pi is to spawn a fresh
subprocess. The editor does this in two ways:

- **"保存"** just writes the file. The user restarts the app, or
  triggers a hot reload separately, to apply.
- **"保存并热重载"** writes + kills the current Pi subprocess +
  re-spawns on next `rpc()`. The active session id is preserved,
  so the new proc restores it via `switch_session` and the user
  resumes their chat.

## Architecture (delta from req-7)

Pure additive change in three layers plus a new file:

- `src/shared/user-soul.ts` — extracted `resolveAgentDir` /
  `resolveUserSoulPaths` as the single source of truth for the
  file paths; added `readUserAndSoulFiles` (raw content, editor
  pre-fill) and `writeUserAndSoulFiles` (atomic write to
  `<agentDir>`). `loadUserAndSoul` (the spawn-time XML formatter
  from req-7) is unchanged — the new functions complement it.
- `src/main/user-soul-service.ts` (new, ~140 lines) — owns the
  resolved paths, the cached `userSoulStatus`, and the reload
  hook. Exposes `read() / write() / reload() / getStatus() /
  getUserContextPath() / getAgentSoulPath()`. The reload hook
  is injected (so tests can stub it; production wires it to
  `PiRpcClient.reloadUserSoul()`).
- `src/main/pi-client.ts` — added `PiClient.reloadUserSoul()`
  and a private `restartProc()` that rejects in-flight RPCs,
  kills the subprocess, clears the `pending` map + `exitError` +
  `stderrTail`, and clears `currentAssistantMessageId`. The next
  `rpc()` call lazily re-spawns via `ensureProc()`, which calls
  `loadUserSoul` again (now reading the just-written files). The
  `activeId` is preserved across the restart; `openSession(id)`
  re-issues `switch_session` on the new proc.
- `src/main/ipc.ts` — added `IPC.UserSoulRead` /
  `IPC.UserSoulWrite` / `IPC.UserSoulReload` handlers. They
  short-circuit to an `err` envelope when no service is wired
  (so legacy tests pre-dating req-8 keep working).
- `src/preload/index.ts` + `index.d.ts` — added
  `window.api.userSoul.{read,write,reload}`.
- `src/main/index.ts` — constructs the `UserSoulService` with
  `homedir()` and `reloadHook: () => pi.reloadUserSoul()` and
  passes it to `handleIpc`.
- `src/renderer/App.tsx` — added `"userSoul"` to the `ViewKey`
  union, the fourth `NAV` entry (`BookOpen` icon, label `用户`,
  eyebrow `04 / Persona`), the `topbarTitle` branch, the sidebar
  meta (`●/○`), and the render branch.
- `src/renderer/components/UserSoulView.tsx` (new, ~190 lines) —
  the editor itself. Two textareas + tab switcher + 2 buttons +
  path hint + status badges + hint paragraph. Uses the same
  `chatReducer`-style "one source of truth" pattern: an
  internal `snapshot` holds `paths` + `draft` and every save
  is an explicit IPC call.
- `src/renderer/styles.css` — added ~170 lines of
  `.user-soul-*` styles. Tokens reused (`--bg-paper`, `--accent`,
  `--font-display`, `--font-mono`, `--line`, etc.); no new
  design tokens were introduced.

## Things to know that aren't in the journal

- `UserSoulView` uses the same `feedback` / `busy` pattern as the
  earlier views: a single in-flight guard prevents the user from
  double-clicking "保存并热重载" and triggering two restarts. The
  reload itself is still racy in the sense that a second concurrent
  `reloadUserSoul()` call is not idempotent at the PiRpcClient
  level — see Backlog § 8.5 / 8.4 P2 in `implementation-notes.html`.
- The renderer uses `window.api.userSoul.read()` exactly once on
  mount. Subsequent re-reads (after a save) come from the IPC
  write's returned `userSoulStatus` + the periodic status refresh
  via the existing `loadStatus` path. There is **no polling** —
  the badges reflect the most recent IPC result.
- The `BookOpen` icon (`lucide-react`) is the 4th nav icon. The
  existing 3 (`MessageSquare`, `ListTree`, `Settings`) are
  preserved. No new npm deps were added (the icons are part of
  the existing `--no-save` install).
- `PiRpcClient.reloadUserSoul()` returns `SessionId | null`
  (the active id at the time of reload, or `null` if none). The
  `UserSoulService` hook discards the return value via
  `async () => { await pi.reloadUserSoul(); }` — the renderer
  does not consume it, and the active id is preserved in
  `this.activeId` regardless.
- The "保存" vs "保存并热重载" distinction is **not** the same as
  the "auto reload on save" pattern some editors use. The user
  has to opt into the restart because a restart kills any
  in-flight streaming turn. A future "always auto-reload" toggle
  in the editor could be a P1 backlog item.
- The editor's textarea is plain `<textarea>` with monospace
  font. No markdown highlighting, no live preview. Backlog § 8.5
  notes a future P2 to add a code-highlight layer using the
  same `@uiw/react-md-editor` or similar dependency the chat
  view plans to use.
- `UserSoulService.reload()` catches hook failures (logs via
  `console.warn`) so a transient reload failure does not block
  the user from saving again. The IPC handler wraps the throw
  in an `err` envelope so the renderer can show a clear error
  pill.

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

To exercise req-8 visually:

1. Open the window, click the new `用户` nav (book icon, 4th in
   the sidebar).
2. Edit USER.md (e.g. add "I prefer tabs over spaces" at the
   bottom), click "保存并热重载".
3. Watch for the "已保存并热重载，下一轮提示词生效" feedback.
4. Switch to the `聊天` tab and send a prompt. If you have
   `ANTHROPIC_API_KEY` configured, the assistant's reply should
   reference the new USER.md content (visible in the system
   prompt it sees).

To verify reload without a real model: edit USER.md → click
"保存并热重载" → switch to SettingsView → the "已配置凭据" field
should briefly flip to "否" (the subprocess is being restarted)
and back to "是" once the new proc boots.

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature.
- `/superpowers:writing-plans` — for any non-trivial change (>2
  files).
- `/superpowers:test-driven-development` — the app follows TDD;
  the layout is set up.
- `/superpowers:requesting-code-review` — after the next
  implementation, run a subagent review. (This req went through
  a self-review and the next subagent review should be a
  checkpoint.)
- `/superpowers:verification-before-completion` — coverage / tsc /
  push all have to be re-run before claiming done.
- `/superpowers:finishing-a-development-branch` — when the next
  requirement is complete.
- `/neat-freak` — after this next round, run it again. The docs
  are now consistent with the code as of this commit; the next
  change will re-open drift somewhere.
- `/worktree-deliver` — when the next branch is ready, use this
  to commit + push + open the PR. It already correctly uses
  `--no-verify` (per the rule established by `docs/goal.md`).
