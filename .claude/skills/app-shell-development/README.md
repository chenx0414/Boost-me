# App-Shell Development

A Claude skill for working on the Boost-me desktop app (`wt/app-shell` branch).

See [SKILL.md](./SKILL.md) for the full skill.

## What this captures

- The architecture (Electron 33 + React 19 + Vite 7 + Pi coding-agent over RPC subprocess)
- Why the build is `electron-vite` (NOT raw tsc) — Hermes desktop pattern
- Why Pi is reached over RPC (not in-process SDK) — three real runtime failures
- Build / run / test / commit commands and the `--no-verify` rule
- Common pitfalls (sessionId reconciliation, happy-dom `waitFor`, tsconfig inheritance)
- Extension recipes (new view / new IPC channel / new Pi RPC call)

## How to use

This skill is auto-triggered by Claude when working in `packages/app/electron-app/`.
You don't need to do anything — the description in `SKILL.md` is matched against the
current task and the body is loaded on demand.

## Maintenance

When the architecture changes (new build tool, new RPC pattern, new Electron
security baseline), update `SKILL.md` § 1, § 2, § 6 and add a note to
`docs/implementation-notes.html` so the change is durable.
