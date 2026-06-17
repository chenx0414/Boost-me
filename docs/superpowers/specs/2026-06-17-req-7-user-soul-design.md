# req-7: Port USER.md / SOUL.md auto-loading from boost-me

> Status: design
> Date: 2026-06-17
> Branch: wt/app-shell
> Reference: `~/Downloads/boost-me/docs/spec/user_soul_spec.md` and
> `~/Downloads/boost-me/packages/coding-agent/src/core/{system-prompt,resource-loader}.ts`.

## 1. Background

Boost-me is a fork of the upstream `pi-mono` repository. The upstream
`packages/coding-agent` is **vendored code** in this worktree: it must not be
modified from a Boost-me worktree (per `CLAUDE.md` § "Critical Rules"). In
boost-me, a USER.md / SOUL.md auto-loader was added on top of the vendored Pi
to personalize the LLM's system prompt with the user's profile and Pi's
persona.

This change ports that feature to the app-shell side of pi-main without
touching vendored code. The user-visible behavior is the same: when the user
has `~/.pi/agent/USER.md` and/or `~/.pi/agent/SOUL.md`, the content of those
files is included in the system prompt of every Pi session spawned by the
Electron app.

## 2. Goals

1. Pi sessions spawned by the Electron app inject `USER.md` content as a
   `<user_context>` block in the system prompt.
2. Pi sessions spawned by the Electron app inject `SOUL.md` content as a
   `<persona>` block in the system prompt.
3. File discovery matches the boost-me spec: `agentDir` first (`~/.pi/agent/`),
   then configDir root (`~/.pi/`), preferring `agentDir` per file.
4. Missing files are silent; unreadable files emit a one-line warning and are
   skipped. The two files are independent (one failing does not affect the
   other).
5. The existing 123-test suite stays green; the new helper has ≥ 80% coverage.

## 3. Non-goals

- No vendored-code edits (`packages/coding-agent`, `packages/ai`, `packages/agent`,
  `packages/tui`).
- No renderer UI in this pass (USER.md / SOUL.md editor tabs are P1 backlog,
  see req-6 handoff § P1 #7).
- No live reload — files are re-read only on subprocess spawn.
- No cross-platform agentDir resolution; defaults to `~/.pi/agent/`
  (consistent with the boost-me spec; Windows support is a P2 follow-up).

## 4. Approach (summary)

Create a shared helper `src/shared/user-soul.ts` that:

1. Resolves the agent dir from a passed-in `homedir()` (testable) plus
   `cwd`-derived defaults — for now, `agentDir = ~/.pi/agent/` and
   `configDirRoot = ~/.pi/`.
2. Discovers `USER.md` and `SOUL.md` independently using the same
   `tryLoadFromCandidates` semantics as the boost-me spec.
3. Formats the result as two XML blocks (`<user_context>` / `<persona>`)
   concatenated with `\n\n` so the result is a single string suitable for
   Pi's `--append-system-prompt` flag.

The app-shell's `PiRpcClient` accepts a new `userSoulConfig` option
(`{ homedir, agentDir?, logger? }` for testability). When spawning the RPC
subprocess, it:

1. Calls the helper.
2. If both blocks are empty (neither file found), spawns the subprocess as
   before — no extra argv.
3. Otherwise, appends `--append-system-prompt <joined-blocks>` to the argv
   right after `--mode rpc`.

`PiRpcClient` exposes a `userSoulStatus: { hasUserContext: boolean;
hasAgentSoul: boolean }` field on the `PiStatus` payload so the renderer can
later show "USER.md loaded" badges without re-reading the disk. This pass
threads the data through but does not yet surface it in the UI (P2 backlog).

## 5. Module layout

| File | Purpose | Lines (est.) |
|------|---------|--------------|
| `src/shared/user-soul.ts` | `loadUserAndSoul({homedir, agentDir?, logger?}) → { userContextFile?, agentSoulFile?, formattedAppend }` | 80-120 |
| `src/shared/user-soul.test.ts` | Unit tests (file discovery, missing, unreadable, format) | 80-120 |
| `src/main/pi-client.ts` (Δ) | Add `userSoulConfig` option, pass `--append-system-prompt` argv, surface `userSoulStatus` in `getStatus` | +20-30 |
| `src/main/index.ts` (Δ) | Wire `userSoulConfig` with `homedir()` from `node:os` | +5 |
| `src/shared/api.ts` (Δ) | Add `userSoulStatus?: { hasUserContext: boolean; hasAgentSoul: boolean }` to `PiStatus` | +5 |
| `test/main/pi-client.test.ts` (Δ) | 3 new tests: passes `--append-system-prompt` when files present, omits when absent, surfaces status | +60 |

## 6. Data flow

```
[boot]
  index.ts
    └── new PiRpcClient({ cwd, sessionDir, userSoulConfig: { homedir, agentDir: ... } })

[first prompt — ensureProc()]
  PiRpcClient
    ├── loadUserAndSoul(userSoulConfig)
    │     ├── existsSync(<agentDir>/USER.md) || existsSync(<configDirRoot>/USER.md)
    │     ├── existsSync(<agentDir>/SOUL.md) || existsSync(<configDirRoot>/SOUL.md)
    │     └── formattedAppend = formatBlocks(user, soul)  // single string
    ├── argv = [cliPath, "--mode", "rpc"]
    ├── if (formattedAppend) argv.push("--append-system-prompt", formattedAppend)
    └── spawn(node, argv)
```

The vendored `resource-loader.ts` then collects the flag value, joins with
any other `--append-system-prompt` flag values via `\n\n` (per
`agent-session.ts:914-915`), and `buildSystemPrompt` injects the result as
the `appendSystemPrompt` text. The boost-me XML block format is preserved
end-to-end.

## 7. Format (must match boost-me spec)

```text
<user_context>

The following describes the user you are working with. Use it to personalize your responses, code style preferences, and tone.

<user_profile path="<agentDir>/USER.md">
<file content>
</user_profile>

</user_context>

<persona>

The following describes your own persona. Adopt this voice, style, and values unless the user explicitly asks otherwise.

<agent_soul path="<agentDir>/SOUL.md">
<file content>
</agent_soul>

</persona>
```

(USER and SOUL blocks are joined with a single `\n\n`; one block is omitted
if its file is absent.)

## 8. Error handling

- File missing → skip silently. No warning.
- File unreadable (permission, EIO) → emit one-line warning via injected
  `logger.warn` (defaults to `console.warn`); skip the file.
- Both files missing → `formattedAppend` is `""`; no flag is added; no
  warning.
- One of the two files missing → the present one is loaded; no warning.

## 9. Testing

### 9.1 `src/shared/user-soul.test.ts`

- `loadUserAndSoul` with neither file → `{ userContextFile: undefined, agentSoulFile: undefined, formattedAppend: "" }`.
- USER.md in `agentDir` only → loaded; `userContextFile.path` ends in `USER.md`; `formattedAppend` contains `<user_context>` and not `<persona>`.
- USER.md in `configDirRoot` only → loaded (path includes `~/.pi/USER.md`).
- USER.md in both → prefers `agentDir`.
- Same four cases for SOUL.md.
- USER.md present but unreadable (chmod 000 in a tmp dir) → warning emitted, `userContextFile` undefined, SOUL.md still loads independently.
- Both present → `formattedAppend` contains both blocks separated by exactly one `\n\n`, USER before SOUL.
- `agentDir` is `undefined` → resolves to `<homedir>/.pi/agent/`.

### 9.2 `test/main/pi-client.test.ts` — 3 new tests

- Spawns the CLI with `--append-system-prompt <blocks>` when USER.md + SOUL.md are in tmp agentDir.
- Spawns the CLI without `--append-system-prompt` when neither file exists.
- `getStatus()` returns `userSoulStatus: { hasUserContext: true, hasAgentSoul: false }` when only USER.md exists.

### 9.3 Coverage

- New helper: 100% line/branch.
- Existing 123 tests remain green.
- Overall project coverage stays ≥ 80% (target: ≥ 89% to match req-6).

## 10. Compatibility

- The `--append-system-prompt` flag is already supported by vendored Pi; no
  vendored-code change.
- Renderer consumers of `PiStatus` ignore unknown fields; adding
  `userSoulStatus` is purely additive.
- The `userSoulConfig` option is optional; existing test setup that does not
  pass it continues to work (defaults to `homedir()` from `os`, agentDir
  derived).

## 11. Implementation steps

1. **(RED)** Write `src/shared/user-soul.test.ts` with all 8 cases; confirm fail.
2. **(GREEN)** Implement `src/shared/user-soul.ts`; confirm pass.
3. **(RED)** Write 3 new `pi-client.test.ts` tests; confirm fail.
4. **(GREEN)** Wire `userSoulConfig` into `PiRpcClient`; update
   `PiStatus.userSoulStatus`; update `index.ts`.
5. **(VERIFY)** `npm run typecheck && npx vitest --run --coverage` — all
   green, coverage ≥ 80%.
6. **(REVIEW)** Subagent code-review; fix CRITICAL/HIGH.
7. **(SHIP)** `git add -A && git commit -m "feat(app-shell): auto-load USER.md / SOUL.md into system prompt" && git push --no-verify`.

## 12. Backlog (out of scope)

- Renderer UI: USER.md / SOUL.md editor tabs (req-6 handoff § P1 #7).
- Live reload on file change (currently subprocess-restart only).
- Cross-platform agentDir resolution (Windows `%USERPROFILE%`).
- Per-project override (e.g. `<cwd>/.pi/USER.md` taking precedence over
  the home-dir one). The vendored Pi supports a project AGENTS.md /
  CLAUDE.md hierarchy; USER/SOUL could mirror that.
- IPC API to allow the renderer to ask for the currently-loaded USER.md /
  SOUL.md content (so the future editor can pre-fill).
