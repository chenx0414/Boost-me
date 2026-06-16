---
name: feishu-chat-bot
description: Build, test, or debug the `--mode feishu-chat-bot` long-connection CLI in `packages/coding-agent`. Use whenever the user mentions Feishu bots, im.message.receive_v1, tenant_access_token, WebSocket connection issues, or wants to add/change anything in `src/modes/feishu-*` or `src/feishu-config.ts`.
---

# Feishu chat-bot mode — working knowledge

This skill is a project-level reference for the `feishu-chat-bot` mode in
`packages/coding-agent`. Read this before touching the protocol layer.

## Architecture (3 files)

| File | Lines | Role |
|---|---|---|
| `src/modes/feishu-socket.ts` | ~310 | WebSocket client + REST sender. Owns `FeishuSocket` class. |
| `src/modes/feishu-chat-bot.ts` | ~240 | CLI mode `runFeishuChatBotMode(runtime, opts): Promise<never>`. Owns the per-chatId session-prompt loop. |
| `src/modes/ws.d.ts` | ~55 | Local `ws` package types (narrow; we don't depend on `@types/ws`). |
| `src/feishu-config.ts` | ~50 | `readFeishuConfig` / `writeFeishuConfig` for `~/.pi/agent/feishu.json`. Ported from boost-me. |

Plus fakes + tests (3 fakes, 4 test files, 35 cases total).

## Protocol cheatsheet

**Token (REST, POST):**
```
POST https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal
Content-Type: application/json; charset=utf-8

{"app_id": "...", "app_secret": "..."}
→ {"code": 0, "tenant_access_token": "t-...", "expire": 7200}
```
Cache: full 2h TTL, refresh-on-miss. Errors include `code !== 0`, `HTTP 5xx`, network blips.

**WebSocket long-connection:**
```
WSS: wss://open.feishu.cn/connection/ws?access_token=<token>
        # /open-apis/socket/v1/connect is RETIRED (404 as of 2024+)
Frames: JSON
  - Outbound: {"type": "ping"} every ~30s (server responds with {"type": "pong"})
  - Inbound: {"type": "event", "header": {"event_type": "im.message.receive_v1"}, "event": {message: {...}, sender: {...}}}
```

**Send message (REST, POST):**
```
POST https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id
Authorization: Bearer <token>
Content-Type: application/json; charset=utf-8

{"receive_id": "<chatId or open_id>", "msg_type": "text", "content": "{\"text\":\"...\"}"}
```

## Environment variables

| Var | Default | Purpose |
|---|---|---|
| `FEISHU_APP_ID` | (none) | Override `~/.pi/agent/feishu.json` appId |
| `FEISHU_APP_SECRET` | (none) | Override `~/.pi/agent/feishu.json` appSecret |
| `FEISHU_INSECURE_TLS` | unset | When `=1`, the WebSocket layer injects `https.Agent({ rejectUnauthorized: false })` for corporate TLS-inspection proxies. **Explicit toggle, never auto-detected from `NODE_TLS_REJECT_UNAUTHORIZED`** (production safety). |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Override the agent dir (also moves `feishu.json` lookup) |

## Default impl is `ws`, NOT `globalThis.WebSocket`

Why: Node 22's built-in `WebSocket` does **not** surface HTTP 4xx/5xx
during the WS upgrade — it silently hangs in CONNECTING for the full
TCP timeout. `ws` exposes `on("unexpected-response", cb)` which we hook
to log the real failure (see `feishu-socket.ts:onunexpectedResponse`).

To swap back (e.g. if `ws` ever breaks): pass `WebSocketImpl` in
`FeishuSocketOptions`. The FakeWs in `feishu-socket.fakes.ts` works
with both — its `onclose` accepts an object; `ws` passes positional
args. `openSocket` normalizes via a small wrapper.

## arg-shape quirks

`ws` and `globalThis.WebSocket` (and our FakeWs) differ in event-callback
arg shapes:
- `onclose`: `ws` calls `(code, reason)` positional; the others call `({code, reason})`. `openSocket` wraps.
- `onerror`: `ws` puts the actual `Error` on `ev.error`; globalThis gives a generic `ErrorEvent`. `openSocket` unwraps.
- `onopen`, `onmessage`: identical.

When writing fakes, match the FakeWs contract (object-style `onclose`).

## Tests

Run from `packages/coding-agent`:
```bash
npx vitest --run src/modes/feishu-socket.test.ts src/modes/feishu-chat-bot.test.ts \
  src/feishu-config.test.ts src/cli/args.test.ts
# 35/35 expected
```

`test/feishu-socket.test.ts` uses `startConnect(socket)` (defined in the
file) to drive the async connect chain to the point where `lastWs` is
defined; tests then `lastWs?.emitOpen()` etc. This is the standard
pattern when mocking a `WebSocketImpl` factory.

## Manual e2e against real Feishu

1. App must have **long-connection event subscription enabled** in
   飞书开放平台 admin (Event Subscription panel — "使用 长连接 接收事件").
2. Add at least the `im.message.receive_v1` event.
3. `im:message` / `im:message:send_as_bot` permissions enabled.
4. App version published.
5. Write `~/.pi/agent/feishu.json` with `appId` + `appSecret` (chmod 600), OR set `FEISHU_APP_ID` + `FEISHU_APP_SECRET`.
6. Run `node dist/cli.js --mode feishu-chat-bot`.
7. Send a message in 飞书 to the bot; expect a reply.
8. `/setMain` in the chat should set `mainChatId` in `feishu.json`.

### E2E troubleshooting

| Symptom | Likely cause |
|---|---|
| `socket state=error (websocket error)` (old code) / `socket state=error (unexpected HTTP 200 OK during WS upgrade)` (new code) | Long-connection NOT enabled for this app. App returns 200 HTML for ALL wss:// paths. |
| `socket state=error (unexpected HTTP 404 Not Found during WS upgrade)` | Wrong endpoint path. Check `SOCKET_URL` constant. |
| `socket state=error` followed by `socket state=disconnected` repeatedly | TLS-inspection proxy. Set `FEISHU_INSECURE_TLS=1` (only in dev). |
| Connected but no inbound messages | App's "事件订阅" doesn't have `im.message.receive_v1` added. |
| `sendText` returns `code: 99991663` | Bot not in the chat (or no `im:message` permission). |
| `sendText` returns `code: 99991668` | tenant_access_token invalid; check that the token actually populates. |
| Bot gets "Missing access t..." in 飞书 client | Token URL-encoding issue. The impl uses `encodeURIComponent`. |

## Design constraints (from boost-me parent)

- **No escalation / dispatcher / writer permission** — those are boost-me product features, out of scope for MVP. The MVP is a single-session read+reply loop with per-chatId lock.
- **No mainChatId routing** — `/setMain` persists but the dispatcher that uses it is not implemented.
- **No token refresh timer** — cached for full 2h; if server revokes, next `sendText` fails until reconnect.
- **No ack frame** — server re-sends 3s after delivery. Consumer must dedup by `messageId`.
- **Region hardcoded** — only `open.feishu.cn` (China). `FeishuSocketOptions.endpoint` is the extension point.

## Local type declarations — why a hand-rolled `.d.ts`

`@types/ws` is not a dep. `src/modes/ws.d.ts` declares only the surface
`feishu-socket.ts` actually uses (`new WebSocket(url, opts)`, `onopen`,
`onmessage`, `onclose`, `onerror`, `on("unexpected-response", cb)`,
`on(event, listener)`, `send`, `close`, `terminate`). If the project
later adds `@types/ws`, delete this file.

## What NOT to do

- ❌ Don't import `@larksuiteoapi/node-sdk` — not in `node_modules`, requires network. The MVP is hand-rolled.
- ❌ Don't read `NODE_TLS_REJECT_UNAUTHORIZED` to auto-bypass TLS — production safety. Use the explicit `FEISHU_INSECURE_TLS=1` opt-in.
- ❌ Don't add a token refresh timer before the basic e2e works — premature complexity. Add it once the upstream is stable.
- ❌ Don't mutate `state.errors` array in place — supervisor pattern is "spread + replace" (immutability rule from `AGENTS.md`).

## Cross-references

- Spec: `docs/spec/2026-06-15-boost-me-rebuild-design.md`
- Implementation notes: `docs/implementation-notes.html` §1.1, §2, §5.7
- Handoff: `docs/handoff/2026-06-15-wt-gateway-feishu-session.md`
- Boost-me parent (for the parts we cut from MVP):
  `/Users/xzc/Downloads/boost-me/packages/coding-agent/src/modes/feishu-chat-bot.ts` (~1100 lines, has escalation + student session + dispatcher + writer permission)
