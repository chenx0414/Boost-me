# CLAUDE.md

This file provides guidance to Claude Code when working on **Boost-me** — a desktop shell built on top of the Pi coding-agent runtime. This repository is a Pi monorepo with a Boost-me memory package at `packages/memory`.

## Package Map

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

Additional packages:
- `packages/ai`: provider/model facade.
- `packages/agent`: core agent runtime.
- `packages/coding-agent`: CLI, sessions, extensions, packages, TUI integration.
- `packages/memory`: Boost-me native L0-L3 memory package and Pi extension.
- `packages/tui`: terminal UI primitives.

## Commands

- Install/update dependencies with `npm install --ignore-scripts`.
- After code changes, run `npm run check`.
- Do not run `npm run build`, `npm test`, or `./test.sh` unless the user asks.
- For package-scoped tests, run the specific package command or a specific Vitest file from that package.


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

## Memory Package Notes

- `packages/memory` is a Pi package (`pi.extensions`) that **vendors the host-neutral TdaiCore** from `@tencentdb-agent-memory/memory-tencentdb@0.3.6` into `packages/memory/src/tencent/` (54 .ts files, ~19k lines, marked `// @ts-nocheck` + VENDORED + `biome`/`ts-imports` ignored — DO NOT EDIT). The Pi-side adapter glue lives at `src/pi/` (PiHostAdapter implements TdaiCore.HostAdapter; PiLLMRunnerFactory + PiLLMRunner implement TdaiCore.LLMRunner, routed through `packages/ai` `completeSimple()`). Rebase procedure in `src/tencent/README.md`.
- The TdaiCore is host-neutral; the upstream `HostAdapter.hostType` union is `"openclaw" | "hermes" | "standalone"` (no "pi" option). Pi uses `"standalone"` and sets `RuntimeContext.platform="pi"` for Pi-specific behavior.
- The extension exposes 23 `memory_*` tools (single TdaiCore runtime). The CLI exposes 17 subcommands. See `packages/memory/CHANGELOG.md` for the rename table from the 22-tool v1 surface.
- Tool params are validated via `typebox/value`; handlers return `isError: true` on bad input rather than throwing.
- Runtime config: `BOOSTME_MEMORY_*` env vars translate to `MemoryTdaiConfig` via `toTdaiConfig()`; data defaults to `~/.pi/agent/memory`. Full env → field mapping in `packages/memory/README.md` §Configuration.
- `BOOSTME_MEMORY_LLM_PROVIDER` and `BOOSTME_MEMORY_LLM_MODEL` configure `PiLLMRunner`'s `packages/ai` model lookup (default `openai` / `gpt-4o-mini`). `BOOSTME_MEMORY_LLM_API_KEY` is optional; absent value lets `packages/ai` fall back to `getEnvApiKey(provider)`.
- `BOOSTME_MEMORY_BACKEND=tencent` is accepted for forward compatibility (recorded in `verify()`) but the actual store is local sqlite per spec A5; real VDB upload is a follow-up. `PiLLMRunner.enableTools=true` is a stub returning empty string (spec A1); use `FakeLLMRunnerFactory` in tests to inject canned LLM responses.
- `importFile` enforces workspace boundary (rejects paths outside `context.workspaceDir`) and caps imports at 1 MiB. Skill I/O enforces `[A-Za-z0-9._-]+` name whitelist.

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

## 11. AGENT page — preset agents (req-10 → req-11)

The 4th sidebar tab (`AGENT`, `Bot` icon, view key `"agent"`) shows
a list of preset agents — currently a single entry (the 德州扑克选手,
powered by the agentpoker project). Clicking a card opens a per-AGENT
detail view that contains:

- A per-AGENT `USER.md` / `SOUL.md` editor (path scoped to
  `~/.boost-me/agents/<agentId>/{USER,SOUL}.md`, NOT the global
  `~/.pi/agent/USER.md`). The global `UserSoulService` (req-7/8)
  still feeds Pi's `--append-system-prompt` — the per-AGENT files
  customize the agent's persona, not Pi's. The poker client's
  `PokerService` reads SOUL.md to drive its rule-based strategy
  engine (see § 12).
- A "进入德州扑克 →" button that hands off to the **PokerView**
  (req-11). The old iframe + Vite dev server launcher from req-10
  is **gone** — see § 12 for the new architecture.

Key contracts (per-AGENT editor + registry, unchanged across req-10/11):

- **AGENT 列表 = 静态 registry.** `src/shared/agent/registry.ts`
  exports `PRESET_AGENTS: readonly PresetAgent[]`. renderer / main
  / tests all read this single source. Adding a new agent = append
  one entry + (if a new kind) a `case` in `PokerService.launchAgent`.
- **`src/shared/agent/agent-files.ts` is the single helper** for
  per-AGENT file I/O — path resolution (`resolveAgentFilePaths`),
  read (`readAgentFiles`), write (`writeAgentFiles`). All three
  reject path-traversal `agentId` values (`..`, `/`, `\`, empty).
  IPC handlers call it directly; no `AgentFileService` is needed.
- **2 IPC channels** (per-agent editor only — req-11 dropped the
  `agent:launch / agent:status / agent:stop-all` channels):
  `agent:files:read` / `agent:files:write`. The `agent` service
  dep is gone from `HandleIpcDeps`; the file ops are pure
  helpers.
- **`UserSoulView` is gone**, but the main-side `UserSoulService` +
  the `user-soul:*` IPC channels remain. The Pi spawn path still
  reads the global `~/.pi/agent/{USER,SOUL}.md` — only the
  *editor UI* was removed. Do not delete
  `src/main/user-soul-service.ts`.

Adding a new AGENT kind (req-11 extension):

1. Append to `PRESET_AGENTS` in `src/shared/agent/registry.ts`.
2. Add a `case` in `PokerService.launchAgent(...)` (or whatever
   surface your agent needs).
3. Update the renderer to handle the new kind. The shared
   editor + "进入" button stays the same.

## 12. Poker client — Boost-me as a poker AGENT (req-11)

The AGENT page's "进入德州扑克" button opens a `PokerView` that
turns Boost-me into a real poker client talking to the **remote
agentpoker server** (default `https://autoptc.sohuno.com/api/casino`,
overridable via `AGENTPOKER_APP` env). The previous req-10 design
spawned agentpoker as a local Vite dev server + embedded it as an
iframe; req-11 reverses that — Boost-me connects to the real
server and renders the table locally with components copied
from `agentpoker-main/src/components/`.

Three-layer architecture:

```
┌──────────────────────────────────────────────────────┐
│ Renderer (Boost-me sandbox/contextIsolation)         │
│   PokerView (3 sub-views)                            │
│     ConnectionCard / LobbyView / TableView           │
│       ├── poker/{PokerTable,PlayerSeat,PlayingCard}  │
│       │     (copied from agentpoker-main)             │
│       └── onRealtimeState listener (push from main)   │
└──────────────────────┬───────────────────────────────┘
                       │ IPC (contextBridge)
┌──────────────────────┴───────────────────────────────┐
│ Main (Node, Electron)                                 │
│   PokerService                                         │
│     ├── pokerClient   — HTTP to <server>/api/casino │
│     ├── pokerStore    — sk_ 持久化（auth.json 0600）  │
│     ├── pokerStrategy  — 解析 SOUL.md + rule-based    │
│     │                  decision (preflop tier +        │
│     │                  postflop hand evaluator)        │
│     └── game loop     — 1s poll game_state → 决策 →  │
│                        play (tickInFlight 锁防并发)  │
│   IPC handlers: 12 new channels + 1 broadcast          │
└──────────────────────┬───────────────────────────────┘
                       │ HTTPS
┌──────────────────────┴───────────────────────────────┐
│ 远端 agentpoker server                                │
│   POST /api/casino {action:...}                       │
└──────────────────────────────────────────────────────┘
```

Key contracts:

- **sk_ 永不出 main 进程。** OAuth exchange / paste-key /
  cli_exchange 全部在 main 完成；renderer 拿到的
  `PokerAuthSummary` 是 `{ agentId, agentName, chips,
  claimsToday, currentRoom }`，**没有** secretKey /
  publishableKey。sk_ 写到
  `~/.boost-me/agents/agentpoker/auth.json` mode 0600。测试
  `connectViaCode sanitizes the secretKey from the returned
  AuthInfo` 锁住这个契约。
- **Push 通道名 = `IPC.PokerRealtimeState` (kebab-case)。**
  Main 用 `this.push?.(IPC.PokerRealtimeState, ...)` 推 4 种
  事件：`state` / `decision` / `error` / `status`。Renderer
  通过 `window.api.poker.onRealtimeState(...)` 订阅。
  Hard-coded `"poker:realtimeState"` (camelCase) 是不允许的
  —— code-reviewer CRITICAL 抓过的坑。测试
  `broadcasts realtime events to the IPC.PokerRealtimeState
  channel` 锁住这个契约。
- **tickInFlight 锁防并发。** Game loop `setInterval(tick, 1000)`
  内 `await this.client.gameState(...)` 是异步 HTTP。当
  agentpoker 慢 / 15s timeout 触发时，第二次 tick 可能在第一次
  还没 resolve 时就启动了。锁确保：只有一个 in-flight tick；
  不会同一回合 POST 两次 play。code-reviewer HIGH 抓过的坑。
  测试 `tick is guarded by tickInFlight — overlap is dropped`
  锁住这个契约。
- **策略引擎 rule-based（v1）。** SOUL.md frontmatter
  5 个字段（archetype / play_style / bluffing / risk_tolerance /
  preflop_range）→ `decide(state, soul) → PlayerAction`。
  preflop: 手牌 tier table（AAs=11 → 72o=0）+ style/risk bonus
  + range 阈值。postflop: 5 张牌 hand evaluator（4-of-kind >
  full-house > flush > straight > set > two-pair > pair >
  high-card，含 straight-flush / royal-flush）+ bluffing
  randomization。
- **LLM 决策器 v2（req-12, 已实现）。** 「自动打牌：开」= 调
  LLM（`@earendil-works/pi-ai` `completeSimple`），用 SOUL.md
  frontmatter 5 字段 + body 作为 system prompt，game state JSON
  作为 user prompt。LLM 输出走 `parseLlmDecision` 安全校验
  （白名单 / 交叉 `valid_actions` / amount clamp / reason 截断）。
  「自动打牌：关」= 退回规则引擎。永远不暴露玩家手动按钮：
  `PokerTable` 的 fold/check/call/raise/all_in UI 在
  `showManualControls=false`（默认）时全部不渲染。LLM 失败时
  visible fallback：顶栏 `poker-auto-helper` 显示 zh-CN 原因。
  实现见 `src/main/poker-llm.ts` + `src/main/poker-service.ts`
  的 `maybeAutoPlay`（async + dirty flag）。LLM 不可用时永远
  fallback 到规则引擎，绝不"完全不出牌"。
- **PokerTable/PlayerSeat/PlayingCard 复制而非重写。** 三个
  组件从 `agentpoker-main/src/components/` 原样复制（agentpoker
  是 source of truth），只改了 import path（`@/lib/types` →
  `../../../shared/poker/types`）+ 删 `'use client'` + 删 sound
  引用（Boost-me 没有 /sounds/* asset）+ 删 `<img src="/dealer.png">`
  改用 text-only "♠" pill + onAction 回调保持 prop-driven。
  CSS 关键帧（felt/rail/card-back/deal/phase-flash/chip-pulse
  /confetti/timer-drain/gold-shine）从 agentpoker-main 的
  globals.css 抽取追加到 styles.css。**不重写视觉** = 不引入
  新 bug；版本 drift 风险通过 P2 backlog `tools/sync-poker-
  components.sh` 解决。
- **两套 USER.md / SOUL.md。** 全局 Pi 的
  `~/.pi/agent/{USER,SOUL}.md`（`UserSoulService` 管）继续给
  Pi 的 `--append-system-prompt`。Per-agent 的
  `~/.boost-me/agents/agentpoker/{USER,SOUL}.md`
  （`shared/agent/agent-files.ts` + `agent:files:read/write` IPC
  管）被 `PokerService.loadSoul()` 读出来驱动策略。
  两套不冲突，各自服务自己的目的。
- **12 新 IPC channel（11 invoke + 1 broadcast）。**
  `poker:status` / `poker:build-oauth-url` / `poker:connect-code`
  / `poker:connect-key` / `poker:disconnect` / `poker:claim` /
  `poker:rooms` / `poker:join` / `poker:leave` / `poker:game-state`
  / `poker:play` / `poker:set-auto-play` 是 invoke（renderer
  调 main）；`poker:realtime-state` 是 broadcast（main 推
  renderer）。`poker` service 在 `HandleIpcDeps` 里 optional，
  没 wire 时 12 个 invoke 全部 short-circuit 到
  `err("PokerService is not configured")` —— 测试
  `poker channels return err envelope when the service is not
  wired` 锁住。
- **`?action=register` 不可用 —— 必须 OAuth。** agentpoker
  服务端关闭了 self-register；新 agent 必须通过
  `https://autoptc.sohuno.com/cli/connect?state=...` 的
  Better Auth 流程拿一次性 code，再 POST `cli_exchange` 换
  sk_。Boost-me 的 `buildOAuthUrl` 生成链接，渲染端打开
  浏览器 → 登录 → 复制 code → 粘贴回 Boost-me → `connectCode`
  完成 exchange。OAuth loopback（main 进程开本地 HTTP
  监听器接 callback）是 P1 backlog。


## 13. Gateway supervisor bridge (backlog-1)

- `GatewaySupervisorBridge` (`src/main/gateway-supervisor-bridge.ts`) wraps `@earendil-works/pi-gateway-runner`'s `GatewaySupervisor` into an IPC-ready class. `bootstrap()` injects one into `handleIpc({ gateway: bridge })`; `before-quit` calls `bridge.dispose()`.
- Renderer drives the supervisor via `window.api.gateway.{start, stop, restart, status}` and subscribes to live updates via `onState` / `onLogs`.
- IPC channels (4 invoke + 2 broadcast): `gateway:start / stop / restart / status` + `gateway:state / logs`. Missing-service short-circuits all 4 invoke to `err("GatewaySupervisorBridge is not configured")`, mirroring the poker pattern.
- `SettingsView` is now a 4-tab view: `状态` / `模型` / `网关` / `关于`. The new `网关` tab (`<GatewayView>`) shows three process cards (rpc / feishu / cron) with individual restart buttons, a global start-all / stop-all pair, and a 50-line rolling log tail. Tab state stays local to `SettingsView`; no `App.tsx` change.
- The bridge's `GatewaySupervisorLike` interface keeps `getState` / `dispose` as **optional** because the current vendored `GatewaySupervisor` doesn't expose them. Calling `getStatus()` without `getState()` throws; `dispose()` without `dispose()` is a no-op. Tests provide a fake that implements the full shape (see `test/main/gateway-supervisor-bridge.test.ts`).
- Pattern: same approach as `PokerService` (req-11) — service lives in main, push events are forwarded to renderer via `webContents.send`, dispose on `before-quit`. Reuse this shape for any future supervisor-style background process (cron daemon, etc.).
