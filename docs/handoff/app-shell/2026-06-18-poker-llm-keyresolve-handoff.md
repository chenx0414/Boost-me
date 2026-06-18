# Handoff: poker-llm auth.json key resolution (req-13)

> Date: 2026-06-18
> Branch: `wt/poker-llm-keyresolve` (off `main`)
> Bug fix only — no spec / plan / new requirements
> Continuation of `wt/poker-llm-decisions` (req-12)

## Symptom

When entering a Texas Hold'em table after Pi was fully configured
(`~/.pi/agent/auth.json` held a valid `api_key` for the active
provider), the auto-play helper text showed:

> `LLM 不可用：[missing_api_key] 未配置 API key → 已回退到规则引擎`

`Pi` itself ran chat on the same key without issue; the rule engine
was silently driving the poker decisions. The user saw a "LLM broken"
message on a system where LLM was working.

## Root cause

`src/main/poker-llm.ts > makeLlmDecide()` (added in req-12) called
`getEnvApiKey(provider)` from `@earendil-works/pi-ai` to resolve the
API key. Per `packages/ai/src/env-api-keys.ts:161-213`,
`getEnvApiKey` reads environment variables only (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, etc.) — it deliberately does **not** read
`auth.json`.

Pi's standard credential store is `~/.pi/agent/auth.json` (mode 0600,
written by `pi /login` or `LlmConfigService.setApiKey`). The poker
LLM path missed that store entirely.

`LlmConfigService.ping` (req-9) gets it right: it uses
`resolveApiKey(agentDir, provider, modelsJson)` from
`shared/llm-config/key-resolver.ts`, which reads
`auth.json` → `models.json` in that order, with OAuth entries
deliberately skipped. The poker path was the only place in the
app-shell that used `getEnvApiKey` directly.

## What changed

1. **`poker-llm.ts` — new `resolvePokerApiKey(agentDir, provider)`**
   Resolves the key in the same priority order as the ping path,
   plus an env-var fallback for the legacy `--api-key` runtime
   override path:

   1. `auth.json[provider].key` if `cred.type === "api_key"` and
      `key.length > 0`
   2. `models.json.providers[provider].apiKey` if non-empty
   3. `getEnvApiKey(provider)` (env var)
   4. `undefined` → caller throws `LlmError("missing_api_key", …)`

   OAuth entries in `auth.json` are skipped (they cannot be used
   as bearer tokens for `completeSimple`).

2. **`LlmDecideDeps` — new required `agentDir: string` field.**
   Production caller (`PokerService`) passes
   `llmConfig.getAgentDir()`. Tests pass `agentDir: ""` to opt out
   of disk reads (the env-var branch still resolves if a key is
   set in `process.env`, which is the existing test pattern).

3. **`LlmConfigService.getAgentDir()` — new public getter.**
   The service already owned the path; this just exposes it so
   `poker-llm.ts` doesn't need a separate injection point. The
   path is already public via `LlmConfigSnapshot.authJsonPath` /
   `modelsJsonPath`, so this introduces no new information
   disclosure.

4. **`poker-service.ts > mapLlmErrorToMessage` — apply `sk-` /
   `sk_` / `Bearer` redaction to the `LlmError` branch.**
   All current `LlmError` constructors use static zh-CN literals
   (no key data), but defense-in-depth — a future constructor that
   interpolates `e.cause.message` could otherwise leak a key
   fragment to `fallbackReason` → renderer.

5. **5 new tests in `poker-llm.test.ts`** covering the priority
   order (auth.json wins → models.json → env var → none) plus the
   OAuth-skip behaviour. **1 new test in `poker-service.test.ts`**
   for the `LlmError` redaction path.

## Files changed

| Action | Path | Notes |
|---|---|---|
| modify | `src/main/poker-llm.ts` | +45 lines: `resolvePokerApiKey` helper, `agentDir` dep field, calls in `makeLlmDecide` |
| modify | `src/main/llm-config-service.ts` | +13 lines: `getAgentDir()` getter |
| modify | `src/main/poker-service.ts` | +12 lines: pass `agentDir` to `makeLlmDecide`; redact `LlmError` branch in `mapLlmErrorToMessage` |
| modify | `test/main/poker/poker-llm.test.ts` | +175 lines: 5 new priority tests + preflight test renames + `agentDir: ""` opt-outs |
| modify | `test/main/poker/poker-service.test.ts` | +48 lines: `FakeLlmConfig.getAgentDir()`, LlmError redaction test, `agentDir: ""` opt-out |

## Test count delta

- **Before:** 414 tests (baseline after the req-12 merge into main).
- **After:** 420 tests (+6 across 1 new test section in
  `poker-llm.test.ts` and 1 new test in `poker-service.test.ts`).

## Coverage

- **Overall statements:** 82.6% (unchanged from baseline; was 82.6%).
- **`poker-llm.ts`:** 100% statements (the new `resolvePokerApiKey`
  is 100% line/branch/function covered by the 5 priority tests).
- **`poker-service.ts`:** 94.66% statements (up from 94.64%; the
  new `LlmError` redaction branch is covered by the new test).
- **`llm-config-service.ts`:** 95.31% statements (unchanged; the
  new `getAgentDir()` getter is a one-liner reached by the existing
  `list()` test).

## Code review

- **code-reviewer subagent:** APPROVED — 0 CRITICAL, 0 HIGH, 2
  MEDIUM (priority logic duplicates `key-resolver.ts`; consider a
  malformed-`models.json` test), 1 LOW (style preference for
  `agentDir` optional vs required).
- **security-reviewer subagent:** APPROVED — 0 CRITICAL, 0 HIGH,
  2 LOW (apply redact to `LlmError` branch — fixed; whitespace-only
  key check in `key-resolver.ts` — pre-existing, left for backlog).
- Both findings either addressed inline (security LOW #1) or
  noted as scope-of-this-fix tradeoffs (others).

## Locked contracts (don't break)

- **`LlmDecideDeps.agentDir: string` is required.** An empty string
  is the documented opt-out for tests that don't reach the disk
  read path. Do not make this optional; the explicit `""` is a
  clearer signal than an implicit `undefined`.
- **`resolvePokerApiKey` priority order:** `auth.json` (api_key) →
  `models.json.providers[provider].apiKey` → env var. Matches
  `LlmConfigService.ping` for the first two tiers. Do not reorder
  without updating both call sites in lockstep.
- **OAuth entries are skipped.** A user who `pi /login`'d a
  Claude Pro/Max account will still see `missing_api_key` here —
  this is by design (we don't have a way to call
  `completeSimple` with an OAuth access token, and Pi's own
  `AuthStorage.getApiKey` refresh flow is not exposed to the
  app-shell). UI already surfaces the "去终端跑 `pi /login`" hint
  for OAuth providers; we just don't have a way to bridge the
  token to the poker LLM call. **P1 backlog: OAuth refresh in
  poker-llm.**
- **`mapLlmErrorToMessage` redacts both branches** (`LlmError` and
  raw `Error`). New `LlmError` constructors must use static
  Chinese literals (the spec contract) but the redactor is the
  load-bearing safety net for any future key-fragment leak.

## Verification

- **Automated:** `npx vitest --run` → 420 pass (was 414); `npx vitest
  --run --coverage` → 82.6% statements; `npm run typecheck:node` →
  0 errors; `npm run build` → 0 errors.
- **User-verified (2026-06-18, post-merge on `main`):** desktop
  end-to-end with `pi /login` "API key" mode + `provider=minimax`.
  `poker-auto-helper` text went from
  `LLM 不可用：[missing_api_key] 未配置 API key → 已回退到规则引擎`
  to absent, and the LLM (not the rule engine) actually drove the
  play calls. Path: `resolvePokerApiKey` priority #1
  (`auth.json["minimax"]` `type: "api_key"`) → `completeSimple` →
  LLM JSON → `play` POST. Matches the design intent in §5.1.2
  (now corrected: the spec was wrong to point at
  `getEnvApiKey`; the implementation correctly goes through
  `resolvePokerApiKey`).

## Open questions / next steps

- **OAuth users are still unverified.** The fix unblocks
  `api_key`-type credentials (the case we tested). OAuth-only
  users (Claude Pro/Max, ChatGPT Plus, GitHub Copilot —
  `auth.json` `type: "oauth"`) were not exercised in the
  2026-06-18 desktop e2e. The current `resolvePokerApiKey`
  explicitly skips OAuth entries (the `completeSimple` call
  shape is `{ apiKey: string }`, not a refreshed OAuth bearer
  token). Three possible next moves, none of which is in this
  branch: (a) wire poker-llm through Pi's
  `AuthStorage.getApiKey` refresh flow (cross-process auth
  state — non-trivial), (b) add a renderer hint "OAuth users:
  `pi /login` then `export $TOKEN=<...>` or add an
  `api_key`-type entry alongside the OAuth one", (c) accept the
  gap and document it. P1 backlog.
- **Key resolver duplication.** `resolvePokerApiKey` and
  `resolveApiKey` in `shared/llm-config/key-resolver.ts` use the
  same priority for the first two tiers. A future refactor could
  collapse them into one helper; out of scope here.

## How to verify locally

```bash
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-poker-llm-keyresolve/packages/app/electron-app
npx vitest --run                            # 420 tests
npx vitest --run test/main/poker/poker-llm.test.ts   # 26 tests
npx vitest --run test/main/poker/poker-service.test.ts   # 48 tests
npx vitest --run --coverage                 # overall 82.6% statements
npm run typecheck:node                      # 0 errors
npm run build                               # 0 errors
```
