---
name: gateway-runner
description: Build, test, or debug the `@earendil-works/pi-gateway-runner` process supervisor in `packages/gateway-runner/`. Use whenever the user mentions the gateway, the supervisor, ProcessSupervisor, the rpc/feishu/cron children, the `gateway-runner` CLI, or wants to change the supervisor state machine / SIGTERM-grace-SIGKILL escalation logic.
---

# Gateway-runner — working knowledge

This skill covers `packages/gateway-runner/`, the independent npm
package that supervises the three Boost-me gateway children. Read
this before touching the supervisor state machine.

## Architecture

```
packages/gateway-runner/
├── src/supervisor.ts        GatewaySupervisor class — ~280 lines
├── src/types.ts             GatewayState / LogLine / SpawnSpec / ChildHandle / Unsubscribe
├── src/cli.ts               runCommand(args) + bin entry
├── src/cli-parse.ts         parseCli(args) — 10 cases tested
├── src/utils/kill-process-tree.ts  cross-platform SIGKILL
├── src/index.ts             public re-exports
└── test/                    46 tests across 5 files
```

**Zero `@earendil-works/*` deps.** Per spec §4.1: avoid the cycle that
would form if we imported the supervisor from `coding-agent`.

## The supervisor state machine

Slots (always 3, even though `cron` is currently a stub):
- `rpc` → state: `starting` → `up` → `down` / `error`
- `feishu` → state: `connecting` → `connected` → `disconnected` / `error`
- `cron` → state: `down` (MVP stub; see `docs/implementation-notes.html §1.2`)

Lifecycle:
- `start()` — serial: rpc → wait `staggerMs` → feishu → wait → cron. Resolves once all three are spawned (NOT once they report healthy; that's via `onState`).
- `stop()` — reverse order SIGTERM, `graceMs` per slot, SIGKILL stragglers. Idempotent (re-entrant `stop()` waits on the in-flight one).
- `restart(name)` — SIGTERM one slot, wait for `close`, spawn replacement. Escalates to SIGKILL after `graceMs`.

State shape (`state()`):
```ts
{
  rpc: "starting" | "up" | "down" | "error",
  feishu: "connecting" | "connected" | "disconnected" | "error",
  cron: "starting" | "running" | "idle" | "down" | "error",
  errors: Array<{ process, message, ts }>  // capped at 50 entries
}
```

## Public API

```ts
import { GatewaySupervisor } from "@earendil-works/pi-gateway-runner";

const sup = new GatewaySupervisor({
  cwd: process.cwd(),
  piBinary: "/path/to/pi",  // or "pi" for PATH lookup
  env: { FEISHU_APP_ID, FEISHU_APP_SECRET },  // merged with process.env
  staggerMs: 1000,        // default
  graceMs: 5000,          // default
  spawn: myFakeSpawn,     // optional, for tests
});

sup.onState((s) => mainWindow.webContents.send("gateway:state", s));
sup.onLogs((l) => mainWindow.webContents.send("gateway:logs", l));

await sup.start();   // blocks until all 3 children are spawned
// ... on app quit:
await sup.stop();
```

## CLI

```
gateway-runner start                    # spawn rpc → feishu → cron (serial, 1s stagger)
gateway-runner stop                     # reverse SIGTERM, 5s grace, SIGKILL on stragglers
gateway-runner status                   # print current GatewayState as JSON
gateway-runner restart <rpc|feishu|cron> # SIGTERM one slot, wait close, spawn replacement

# Flags
--cwd <path>          # shared cwd (default: process.cwd())
--pi-binary <path>    # pi binary path (default: "pi" on PATH)
--stagger <ms>        # spawn stagger (default: 1000)
--grace <ms>          # SIGTERM→SIGKILL grace (default: 5000)

# Exit codes: 0 ok, 1 runtime error, 2 usage error
```

The CLI emits **JSONL** to stdout — one `{"kind":"state",...}` or
`{"kind":"log",...}` per line. Designed for the desktop shell to
pipe-and-watch.

## Testing

Run from `packages/gateway-runner`:
```bash
npx vitest --run
# 46/46 expected
```

Key patterns:
- `test/fakes.ts` provides `FakeChild`, `FakeLineStream`, `makeFakeSpawn`. `FakeChild` has `.emitOpen()`, `.emitClose(code, reason)`, `.emitError(err)`, and records `killSignals` for assertions.
- `vi.useFakeTimers()` + `await vi.advanceTimersByTimeAsync(n)` controls the stagger/grace/wait timers. The supervisor uses a custom `wait(ms)` helper that calls global `setTimeout` so vi's fake-clock can advance it.
- **Without fake-clock advance**, any test that calls `supervisor.start()` with `staggerMs > 0` will hang waiting for the stagger timer.

The supervisor's `wait()` helper uses global `setTimeout` (not
`node:timers/promises.setTimeout`) **on purpose**: vi's
`vi.useFakeTimers()` controls the global but not the `node:`-prefixed
version. See the explanatory comment in `supervisor.ts:46-53`.

## Critical invariants (from `AGENTS.md` + spec §4.1)

- **Immutability**: `currentState` is replaced (spread), never mutated. `state()` returns a fresh copy. `errors` array is replaced on push (capped at 50 entries).
- **Zero `@earendil-works/*` deps** — even `killProcessTree` is a copy of `coding-agent/src/utils/shell.ts:killProcessTree`, not a shared import.
- **Idempotent `stop()`**: re-entrant calls return the same promise; second call enters the `while (this.stopping) await wait(10)` loop.
- **Per-slot re-spawn** keeps slot.child ref intact across restart (assign new child, leave old for GC).

## What NOT to do

- ❌ Don't `import` from `@earendil-works/pi-coding-agent` (cycle). Even shared helpers must be duplicated.
- ❌ Don't add new deps without checking `package-lock.json` (the user is offline-mode; npm install may fail).
- ❌ Don't bind to `process.platform === "win32"` for SIGKILL — use `killProcessTree(child)` which handles both Unix (process group) and Windows (`taskkill /F /T`).
- ❌ Don't add a fourth slot — the spec's shape is fixed.
- ❌ Don't use `node:timers/promises.setTimeout` — vi's fake timers can't drive it.

## Cross-references

- Spec: `docs/spec/2026-06-15-boost-me-rebuild-design.md` §4 (gateway-runner)
- Implementation notes: `docs/implementation-notes.html` §1.4 (independence rationale)
- Handoff: `docs/handoff/2026-06-15-wt-gateway-feishu-session.md`
- Companion skill: `feishu-chat-bot` (the second child this supervisor launches)
- Boost-me parent for reference: `/Users/xzc/Downloads/Boost-me依赖/openclaw-main/src/gateway/`
