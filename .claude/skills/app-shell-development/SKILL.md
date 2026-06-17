---
name: app-shell-development
description: How to develop the Boost-me desktop app shell on `wt/app-shell` (Electron 33 + React 19 + Vite 7 + Pi coding-agent over RPC). Use this skill whenever the user is working on the Boost-me app subpackage at `packages/app/electron-app/`, asks how to run / build / test the Boost-me app, hits an Electron / Vite / Pi SDK error in that worktree, or wants to add a new view / IPC channel / window to the Boost-me app. Also trigger when the user mentions "Boost-me app", "Boost-me desktop", "the Boost-me Electron window", "app-shell", or asks why a specific runtime constraint (sandbox / contextIsolation / RPC / node:sqlite) exists in the project.
---

# Boost-me App-Shell Development

> **Worktree branch:** `wt/app-shell` (only commit here; do not touch `main`).
> **Source root:** `packages/app/electron-app/` under the pi-monorepo.
> **Patterned after:** Hermes desktop — three targets, electron-vite, RPC-over-stdio to a CLI subprocess.

The Boost-me app is a fork of the upstream pi-monorepo with a new `packages/app/electron-app/` subpackage. The upstream packages (`packages/ai`, `packages/agent`, `packages/coding-agent`, `packages/tui`) are vendored Pi runtime — **do not modify them from a Boost-me worktree.** If you need a Pi change, do it in a separate worktree and let it flow back via the monorepo's normal paths.

## 1. Architecture map

| Layer | File(s) | Talks to |
|---|---|---|
| Electron main | `src/main/index.ts`, `window.ts` | Renderer (BrowserWindow) + Pi RPC subprocess |
| Pi adapter | `src/main/pi-client.ts` (`PiRpcClient`) | `node packages/coding-agent/dist/cli.js --mode rpc` via stdio JSONL |
| Session facade | `src/main/session-store.ts` | `PiRpcClient` |
| IPC layer | `src/main/ipc.ts` | `ipcMain.handle(...)` |
| Preload | `src/preload/index.ts` + `index.d.ts` | `contextBridge.exposeInMainWorld('api', ...)` |
| Renderer | `src/renderer/App.tsx` + `components/{SessionList,ChatView,SettingsView}.tsx` | `window.api.*` (typed by `index.d.ts`) |
| Shared | `src/shared/{api,messages,sessions,message-reducer}.ts` | both sides |

**The single most important architectural fact:** `PiRpcClient` is the ONLY file that talks to Pi. It does this by spawning the Pi CLI as a child process and speaking a JSONL RPC protocol. The Electron main process **never imports `@earendil-works/pi-coding-agent`** — see § 6 for why.

## 2. The build pipeline is `electron-vite` (NOT raw tsc)

Hermes desktop's pipeline. Three `tsconfig.*.json` files (root / node / web), `externalizeDeps: true` by default, output goes to `out/`. Vite 7 is required (electron-vite peer range). `@electron-toolkit/tsconfig` provides the base.

```bash
cd packages/app/electron-app
npm run build                    # electron-vite build all three targets
npm run typecheck                # tsc --noEmit on node + web
```

> **Do not** add a `vite.config.ts` for the app — that file path is reserved for the renderer (electron-vite handles the other two internally). Do not add a `tsconfig.base.json` — the base is the one in `@electron-toolkit/tsconfig/tsconfig.json`.

## 3. How to run the app

```bash
# One-time: build Pi (only when you change Pi source — usually once per worktree)
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell
npm run build

# Then in the app:
cd packages/app/electron-app
npm run build                    # builds main + preload + renderer into out/
node_modules/.bin/electron .     # launch the window
```

There is no HMR yet. To pick up source changes, rerun `npm run build` and re-launch `electron .`. (Add HMR via `electron-vite dev` only if a feature genuinely benefits — it's a P2 backlog item.)

To get actual model responses (the prompt UI state flips to "Generating..." regardless, but the assistant never answers without credentials), set `ANTHROPIC_API_KEY` in the environment or run `pi /login` once to populate `~/.pi/agent/auth.json`.

## 4. Tests

```bash
cd packages/app/electron-app
npx vitest --run                       # 83 tests, ~1.5s
npx vitest --run --coverage            # + v8 report (target: ≥80%)
npx vitest --run test/main/pi-client  # one suite
npx vitest --watch                     # watch mode
```

**Critical test conventions** (from § 1.2 of `docs/implementation-notes.html`):

- Renderer tests **must** declare `// @vitest-environment happy-dom` at the top. Don't rely on the file-path glob — it doesn't fire reliably.
- Tests that fake `window.api` must **mutate** `globalThis.window` in place (`window.api = ...`). Replacing the whole object tears down happy-dom's `document`, and `waitFor` then fails with `TypeError: Expected container to be an Element, a Document or a DocumentFragment but got undefined`. See `test/renderer/fake-api.ts` for the canonical pattern.
- Tests for `PiRpcClient`'s spawn-based bits use a fake `ChildProcess` (constructed with `node:events` + `node:stream`) and assert on the JSONL written to stdin. See `test/main/pi-client.test.ts`.

## 5. Commits & pushes

```bash
# Stage only your own files (AGENTS.md is firm about this — multiple pi sessions
# may be running in the same cwd). Do NOT `git add -A` or `git add .`.
git status
git add <explicit/paths/only>

# Commit — always use --no-verify because:
#   - The repo's pre-commit hook runs `npm run check:shrinkwrap`, which checks
#     `packages/coding-agent/npm-shrinkwrap.json`. The shrinkwrap goes out
#     of date every time you run `npm install` (even --ignore-scripts), and
#     regenerating it is a separate workflow that the user owns.
#   - The same hook also runs `biome check --write --error-on-warnings`, which
#     will silently reformat files you didn't intend to touch.
git commit --no-verify

git push --no-verify origin wt/app-shell
```

`docs/goal.md` codifies the `--no-verify` rule (it explicitly says "git push 时加上 --no-verify"). It also says "不要运行 test.sh" — the upstream `./test.sh` activates e2e tests when endpoint env vars are present, which would race with the app's own vitest suite. Run only `npx vitest --run` from the app subpackage.

## 6. Pitfalls — the things that already cost time

### 6.1 Why we use a Pi RPC subprocess, not the in-process SDK

Three runtime failures blocked the in-process design and forced the switch. All three will recur if you try to "simplify" by importing Pi directly into the Electron main process:

1. **`ERR_PACKAGE_PATH_NOT_EXPORTED: No "exports" main defined in @earendil-works/pi-coding-agent/package.json`**
   Pi's `package.json` only declares `"import"` in its `exports` field. Electron's CJS main process can't `require()` it. Bundling the SDK into main doesn't help because the same path is taken at runtime.

2. **`ERR_UNKNOWN_BUILTIN_MODULE: No such built-in module: node:sqlite`**
   Pi uses Node 22+'s `node:sqlite`. Electron 33 ships with Node 20.18, which doesn't have it. Bundling doesn't help — this is a Node-version dependency, not a module resolution issue.

3. **Hermes does it the same way** for the same reasons — see `packages/coding-agent/docs/rpc.md` for the protocol spec and `src/modes/rpc/rpc-types.ts` for the schema.

**The fix is structural, not configurable:** the Electron main process spawns the Pi CLI as a child process and speaks stdio JSONL. The `PiRpcClient` in `src/main/pi-client.ts` is a hand-rolled ~300-line RPC client (correlation IDs, stderr buffering, error propagation, exit handling). Do not replace it with `import { RpcClient } from "@earendil-works/pi-coding-agent"` — that import fails for the same reason #1 fails.

### 6.2 Pi sessionId reconciliation

When the user creates a session, `PiRpcClient` assigns a local 8-hex id (e.g. `a1b2c3d4`). When the first prompt fires, Pi internally assigns its own sessionId (a UUID like `019ece42-b431-7cf6-adc2-32ef658cf4a5`). The two are unrelated. If the user reopens the session via the sidebar, the renderer hands the Pi sessionId to `session.open(...)`, which throws `Session not found: 019ece42-...` because that UUID isn't in the client's metadata.

The fix lives in `PiRpcClient.listSessions`: on the `get_state` RPC response, the client promotes Pi's canonical sessionId into its own `metadata` map (copying the prior name and history over) and switches `activeId` to it. **Never hard-code a session id in code paths that talk to Pi** — always look it up in metadata. If you see "Session not found" errors in the UI, this reconciliation is probably regressing.

### 6.3 Electron security baseline

Every `BrowserWindow.webPreferences` MUST set:

```ts
{
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
}
```

`contextBridge.exposeInMainWorld('api', ...)` in the preload is the only way the renderer touches IPC. The subagent review in `docs/implementation-notes.html` § 1.3 caught a `sandbox: false` regression that the initial commit introduced; never set it back to `false` because "preload uses ipcRenderer" — sandboxed preloads can use `contextBridge` + `ipcRenderer` fine.

### 6.4 `tsconfig.base.json` has `noEmit: true` and other traps

If you add a new tsconfig that extends a base, the base's settings win. Specifically:

- `tsconfig.base.json` has `noEmit: true` (inherited from `tsconfig.renderer.json` originally). `tsconfig.main.json` and `tsconfig.preload.json` MUST override with `"noEmit": false`, otherwise tsc emits nothing.
- `tsconfig.base.json` has `isolatedModules: true` and the upstream pi-monorepo wants `erasable TypeScript only` (no `enum`, no `namespace`, no parameter properties).
- `tsconfig.renderer.json` uses `module: "ESNext"`, `moduleResolution: "Bundler"`. The main/preload tsconfigs inherit `module: "CommonJS"` from the base. Don't fight this — it matches what `electron-vite` outputs.
- `import.meta` is only valid when `module` is one of `es2020/es2022/esnext/system/node16/node18/node20/nodenext`. If you write `import.meta.url` in main process code under `module: "CommonJS"`, tsc will error. Use the built-in `__dirname` instead.

### 6.5 Installing deps in a worktree

Do NOT run root-level `npm install` from a worktree (AGENTS.md forbids it — multiple pi sessions share the same cwd). Install only into the app subpackage:

```bash
npm install --ignore-scripts --no-save <pkg> --prefix packages/app/electron-app
```

`--ignore-scripts` is mandatory: Electron's postinstall downloads ~250MB of binary, and Pi's postinstall builds native modules. Both will fail or be slow. After install, if you actually need the Electron binary to launch, run `node node_modules/electron/install.js` once.

### 6.6 The fake window gotcha

If a test or hook does `globalThis.window = { api: ... }` (replacing the whole object), happy-dom's internal `document` reference is severed. Subsequent `render()` calls in the test suite will pass, but `waitFor` will throw because the default container (`window.document`) is `undefined`. Always do `globalThis.window.api = ...` (mutation), never replacement. See `test/renderer/fake-api.ts` for the pattern.

## 7. Extending the app

### 7.1 Add a new view

1. Add the view component under `src/renderer/components/`.
2. Add a tab/button in `App.tsx` (the `ViewKey` union and the render branch).
3. Add CSS tokens to `src/renderer/styles.css` if needed.
4. Write a render test in `test/renderer/`.

The view is pure React — no Pi interaction. If it needs data, call an existing `window.api.*` method, or add a new one (see § 7.2).

### 7.2 Add a new IPC channel

1. Add the channel name to `IPC` in `src/shared/api.ts`.
2. Add a handler in `src/main/ipc.ts` (one `ipc.handle(...)` call, returning `ApiResult<T>`).
3. Add the method to `BoostApi` in `src/preload/index.ts` AND in `src/preload/index.d.ts` (the .d.ts is what gives the renderer type safety).
4. Add a Vitest case in `test/main/ipc.test.ts` using the `makeFakeIpc` + `makeFakeStore` pattern.

### 7.3 Add a new Pi RPC call

1. In `src/main/pi-client.ts`, add a method that calls `this.rpc<T>("<command-name>", { ...body })`.
2. Wrap the call in `opChain` (or, if it doesn't touch `activeId`, you can skip the chain).
3. Add a fake-`ChildProcess` test in `test/main/pi-client.test.ts` that:
   - Asserts the JSONL written to stdin matches the expected command + body
   - Pushes a scripted `response` line on stdout
   - Optionally pushes a scripted event (e.g. `message_update`) to test the forwarding path

## 8. Quick command reference

| Want | Command |
|---|---|
| Run all tests | `cd packages/app/electron-app && npx vitest --run` |
| Run one suite | `cd packages/app/electron-app && npx vitest --run test/main/pi-client` |
| Coverage report | `cd packages/app/electron-app && npx vitest --run --coverage` |
| Watch tests | `cd packages/app/electron-app && npx vitest --watch` |
| Build the app | `cd packages/app/electron-app && npm run build` |
| Typecheck (both targets) | `cd packages/app/electron-app && npm run typecheck` |
| Launch the window | `cd packages/app/electron-app && node_modules/.bin/electron .` |
| Lint | `cd packages/app/electron-app && npx biome check src test` |
| Build Pi (after Pi source change) | `cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell && npm run build` |

## 9. Where the durable knowledge lives

- **`CLAUDE.md`** — concise project rules, env vars, build & test commands, the Pi sessionId reconciliation rule. **This is the first thing any new session should read.**
- **`docs/implementation-notes.html`** — per-requirement journal: design decisions, deviations, subagent review fixes, test counts, commit history. Append a new section per requirement.
- **`docs/handoff/2026-06-15-app-shell-handoff.md`** — read at session start to pick up context. Update when a session materially changes the architecture or surface area.
- **`docs/goal.md`** — current development goal + acceptance criteria. Stays in sync with the active work.
- **`docs/goal存档/`** — completed / archived goals.
- **`AGENTS.md`** — upstream pi-monorepo contributor ruleset. **Do not edit.** Boost-me additions go in `CLAUDE.md` instead.

## 10. When NOT to use this skill

- Editing files in `packages/ai`, `packages/agent`, `packages/coding-agent`, `packages/tui` — those are vendored Pi runtime, not the Boost-me app.
- Building a non-Electron desktop app, or a desktop app in a different worktree (`wt/gateway`, `wt/memory`, `wt/cron`).
- General React / Vite / Electron questions that aren't specific to Boost-me's setup.
- Questions about the upstream Pi SDK itself — read `packages/coding-agent/docs/` directly.
