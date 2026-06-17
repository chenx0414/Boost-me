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
- **Erasable TypeScript only** (no `enum`, no `namespace`, no parameter
  properties) — `tsconfig.node.json` (the node config) extends
  `@electron-toolkit/tsconfig/tsconfig.node.json` which sets
  `isolatedModules: true`. The vite build is what strips type syntax.

### 3. Testing

- TDD: Write tests first
- 80% minimum coverage (verified with `vitest --coverage`)
- Unit tests for utilities
- Integration tests for IPC handlers (use a fake `IpcMainLike`)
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

- Any code that mutates `PiRpcClient.activeId` must go through the `opChain`
  promise (see `src/main/pi-client.ts`). Skipping it reintroduces a race the
  subagent review caught and fixed.

### 6. Pi sessionId reconciliation

- Pi assigns its own sessionId (UUID) on first `new_session` / `prompt`.
  The client must use **only** Pi's id — never a local placeholder — when
  publishing a session to the renderer. The previous design minted a local
  8-hex id and let `listSessions` later "promote" Pi's id alongside it,
  which left a ghost entry per click and turned each + New into +2.
- `createSession` awaits `new_session` + `get_state` and uses
  `state.sessionId` (or the file-stem fallback) as the only metadata id.
  No local placeholder, no fire-and-forget.
- `listSessions` also migrates any pre-existing local-id entry that
  `activeId` still points at, so legacy ghosts from pre-fix runs are
  cleaned up on the next list call instead of accumulating.
- Never hard-code a session id in code paths that talk to Pi — always
  look it up in `metadata`.

### 7. Per-turn assistant message id

- The renderer reducer keys chat bubbles by `ChatUpdateEvent.messageId`.
  That id MUST be unique per assistant turn — using a deterministic
  per-session id (e.g. `${activeId}-assistant`) makes the second turn's
  `finalContent` overwrite the first turn's bubble. `PiRpcClient` tracks
  `currentAssistantMessageId` (set on `turn_start`, cleared on
  `message_end` / `turn_end`, reset on `openSession` / `deleteSession`).
  Don't reintroduce the deterministic fallback as the default — keep it
  as a last-resort when no turn boundary has been seen yet.

### 8. USER.md / SOUL.md auto-loading (req-7)

- `PiRpcClient` accepts a `userSoulConfig: { homedir, agentDir?, logger? }`
  option. When set, `ensureProc` runs `loadUserAndSoul(userSoulConfig)`
  and appends `--append-system-prompt <blocks>` to the spawn argv if any
  blocks were discovered. **Do not change the spawn argv shape when
  removing `userSoulConfig`** — legacy callers (tests, hot-reload paths)
  must keep the bare `[cli, "--mode", "rpc"]` shape.
- Vendored Pi is **not** modified to do this auto-loading. The app-shell
  injects the content via the existing `--append-system-prompt` flag
  (collected by `packages/coding-agent/src/core/resource-loader.ts` and
  injected by `buildSystemPrompt`). If you need richer injection
  (per-turn reload, project-cwd override), go through
  `loadUserAndSoul` in `src/shared/user-soul.ts`, not by patching Pi.
- Discovery order, XML-block format, and read-error behaviour are
  frozen by the spec — see
  `docs/superpowers/specs/2026-06-17-req-7-user-soul-design.md` § 4–7.
  Tests in `test/shared/user-soul.test.ts` and the req-7 block in
  `test/main/pi-client.test.ts` lock them down.
- `PiStatus.userSoulStatus` (optional field on
  `src/shared/api.ts`) exposes `{ hasUserContext, hasAgentSoul }` to the
  renderer for future SettingsView / sidebar badges. Additive only —
  legacy consumers ignore it.

### 9. USER.md / SOUL.md editor + hot reload (req-8)

- The editor lives in the new sidebar tab `用户` (view key `userSoul`).
  It is implemented as `UserSoulView` in
  `src/renderer/components/UserSoulView.tsx`. The view pre-fills two
  textareas from `window.api.userSoul.read()` and writes back via
  `window.api.userSoul.write(...)` (per-tab, so saving SOUL.md does not
  clobber USER.md). All Chinese strings and testids used in
  `app.test.tsx` (e.g. `getByLabelText("用户")`,
  `getByTestId("user-soul-view")`) are part of the contract — do not
  rename without updating both files in one commit.
- The main-process pipeline is `UserSoulService` in
  `src/main/user-soul-service.ts`. It owns the resolved file paths,
  the cached `userSoulStatus`, and the reload hook. The renderer's
  status badges read from `PiStatus.userSoulStatus` — keep them in
  sync via a re-derive on every read/write/reload (the service does
  this automatically; the renderer just consumes the snapshot it
  receives).
- The hot reload is a **subprocess restart**, not a per-turn injection.
  Vendored Pi only collects `--append-system-prompt` at startup, so
  the only way to make new USER.md / SOUL.md content take effect is
  to spawn a fresh proc with the new flag value. `PiRpcClient.reloadUserSoul()`
  kills the current proc, rejects in-flight RPCs, clears the
  in-memory `pending` map, and lets the next `rpc()` lazily re-spawn.
  `activeId` is preserved across the restart so the same session
  resumes; `openSession(id)` re-issues `switch_session` on the new
  proc to restore the leaf + history.
- Reload is best-effort: a failing hook is logged via
  `console.warn` and the service still returns the refreshed status.
  The user can always restart the app to recover.
- Shared helpers in `src/shared/user-soul.ts`:
  `loadUserAndSoul` (existing, spawn-time XML formatter) +
  `readUserAndSoulFiles` (raw content, editor pre-fill) +
  `writeUserAndSoulFiles` (atomic write to `<agentDir>`).
  `resolveAgentDir` / `resolveUserSoulPaths` are the single source
  of truth for path resolution — do not inline the path math
  elsewhere.

### 10. LLM config panel — visualization / add / delete / ping (req-9)

- SettingsView is a **3-tab** view (`状态` / `模型` / `关于`). The
  `模型` tab is `LlmConfigView` (new) inside the existing SettingsView
  — do NOT add a new sidebar nav item; reuse Settings as the entry
  point. Tab state lives inside SettingsView (no App.tsx change).
  `data-testid="settings-view"` is preserved, plus the new
  `settings-tab-status` / `settings-tab-llm` / `settings-tab-about`
  testids.
- The main-process pipeline is `LlmConfigService` in
  `src/main/llm-config-service.ts`. It owns the `models.json` /
  `auth.json` read+write, the ping dispatch (4 APIs: anthropic-messages
  / openai-completions / openai-responses / google-generative-ai),
  and the Pi-subprocess restart hook. The renderer never sees raw
  API keys — only `PiModel.hasCredential: boolean`.
- **`LlmConfigService.list()` MUST overlay `hasCredential` /
  `isUsingOAuth` / `isCustom` / `isHidden` / `baseUrl` onto every
  `PiModel`** by reading `auth.json` and `models.json` directly.
  Vendored Pi's `get_available_models` RPC does not return auth
  state or models.json membership, and the renderer depends on
  these flags for the OAuth hint, the `自定义` badge, and the
  ping baseUrl. Do NOT push this overlay into `PiRpcClient`
  (pi-client should not know about `auth.json` / `models.json`).
- 5 new IPC channels: `LlmConfigList` / `LlmConfigPing` /
  `LlmConfigUpsertProvider` / `LlmConfigDeleteProvider` /
  `LlmConfigActivateModel`. Each handler short-circuits to
  `err("LlmConfigService is not configured")` when the service is
  not wired (legacy tests). The contract test
  `test/main/ipc.test.ts > registers every invoke channel` is
  load-bearing — adding an IPC constant without its handler fails
  the suite.
- `PiRpcClient` got 4 new methods: `listAvailableModels` (wraps
  `get_available_models` RPC), `setActiveModel` (wraps `set_model`
  RPC), `getActiveModelInfo` (returns the cached
  provider/modelId/thinkingLevel), and `reloadModelsJson` (same
  pattern as `reloadUserSoul` — capture `activeId`, kill proc, lazy
  re-spawn, re-open session on the new proc). `restartProc` stays
  private; the service never calls it directly.
- `getStatus()` was fixed to return the **live** `provider` /
  `modelId` / `thinkingLevel` from the internal cache (was
  hardcoded `null` since req-1). The cache is updated on every
  `get_state` reply inside `listSessions` / `createSession`. The
  Settings 状态 tab's "已配置凭据" field was renamed to "Pi 已连接"
  to match the actual semantics ("proc is up", not "key configured").
- The OAuth login path (Claude Pro/Max, ChatGPT Plus, GitHub
  Copilot) is **not** implemented in-app — the UI shows a hint
  "去终端跑 `pi /login`". Adding OAuth flow is a P1 backlog.
- The ping API key is **resolved server-side** by `LlmConfigService`:
  `auth.json.credentials[<provider>].key` (api_key type) →
  `models.json.providers[<provider>].apiKey` → `missing_auth`.
  OAuth entries are deliberately **not** used as a ping key — OAuth
  providers go through the OAuth hint UI. The renderer never sees
  or sends the key. See `shared/llm-config/key-resolver.ts`.
- `auth.json` is written with mode `0600`. OAuth entries are
  preserved by both `setApiKey` (refuses to overwrite) and
  `deleteApiKey` (no-op). `models.json` writes are atomic (tmp +
  rename) and Zod-validated.

## Key Patterns

- **Build pipeline**: `electron-vite` (mirrors Hermes desktop). Three
  `tsconfig.*.json` files (root / node / web) replace the previous
  per-target ones. Vite emits to `out/` (not `dist/`). `externalizeDeps`
  is the default — main and preload keep their deps external.
- **Pi via RPC subprocess**: `PiRpcClient` in `src/main/pi-client.ts` spawns
  `packages/coding-agent/dist/cli.js --mode rpc` as a child process and
  speaks the JSONL protocol directly. The Electron main process **does not
  import `@earendil-works/pi-coding-agent`** — that package is ESM-only
  with an `exports` field that only declares `"import"`, which a CJS
  Electron main process cannot `require()`. The RPC subprocess uses
  whatever Node the user has on PATH.
- **IPC envelope**: every handler returns `ApiResult<T> = {ok: true, data} | {ok: false, error}`.
  The renderer never sees raw throws. See `src/shared/api.ts`.
- **opChain serialization**: `PiRpcClient.openSession` chains all opens through a
  single `opChain` promise to prevent concurrent calls from clobbering each
  other's `activeId`.
- **Session persistence**: `PiRpcClient` accepts a `sessionDir` option
  (computed in `index.ts` as `defaultSessionDir(homedir, cwd)` =
  `~/.pi/agent/sessions/--<encoded-cwd>--/`). The first
  `listSessions` of each process calls `loadFromDiskIfNeeded` to
  hydrate `metadata` + `history` from every `*.jsonl` so the sidebar
  shows all previously-persisted sessions. `openSession(id)` uses
  `switch_session` (Pi RPC) when `internal.sessionFile` is set, and
  `deleteSession(id)` calls `trash` (default: `trash` CLI with
  `unlink` fallback) and records a `deletedIds` tombstone so a failed
  trash does not resurrect the session on the next list. Never
  duplicate Pi's path-encoding logic; use `defaultSessionDir` /
  `encodeProjectDir` from `shared/sessions.ts`.
- **Chat reducer**: pure `chatReducer` in `src/shared/message-reducer.ts` is the
  single source of truth for the renderer's chat state.
- **Renderer view machine**: `App.tsx` owns a `view` state
  (`"chat" | "sessions" | "settings" | "agent"`) and renders
  exactly one of the four views. Adding a 5th view means: add a
  member to the union, add a nav entry to `NAV`, and add a render
  branch — not a separate route. Sidebar nav mirrors the same `view`
  state; the active item gets `aria-current="page"`.
- **ChatView imperative ref**: `ChatView` is wrapped in `forwardRef` and
  exposes `setText(text: string)` via `useImperativeHandle` so the
  `ChatEmptyState` hero pills can seed the composer without lifting
  `draft` state to `App`. Any new "seed the composer from outside" hook
  should go through the ref API, not by lifting state.
- **USER.md / SOUL.md loader**: `loadUserAndSoul` in
  `src/shared/user-soul.ts` is a pure helper that takes
  `{ homedir, agentDir?, logger? }` and returns
  `{ userContextFile?, agentSoulFile?, formattedAppend }`. The
  `formattedAppend` string is the exact value of the
  `--append-system-prompt` flag (USER + "\n\n" + SOUL when both
  present, "" when neither). Tests inject `homedir` as a tmp dir; the
  production caller (`src/main/index.ts`) passes `homedir()`.
  Logged warnings go through the injected `logger` (defaults to
  `console.warn`).

## Environment Variables

| Var | Purpose | Default |
|-----|---------|---------|
| `BOOST_ME_CWD` | CWD passed to Pi RPC subprocess for session storage | `process.cwd()` |
| `ANTHROPIC_API_KEY` | (optional) read by Pi's own auth layer | none |

Pi manages its own auth via `~/.pi/agent/auth.json`; see
`packages/coding-agent/docs/sdk.md` and `examples/sdk/09-api-keys-and-oauth.ts`.
Run `pi /login` once to populate.

## Build & Test

```bash
cd packages/app/electron-app
npm run build                    # electron-vite build all three targets
npm run typecheck                # tsc --noEmit on node + web
npx vitest --run                 # 265 tests (post req-9)
npx vitest --run --coverage      # + v8 coverage report (90.41% statement)
npx vitest --run test/main/pi-client.test.ts   # one suite
```

**Run the app locally**:

```bash
# First time only — build Pi:
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell
npm run build

# Launch the Electron window:
cd packages/app/electron-app
node_modules/.bin/electron .
```

The window should pop on macOS. If you change source, rerun `npm run build`
and relaunch (no HMR wired yet — that's a P2 backlog).

- Renderer tests **must** use the `// @vitest-environment happy-dom` pragma.
- Tests that need a fake `window.api` should **mutate** the existing
  `globalThis.window` in place (`window.api = …`), never replace the whole
  object — replacing breaks happy-dom's `document` reference and `waitFor`
  fails with "container is undefined".
- Tests for spawn-based code use a fake `ChildProcess` constructed in the
  test file (see `test/main/pi-client.test.ts` for the pattern).
- Every `git commit` and `git push` in this worktree **must** use
  `--no-verify`. The pre-commit `biome check` hook fails because the
  monorepo's `biome.json` lives at the root, three directories up from
  the worktree's package, and the worktree isn't a sibling of the
  monorepo root. See `docs/handoff/2026-06-18-app-shell-handoff-req5-plus2.md`
  for the full diagnosis.

## Dependencies

For Boost-me-specific deps, install only into the app subpackage:

```bash
npm install --ignore-scripts --no-save <deps> --prefix packages/app/electron-app
```

Always pass `--legacy-peer-deps` to bypass the vite 6/7 peer-dep conflict
in the monorepo. `--ignore-scripts` is mandatory: Electron's postinstall
downloads ~250MB of binary, and Pi's postinstall builds native modules.
Both will fail or be slow. After install, if you actually need the
Electron binary to launch, run `node node_modules/electron/install.js`
once.

Do not run root `npm install` from a worktree (see `AGENTS.md` "Multiple pi
sessions" rule).

**Renderer-only deps installed with `--no-save` (intentionally not in
`package.json`):**

- `lucide-react` — sidebar nav + chat-toolbar icons. Import named
  exports directly; tree-shaking handles the rest.
- `@testing-library/dom` — required peer dep of `@testing-library/react@16`.
  Without it, every renderer test file fails with
  `Cannot find module '@testing-library/dom'`.

If you `git add -A` after installing, you will also pick up a
`package-lock.json` inside the app subpackage. **Do not commit it** —
the deps are intentionally transient (`--no-save`); a tracked
`package-lock.json` would imply they are pinned dependencies and
contradict the `--no-save` policy.

**Never** add a direct dependency on `@earendil-works/pi-coding-agent` or
`@earendil-works/pi-ai` to the app's `package.json`. Pi is reached only via
the RPC subprocess.

## Deep-dive docs

- [`docs/goal.md`](docs/goal.md) — current development goal + acceptance criteria
- [`docs/implementation-notes.html`](docs/implementation-notes.html) — per-requirement journal
- [`docs/handoff/`](docs/handoff/) — session handoff docs (read first when resuming)
- [`docs/spec/`](docs/spec/) — design specs
- [`docs/goal存档/`](docs/goal存档/) — completed / archived goals
- [`docs/superpowers/specs/`](docs/superpowers/specs/) — design specs written via the
  brainstorming skill (currently: req-7 USER.md / SOUL.md, req-9 LLM config panel)
- `packages/coding-agent/docs/sdk.md` — Pi SDK reference
- `packages/coding-agent/docs/rpc.md` — RPC protocol reference (what `pi --mode rpc` speaks)
- `packages/coding-agent/examples/sdk/` — 13 worked SDK examples (start at `01-minimal.ts`)

## Renderer visual system

The renderer uses three Google Fonts loaded via `<link>` in
`packages/app/electron-app/src/renderer/index.html` (no npm dep):

- **Fraunces** (serif, italic axis) — display / titles / hero / brand
- **Geist** — body / UI / nav
- **JetBrains Mono** — ids, timestamps, status, counters (`№ 001` etc.)

When tweaking visuals, edit the tokens in `styles.css` (`:root` block) —
`--bg-*` / `--text-*` / `--accent*` / `--font-*` / `--radius-*` — rather
than touching component files. The message index (`№ 001` etc.) is a CSS
counter, not inline text: editing the message JSX will not change the
visible index.

## 11. AGENT page — preset agents (req-10)

The 4th sidebar tab (`AGENT`, `Bot` icon, view key `"agent"`)
replaces the prior `userSoul` editor. The new view is **a list of
preset agents** — currently a single entry (the 德州扑克选手, powered
by the agentpoker project) — and clicking a card opens a per-AGENT
detail view that contains:

- A per-AGENT `USER.md` / `SOUL.md` editor (path scoped to
  `~/.boost-me/agents/<agentId>/{USER,SOUL}.md`, NOT the global
  `~/.pi/agent/USER.md`). The global `UserSoulService` (req-7/8)
  still feeds Pi's `--append-system-prompt` — the per-AGENT files
  customize the agent's persona, not Pi's.
- A `启动` button that asks the main process to spawn the agent
  (agentpoker's `npm run dev` today; future agents register a new
  `kind` and the launcher dispatches).
- A `<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups">`
  that embeds the running dev server once it's reachable.

Key contracts:

- **AGENT 列表 = 静态 registry.** `src/shared/agent/registry.ts`
  exports `PRESET_AGENTS: readonly PresetAgent[]`. renderer / main /
  tests all read this single source. Adding a new agent = append one
  entry + add a `kind` branch in `AgentService.launchAgent`.
- **`AgentService` owns the launch pipeline**, with a per-id
  `inFlight: Map<string, Promise<…>>` so concurrent `launchPoker()`
  calls share the same child. `waitForReady` distinguishes natural
  crash (`proc.exitCode !== null`) from `stopAll`-induced kill
  (`proc.killed === true`) so deliberate shutdown doesn't surface as
  a 30s "failed" timeout.
- **Pre-flight check runs BEFORE spawn** (`checkProjectPreflight` in
  `src/shared/agent/agent-files.ts`). Verifies (1) projectDir exists,
  (2) `package.json` is present, (3) `node_modules/` is present
  (the original cold-start 127 bug), and (4) the project's `.env*`
  declares every entry in `agent.requiredEnvVars`. Failures return
  a structured `ProjectPreflightError` rendered as a numbered
  remediation list ("请先运行 `cd <dir> && npm install`") instead
  of a 30s-wait + opaque exit code. The check is also exposed as a
  pure helper so IPC handlers and future "AGENT health" UIs can
  reuse it.
- **`src/shared/agent/agent-files.ts` is the single helper** for
  per-AGENT file I/O — path resolution (`resolveAgentFilePaths`),
  read (`readAgentFiles`), write (`writeAgentFiles`). All three
  reject path-traversal `agentId` values (`..`, `/`, `\`, empty).
  IPC handlers call it directly; no `AgentFileService` is needed.
- **6 new IPC channels**: `agent:list` / `agent:launch` /
  `agent:status` / `agent:stop-all` / `agent:files:read` /
  `agent:files:write`. The `agent` service is optional in
  `handleIpc` deps (legacy tests pre-req-10 still pass without it);
  the handlers short-circuit to `err("AgentService is not configured")`
  when missing.
- **`UserSoulView` is gone**, but the main-side `UserSoulService` +
  the `user-soul:*` IPC channels remain. The Pi spawn path still
  reads the global `~/.pi/agent/{USER,SOUL}.md` — only the *editor UI*
  was removed. Do not delete `src/main/user-soul-service.ts`.
- **agentpoker is "完全复用" via iframe**, not via code embed. The
  reuse is user-perceived (the same lobby, the same `POST /api/casino`
  backend) rather than source-level. Replacing the iframe with a
  production-built artifact is a P2 backlog item.

Adding a new AGENT kind:

1. Append to `PRESET_AGENTS` in `src/shared/agent/registry.ts` with
   a new `kind` literal and any kind-specific config (projectDir,
   port, etc.).
2. Extend `AgentService.launchAgent` with a `case "yourKind":`
   branch that calls a kind-specific spawn helper.
3. Add a preset-specific card CTA text in `AgentView.tsx` if the
   kind warrants a different message. The shared editor + launcher
   layout stays as-is.
