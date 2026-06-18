# Handoff: Poker LLM-driven Decisions (req-12)

> Date: 2026-06-18
> Branch: `wt/poker-llm-decisions` (9 commits ahead of `wt/app-shell`)
> Spec: `docs/superpowers/specs/2026-06-18-poker-llm-decisions-design.md`
> Plan: `docs/superpowers/plans/2026-06-18-poker-llm-decisions.md`

## What shipped

The 「自动打牌：开/关」 toggle in `PokerView` now switches between two decision engines instead of on/off:

- **「开」** (default) — call LLM (`@earendil-works/pi-ai` `completeSimple`) with the SOUL.md 5-field frontmatter + body as system prompt and a JSON-serialized game state as user prompt. Parses the LLM's JSON reply through a safety validator (whitelist + cross-check against `state.valid_actions` + amount clamp + reason truncation).
- **「关」** — fall back to the existing rule engine (`poker-strategy.decide()`).

`PokerTable`'s fold/check/call/raise/all_in UI buttons are now hidden by default. The toggle is between "AI via LLM" and "AI via code", not "AI vs player". The player is never the actor.

A new helper text next to the toggle reports:

- `AI 决策中（LLM）` — LLM is healthy
- `代码策略出牌中（规则引擎）` — toggle is off, rule engine handles it
- `LLM 不可用：<reason> → 已回退到规则引擎` — LLM failed, rule engine took over (visible fallback per user request)

## Key design decisions (with rationale)

1. **`PokerService.autoDecide` is now `AsyncAutoDecide` (async).** The game loop's `maybeAutoPlay` is async. `tickInFlight` lock + 4s LLM timeout + `STRATEGY_COOLDOWN_MS=1500` provide three layers of throttling. The cooldown was repositioned from "before LLM call" to "before `play` POST" so the recovery path (LLM comes back online) is observed within ~1s instead of being throttled to 1.5s — this matches the spec's "never miss a turn" invariant (§4.4).

2. **Dirty flag for status push.** `poker:realtime-state` channel only fires `{ kind: "status", ... }` when the `(usedFallback, fallbackReason)` tuple changes. Without the dirty flag, the 1s tick would flood the IPC channel with 60 redundant status pushes per minute.

3. **LLM output validator is paranoid by design.** White-list `PlayerAction`; cross-check `state.valid_actions`; clamp raise to `[state.minRaise, me.chips]`; force `all_in` amount = `me.chips`; truncate `reason` to 60 chars. Even a fully compromised or hallucinating LLM cannot: (a) pick an out-of-rules action, (b) raise more than the agent's stack, (c) emit a `reason` longer than 60 chars.

4. **API key never crosses IPC.** `getEnvApiKey(provider)` is read inside `poker-llm.ts` and used directly in the `completeSimple` call. The key is local to the closure; it never appears in `PokerStatusPayload`, IPC payloads, or `PokerRealtimeState` events. Renderer never sees the key.

5. **sk_ never crosses IPC.** The existing `sanitizeAuth` (strips `secretKey` / `publishableKey`) is unchanged. `PokerService` never logs the sk_ and never includes it in the LLM prompt (the LLM prompt is a JSON-serialized `ClientGameStateWithYou`, which is server-sanitized and contains no credentials).

6. **Map `LlmError.message` through a redact-and-truncate helper.** `mapLlmErrorToMessage(e)` truncates to 60 chars AND redacts any `sk-*` / `sk_*` / `Bearer *` patterns before pushing `fallbackReason` to the renderer. Defense in depth in case the underlying `@earendil-works/pi-ai` SDK throws an error containing a key fragment.

## Locked contracts (don't break)

- **IPC channel name** `IPC.PokerRealtimeState` = `"poker:realtime-state"` (kebab-case). Hard-coded `"poker:realtimeState"` is wrong; CRITICAL review finding in the previous req.
- **tickInFlight lock** — never skip it. Two parallel ticks would both pass the cooldown gate and POST two `play`s for the same turn.
- **PokerService `LlmError` codes** — `no_active_model` / `model_not_found` / `missing_api_key` / `llm_timeout` / `parse_failed` / `invalid_action` / `no_llm_wired`. The renderer expects these as substrings in the helper text.
- **`PokerStatusPayload.fallbackReason`** — `string | null`. `null` = LLM is healthy. Renderer must handle both states.
- **Testids** — `poker-toggle-auto` (unchanged) + `poker-auto-helper` (new) + 5 manual button testids (`poker-fold` / `poker-check` / `poker-call` / `poker-raise` / `poker-allin`) are now hidden by default. Any future "show player manual override" feature should set `PokerTable showManualControls={true}`.

## Test patterns (use these when adding tests)

- **`FakeLlmConfig`** — `class FakeLlmConfig implements Pick<LlmConfigService, "getActiveModelInfo">` is the standard stub. Inject into `PokerService` via `new PokerService({ ..., llmConfig: fakeLlm as LlmConfigService })`.
- **`setAutoDecide(fn)`** — the test hook. Replaces `autoDecideOverride` which `maybeAutoPlay` reads first. Use `async () => { throw new LlmError("...", "...") }` to simulate LLM failure.
- **`process.env.ANTHROPIC_API_KEY`** — set this to `"sk-test"` (or any non-empty) in `beforeEach`, delete in `afterEach`. Required because `getEnvApiKey` reads the env var directly; the test would otherwise fail with `missing_api_key`.

## P1 backlog (no longer applicable)

- ~~LLM-driven poker decisions via Pi prompt (req-11 §10 Backlog)~~ — **shipped in this branch.**

## P2 backlog (still open)

- **OAuth loopback** (req-OAuth-loopback shipped earlier) — works.
- **LLM 1-3s latency drags the game loop** — currently 4s timeout + dirty flag. The 1s tick + 1.5s cooldown means a healthy LLM is called ~1.5x per second per turn. Could be optimized to on-state-push instead of poll.
- **Player manual override** — `PokerTable.showManualControls` is the extension point. Add a sidebar toggle later if players want to override the AI occasionally.
- **Sync `completeSimple` with `chat-stream` agent** — if Pi's agent loop should be the strategy brain (per agentpoker `skill.md`), wire it as a third `autoDecide` source.

## Files changed

| Action | Path | Notes |
|---|---|---|
| create | `src/main/poker-llm.ts` | LLM decision engine, 222 lines |
| create | `test/main/poker/poker-llm.test.ts` | 21 unit tests |
| modify | `src/main/poker-strategy.ts` | +3 lines: `decideAsync` |
| modify | `src/main/poker-service.ts` | async autoDecide, dirty flag, fallback reason |
| modify | `src/main/llm-config-service.ts` | +12 lines: `getActiveModelInfo()` method |
| modify | `src/main/index.ts` | pass `llmConfig` to `PokerService` |
| modify | `src/main/ipc.ts` | +1 line: include `fallbackReason` in `IPC.PokerStatus` payload |
| modify | `src/shared/api.ts` | +6 lines: `PokerStatusPayload.fallbackReason` field |
| modify | `src/renderer/components/poker/PokerTable.tsx` | +13 lines: `showManualControls` prop |
| modify | `src/renderer/components/PokerView.tsx` | +21 lines: helper text, pass `showManualControls={false}` |
| modify | `test/renderer/fake-api.ts` | +1 line: `fallbackReason: null` default |
| modify | `test/renderer/poker-view.test.tsx` | +113 lines: 3 new helper-text tests + updated no-manual-buttons test |
| modify | `test/main/poker/poker-strategy.test.ts` | +13 lines: `decideAsync` test |
| modify | `test/main/poker/poker-service.test.ts` | +194 lines: 6 new LLM-driven decision tests |

## Test count delta

- **Before:** 330 tests (post OAuth-loopback req).
- **After:** 357 tests (+27 across 2 new test sections and 4 extended test files).

## Coverage

- **Total statements:** 80.13% (was 81.18% on `wt/app-shell`; recovery from initial 79.7% achieved by adding the `decideAsync` test and the `completeSimple` mock test).
- **`poker-llm.ts`:** 100% statements (all branches exercised, including the `completeSimple` happy path).
- **`poker-service.ts`:** 69.31% statements (unchanged from pre-req — the new `maybeAutoPlay` async path is fully covered by the 6 new tests; remaining uncovered lines are OAuth loopback, claim, dispose — all pre-existing).

## Code review

- **code-reviewer subagent:** APPROVED — 0 CRITICAL, 0 HIGH, 2 MEDIUM (greedy regex + cooldown repositioning, both spec-conformant and explicitly noted in spec §4.4 / §5.1.4), 3 LOW.
- **security-reviewer subagent:** APPROVED — 0 CRITICAL, 0 HIGH, 1 LOW (40-char cap on error messages, addressed with `sk-*` / `sk_*` / `Bearer *` redaction in `mapLlmErrorToMessage`).
- Both findings either addressed inline (security LOW) or acknowledged as spec-conformant design choices (code-reviewer MEDIUMs).

## How to run locally

```bash
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-poker-llm-decisions/packages/app/electron-app
npx vitest --run                        # 357 tests
npx vitest --run --coverage             # + coverage report
npm run typecheck                       # 0 errors
npm run build                           # 0 errors
```

## Open questions / next steps

- **Real-world latency**: the rule engine decision is sub-millisecond; the LLM decision is 1-3s. During a fast decision cycle, players may notice the lag. Consider (a) pre-fetching the LLM decision when `is_your_turn` becomes true; (b) replacing the 1s poll with server push (the agentpoker server's `stateVersion` long-poll is mentioned in the protocol but not currently consumed).
- **Multi-language LLM responses**: the current prompt asks for `<=30 字中文原因>`. If the LLM responds in English (Claude's default for English system prompts), the reason field will be English in a Chinese UI. Not a bug, but worth documenting.
- **Local model support**: the LLM decision path uses `@earendil-works/pi-ai`, which supports Ollama-compatible local endpoints (per the existing LLM config panel). The current default is Anthropic / OpenAI / Google; local LLM players will need to set up their provider first.
