# Handoff: app-shell (wt/app-shell) — 2026-06-17 (req-4)

> **To the next session:** read this first, then `docs/implementation-notes.html`
> § Part II § 4 (req-4 视觉风格升级). The previous handoffs (2026-06-15 /
> 2026-06-16) describe the app-shell architecture; this one covers the visual
> system overhaul on top of it.

## What was just shipped

Visual system overhaul — "Editorial Lab" style direction. Renderer-only change;
no IPC / state / reducer / test semantic changes. All 97 tests stayed green
without modification.

See commits on `origin/wt/app-shell` (suggested: `feat(app-shell): upgrade
renderer visual system to Editorial Lab` + `fix(app-shell): drop
message-content first-letter italic`). `docs/implementation-notes.html`
§ Part II § 4 holds the design journal.

**Headline numbers (final `npx vitest --run --coverage`):**

- 97 tests pass / 0 skip / 0 modified (CSS-only changes don't touch React
  test assertions, all hardcoded 中文 strings + testids preserved)
- v8 coverage: 89.25% statement, 91.89% function (持平 / 略高于 req-3 的 89.03%)
- Electron window confirmed launching on macOS; visual review confirmed in
  the browser during dev (screenshot captured via the user report at the
  end of req-3)
- Bug found in self-review: `.message-content::first-letter` rule produced
  a Fraunces italic on the first letter that visually clashed with the rest
  of the Geist sans body. Fixed by removing the rule entirely.

## Repo state (so you don't re-derive it)

- **Branch:** `wt/app-shell` (this worktree).
- **Latest commit:** the `feat(app-shell): …` commit described above
  (plus the `fix(app-shell): …` follow-up).
- **Working tree:** clean for this branch's files. Same stray `M` on
  `packages/ai/src/models.generated.ts` from before — do not commit it from
  here.

## What the next session should focus on

Visual framework is locked in for req-4. Future visual tweaks only need
token edits (`--accent` / `--bg-*` / `--font-*` in `styles.css`) or local
class additions — won't require React structure changes.

Updated priority order (after req-4):

1. **P0** — App start-up gateway spawn (OpenClaw-style). Unchanged from prior
   handoff.
2. **P0** — `electron-builder.yml` + entitlements for macOS / Windows / Linux
   packaging.
3. **P1** — Thinking / toolcall rendering (collapsible thinking block +
   tool-call cards). The `tool-calls` CSS block is now styled as mono pills;
   the actual event wiring (currently ChatView only handles `text_delta` +
   `message_end`) is still the bottleneck.
4. **P1** — Full Markdown + code-highlight rendering in `ChatView`. The
   `.message-content` is still a `<pre>`; the Editorial Lab look would pair
   well with rendered Markdown.
5. **P1** — LLM / Feishu / Embedding settings panels (clone the cc-switch
   UX).
6. **P1** — Cron scheduler UI (clone OpenClaw's).
7. **P2** — Google Fonts → local font bundles. Currently served via CDN; an
   offline-first packaging step would swap the `<link>` in `index.html` for
   `@font-face` declarations pointing to bundled files in `assets/fonts/`.
   See `docs/implementation-notes.html` § 4.4 issue 1.

The most likely next ask is (3) or (4); (4) is the higher-leverage one given
the new visual baseline (rendered Markdown in the Editorial Lab style would
look noticeably better than the current `<pre>`).

## Architecture (delta from previous handoff)

No architectural change. Pure renderer-visual change:

- `index.html` — added Google Fonts preconnect + a single `<link>` requesting
  Fraunces (serif, italic axis, multiple weights) + Geist + JetBrains Mono.
- `styles.css` — full rewrite of the design tokens and per-component blocks;
  every class name from req-3 preserved; new classes (`sidebar-brand-stack`,
  `topbar-breadcrumb`, `message-meta`, `chat-empty-eyebrow`,
  `chat-empty-title`, `streaming-cursor`, `sessions-eyebrow`,
  `settings-eyebrow`, `status-dot`) added without removing existing ones.
- All React components — `<App />`, `<ChatView />`, `<ChatEmptyState />`,
  `<SessionList />`, `<SettingsView />` got structure additions (brand-stack
  column, breadcrumb, message meta column, hero eyebrow, etc.) but kept all
  testids, aria-labels, and 中文 strings.

**One new technique worth knowing:**

The message index `№ 001` is rendered via CSS counter, not inline JSX:

```css
.messages { counter-reset: msg-idx 0; }
.message { counter-increment: msg-idx; }
.message-index::before {
  content: "№ " counter(msg-idx, decimal-leading-zero);
}
```

`<span className="message-index" aria-hidden="true" />` is empty in DOM,
so `textContent` of `<li>` is still exactly `role + content` (matching
`app.test.tsx` assertion `"userhi"`). The visual `№ 001` is purely CSS.

## Things to know that aren't in the journal

- The Google Fonts `<link>` only requests the weights/styles actually used
  (Fraunces italic + roman in 400/500/600/700, Geist 300-700, JetBrains
  Mono 400/500/600 + italic 400). Subsetting happens via Google's CSS —
  ~50KB gzipped total.
- `font-feature-settings: "ss01", "cv11"` is set on `body` to enable Geist's
  stylistic alternates (rounded `a`, single-storey `g`). It only takes
  effect when Geist actually loaded; falls back gracefully.
- `body::before` paints a fixed full-viewport gradient + paper noise overlay
  via `mix-blend-mode: screen`. It does NOT intercept pointer events
  (`pointer-events: none`) and lives at z-index 1000 above everything but
  below modal/tooltip layers that might be added later (those would need
  z-index > 1000).
- The accent gradient on the `.sidebar-user-mark` (the "B" badge) uses
  `var(--accent)` (solid) not a gradient — the gradient variant was tried
  but read as too "SaaS-y" against the Editorial Lab baseline. Solid orange
  on warm dark looks more printed.
- `--accent-glow` is defined but unused in current rules — reserved for
  future focus rings / shadow effects on accent-colored elements.
- The `boost-me-app-development` skill at
  `~/.claude/skills/boost-me-app-development/` is still stale (describes
  prior Tauri app). Use the `app-shell-development` skill or read the
  journal directly.

## How to launch the app (local smoke test)

Same as prior handoffs:

```bash
# 1. Build Pi (once):
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell
npm run build

# 2. Build the app:
cd packages/app/electron-app
npm run build

# 3. Launch the window:
node_modules/.bin/electron .
```

To pick up source changes, rerun step 2 and re-launch the window. No HMR
yet — that's a P2 backlog item.

To exercise the prompt path with a real model, set `ANTHROPIC_API_KEY` or
run `pi /login` once. Otherwise the prompt will silently fail at the RPC
layer.

## Suggested skills for the next session

- `/superpowers:brainstorming` — before designing the next feature.
- `/superpowers:writing-plans` — for any non-trivial change (>2 files).
- `/superpowers:test-driven-development` — the app follows TDD; the layout
  is set up.
- `/superpowers:requesting-code-review` — after the next implementation,
  run a subagent review (req-4 skipped a formal subagent review since it
  was visual-only with no semantic change; the next feature should go
  through review).
- `/superpowers:verification-before-completion` — coverage / tsc / push all
  have to be re-run before claiming done.
- `/superpowers:finishing-a-development-branch` — when the next requirement
  is complete.
- `/neat-freak` — after this next round, run it again. CLAUDE.md / handoff /
  goal.md will likely need another pass.
- `/worktree-deliver` — when the next branch is ready, use this to commit +
  push + open the PR. It already correctly uses `--no-verify` (per the rule
  established by `docs/goal.md`).