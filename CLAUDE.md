# CLAUDE.md

This file provides guidance to Claude Code when working with code in this repository.

For authoritative project rules and conventions, see [AGENTS.md](./AGENTS.md).

For ongoing work in the current worktree, see [docs/implementation-notes.html](./docs/implementation-notes.html).

## Project Overview

This is a fork of pi-main used to build the Boost-me desktop gateway. The current branch (`wt/gateway-feishu`) implements the gateway service (`packages/gateway-runner/`) and a minimal Feishu chat-bot mode in `packages/coding-agent/`. Spec: [docs/spec/2026-06-15-boost-me-rebuild-design.md](./docs/spec/2026-06-15-boost-me-rebuild-design.md).

## Critical Rules

### 1. Code Organization

- Many small files over few large files
- High cohesion, low coupling
- 200-400 lines typical, 800 max per file
- Organize by feature/domain, not by type

### 2. Code Style

- No emojis in code, comments, or documentation
- Immutability always - never mutate objects or arrays
- No console.log in production code
- Proper error handling with try/catch
- Input validation with Zod or similar

### 3. Testing

- TDD: Write tests first
- 80% minimum coverage
- Unit tests for utilities
- Integration tests for APIs
- E2E tests for critical flows

### 4. Security

- No hardcoded secrets
- Environment variables for sensitive data
- Validate all user inputs
- Parameterized queries only
- CSRF protection enabled

## File Structure

```
packages/
├── gateway-runner/          # Boost-me desktop gateway supervisor (NEW)
├── coding-agent/            # pi CLI + new --mode feishu-chat-bot
├── agent/                    # pi agent core
├── ai/                       # pi multi-provider LLM
├── tui/                      # pi terminal UI
docs/
├── spec/                     # design docs
├── implementation-notes.html # current worktree progress
├── goal.md                   # active goal
├── log.md                    # day-to-day dev log (timeline of attempts)
├── goal存档/                 # historical goals (numbered, e.g. 0.md)
└── handoff/                  # session handoffs
```

## Environment Variables

| Var | Where | Purpose |
|---|---|---|
| `PI_CODING_AGENT_DIR` | coding-agent | Override `~/.pi/agent` for the current process (used by `getAgentDir` / `getFeishuConfigPath`) |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | coding-agent (`--mode feishu-chat-bot`) | Feishu bot credentials. If unset, `~/.pi/agent/feishu.json` is consulted. |
| `FEISHU_INSECURE_TLS=1` | coding-agent (`--mode feishu-chat-bot`) | **Opt-in** — when set, the WebSocket layer injects an `https.Agent` with `rejectUnauthorized:false`. Required when the deployment is behind a corporate TLS-inspection proxy that re-signs certs. **Do not** enable in production where TLS is correctly terminated. |

## Key Patterns

- See [AGENTS.md § Code Quality](./AGENTS.md#code-quality) and `/.claude/rules/common/coding-style.md` for the authoritative list.
- TDD: red-green-refactor per session. Run `vitest --run` from the affected package.
- Feishu long-connection WebSocket: the **default** impl is the `ws` npm package (not `globalThis.WebSocket`). Node 22's built-in `WebSocket` doesn't surface HTTP 4xx/5xx during the WS upgrade, which made diagnosis in TLS-inspection networks nearly impossible. The `ws` package does. To swap back, pass `WebSocketImpl` in `FeishuSocketOptions`.

## Gateway (Boost-me)

`packages/gateway-runner/` is an **independent** npm package. It does **not** depend on `@earendil-works/pi-coding-agent` (per spec §4.1, to avoid a cycle). The desktop shell imports the supervisor and forwards state via the `gateway:state` / `gateway:logs` IPC channels.

CLI:

```bash
gateway-runner start                    # serial spawn rpc → feishu → cron
gateway-runner stop                     # reverse SIGTERM, 5s grace, SIGKILL on stragglers
gateway-runner restart <rpc|feishu>     # SIGTERM one slot, wait close, spawn replacement
gateway-runner status                   # JSON snapshot of GatewayState
```

`packages/coding-agent --mode feishu-chat-bot` is a **long-lived** CLI mode (Promise<never>; SIGTERM/SIGINT are the only ways out). It owns the WebSocket lifecycle and the per-chatId session-prompt loop. See `src/modes/feishu-socket.ts` for the protocol layer (hand-rolled; does not depend on `@larksuiteoapi/node-sdk`).

## Testing Strategy

- `cd packages/<name> && npx vitest --run` for unit tests in that package.
- `npm run check` from repo root for lint / format / type-check (does NOT run tests).
- `./test.sh` from repo root runs the full vitest suite excluding LLM-dependent tests; do NOT run this in worktree sessions without explicit user request (see `AGENTS.md`).
- Coverage target 80% per file. Use `npx vitest --run --coverage` to verify.

