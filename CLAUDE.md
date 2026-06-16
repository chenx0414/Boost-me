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
├── goal存档/                 # historical goals
└── handoff/                  # session handoffs
```

## Key Patterns

- See [AGENTS.md § Code Quality](./AGENTS.md#code-quality) and `/.claude/rules/common/coding-style.md` for the authoritative list.
- TDD: red-green-refactor per session. Run `vitest --run` from the affected package.

## Environment Variables

| Var | Where | Purpose |
|---|---|---|
| `PI_CODING_AGENT_DIR` | coding-agent | Override `~/.pi/agent` for the current process (used by `getAgentDir` / `getFeishuConfigPath`) |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` | coding-agent (`--mode feishu-chat-bot`) | Feishu bot credentials. If unset, `~/.pi/agent/feishu.json` is consulted. |

## Testing Strategy

- `cd packages/<name> && npx vitest --run` for unit tests in that package.
- `npm run check` from repo root for lint / format / type-check (does NOT run tests).
- `./test.sh` from repo root runs the full vitest suite excluding LLM-dependent tests; do NOT run this in worktree sessions without explicit user request (see `AGENTS.md`).
- Coverage target 80% per file. Use `npx vitest --run --coverage` to verify.

