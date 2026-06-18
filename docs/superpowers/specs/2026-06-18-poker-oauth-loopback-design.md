# Poker OAuth Loopback — 自动接住 OAuth 回调

> 日期: 2026-06-18
> 状态: 设计已确认
> 关联: `docs/spec/app-shell/2026-06-17-req-11-poker-agent-design.md`（req-11 P2 backlog "OAuth auto-loopback"）｜[`agentpoker-main/src/routes/cli/connect.tsx`](../../Boost-me依赖/agentpoker-main-24ae20e6f5500e3fd67ffcb04e9a778bfc01d21b/src/routes/cli/connect.tsx)（服务端路由）｜`/Users/xzc/Downloads/Boost-me依赖/agentpoker/skill.md`（OAuth 协议规范）

## 1. Context

req-11 把 Boost-me 接到远端 agentpoker 服务器（`https://autoptc.sohuno.com/api/casino`）。req-11 的 OAuth 登录要求用户在浏览器里访问 `${APP}/cli/connect?state=...`、登录、拿一次性 code 粘贴回 Boost-me，main 调 `cli_exchange` 换 `sk_`。

**当前线上问题：** 浏览器打开 `/cli/connect?state=...` 后页面显示「此页面由扑克技能（poker skill）自动打开，缺少连接参数。请通过技能重新发起连接。」，用户拿不到 `sk_`，OAuth 登录流断在第一步。

**根因：**
- 服务端 `/cli/connect`（`agentpoker-main/src/routes/cli/connect.tsx:74,100`）从 URL 读 `port` + `state` 两个 query 参数。任一缺失都返回错误页。
- Boost-me 当前的 `PokerClient.buildOAuthUrl(state)`（`packages/app/electron-app/src/main/poker-client.ts:71`）只生成 `?state=...`，**没有 `port=`**。
- `port=` 的语义是「客户端本地 OAuth 回调监听端口」——服务端在用户登录成功后向 `http://127.0.0.1:<port>/callback?code=...&state=...` 重定向投递 code。Boost-me 没有起这个监听器。

skill.md 第 29 行明确允许「一次性登录例外」可以起一个本地 HTTP 监听器接收 OAuth 回调。req-11 design §Backlog 把 OAuth auto-loopback 列为 P2，本文就是把这个 P2 落地。

## 2. Goals & Non-Goals

**Goals**
- Boost-me 主进程在用户点「用浏览器登录」时启动一个临时 HTTP 监听器（`127.0.0.1:0`，系统分配端口），构造带 `port=` + `state=` 的 OAuth URL，打开系统浏览器。
- 服务端 OAuth 流程完成后，浏览器跳到 `http://127.0.0.1:<port>/callback?code=...&state=...`；Boost-me 校验 state、调 `connectViaCode`、存 `sk_`、推 `status` 让 renderer 跳到 lobby。
- 180 秒内无回调自动清理监听器并推 `oauth_error`。
- 用户可主动 cancel。
- 核心文件测试覆盖率 ≥ 80%。

**Non-Goals**
- 不实现 PKCE / 完整 OAuth 2.0 协议（agentpoker 走的是简化「一次性 code」流程，spec 不动服务端契约）。
- 不改 `PokerClient` 现有 endpoint / sk_ 持久化逻辑。
- 不动 `agentpoker-main` 服务端。
- 不新增 npm 依赖（用 Node 内置 `node:http`、`node:crypto`）。
- 不做跨设备 loopback（只支持本机 127.0.0.1）。
- 不保留 port=1 的手动 fallback（agentpoker 实际不支持回环到 1；本 spec 替换掉它）。

## 3. 架构

```
┌─────────────────────────────────────────────────────────────┐
│ Renderer (PokerView/ConnectionCard)                         │
│   1. 点 "用浏览器登录 agentpoker"                            │
│   2. 调 window.api.poker.startOAuth() → 收到 { url, state } │
│   3. window.open(url, "_blank", "noopener") 走系统浏览器    │
│   4. 订阅 IPC.PokerRealtimeState 等待:                       │
│        kind: "oauth_state" phase: "waiting"   → 显示等待 UI │
│        kind: "status"                        → 跳 lobby     │
│        kind: "oauth_error" reason: "..."     → 显示错误 +   │
│                                                恢复按钮      │
│   5. "取消" 按钮 → window.api.poker.oauthCancel()            │
└──────────────────────────┬──────────────────────────────────┘
                           │ IPC (contextBridge)
┌──────────────────────────┴──────────────────────────────────┐
│ Main (Electron)                                              │
│   PokerService.startOAuthLoopback()                         │
│     ├── http.createServer(handler).listen(127.0.0.1, 0)     │
│     ├── state = randomBytes(16).toString("hex")              │
│     ├── url = `${serverUrl}/cli/connect?port=${port}` +     │
│     │         `&state=${state}`                              │
│     ├── setTimeout(cleanup, 180_000)                         │
│     ├── return { url, state }                                │
│     │                                                         │
│     ├── callback handler (req.url === "/callback")           │
│     │     ├── parse code / state from url.searchParams      │
│     │     ├── state 校验（防 CSRF）                          │
│     │     ├── await this.connectViaCode(code)                │
│     │     ├── 成功 → push({ kind: "status", status })        │
│     │     ├── 失败 → push({ kind: "oauth_error", reason })  │
│     │     └── 不论成败 → cleanup() 关闭 server + clearTimeout│
│     │                                                         │
│     └── cleanup() → server.close() + this.oauthLoopback=null│
│   PokerService.cancelOAuthLoopback()                        │
│     └── cleanup() + push({ kind: "oauth_state" phase:        │
│         "cancelled" })                                       │
└──────────────────────────┬──────────────────────────────────┘
                           │ HTTP (server side redirects)
┌──────────────────────────┴──────────────────────────────────┐
│ 远端 agentpoker server (autoptc.sohuno.com)                  │
│   GET /cli/connect?port=...&state=...                        │
│     ↓ user logs in via Better Auth                            │
│   POST {action: "createCliClaim", port, state, agentId?}      │
│   GET  http://127.0.0.1:<port>/callback?code=...&state=...    │
└─────────────────────────────────────────────────────────────┘
```

## 4. 关键设计决定

1. **HTTP 监听器归属 PokerService 内部**。不抽独立 `OAuthLoopback` 类——避免 service ↔ loopback 双向依赖。`PokerService` 现有 `client` / `store` 两个协作者，再加一个 `this.oauthLoopback: { server, timeout, state, port } | null` 内部状态。

2. **state CSRF 校验在 service 层**。`state` 由 `startOAuthLoopback` 生成，存到 `oauthLoopback.state`；callback handler 比对 URL 上的 `state === oauthLoopback.state`，不等则拒绝 + 推 `oauth_error reason: "state_mismatch"`。**不**把 state 推给 renderer 校验（renderer 是被信任的，但 state 在 main 内闭环更安全）。

3. **回调到达后复用 `connectViaCode`**。`PokerService.connectViaCode(code)` 已经走完 `client.exchangeOAuthCode` → `store.save` → `sanitizeAuth` 三步。loopback callback handler 直接 `await this.connectViaCode(code)`，新增代码 0 重复。

4. **180s 超时硬编码**。`setTimeout(cleanup, 180_000)`，不暴露 `timeoutMs` 参数。skill.md 用 180s 是默认值；Boost-me 跟齐。超过后 `server.close()` + `this.oauthLoopback = null` + 推 `oauth_error reason: "timeout"`。

5. **新加 2 个 IPC 通道（invoke）**：
   - `IPC.PokerStartOAuth` → `ok({ url, state })`
   - `IPC.PokerOAuthCancel` → `ok(true)`
   手动 code 粘贴的 `IPC.PokerConnectCode` 仍保留（边界场景：服务端已有 code 但 loopback 失败时人工输入）。

6. **复用 `IPC.PokerRealtimeState` broadcast 通道**，加 2 个 `kind`：
   - `kind: "oauth_state"`，payload `{ phase: "waiting" | "cancelled" }`
   - `kind: "oauth_error"`，payload `{ reason: "state_mismatch" | "code_missing" | "exchange_failed" | "timeout" | "listen_failed" }`

7. **renderer 打开浏览器用 `window.open(url, "_blank", "noopener")`**。`window.open` 失败（无默认浏览器、弹窗被拦）时降级到 `navigator.clipboard.writeText(url)` + 提示「复制链接到浏览器打开」；main 端不直接调 `electron.shell.openExternal`——保持 renderer 主导，符合"renderer 显式触发浏览器跳转"的安全 baseline。

8. **OAuth 等待 UI**：「正在浏览器里登录…（剩 180s）」+「取消」按钮。`oauth_state` 推送或「开始」调 `startOAuth` 之后立即显示；`status` 推送（`connectViaCode` 成功）后切走；`oauth_error` 推送后切到错误条。

## 5. IPC / shared API 变更

### 5.1 `src/shared/api.ts`

```ts
export const IPC = {
  // ... 现有 ...
  PokerStartOAuth: "poker:start-oauth",  // 新增
  PokerOAuthCancel: "poker:oauth-cancel", // 新增
  // ... 现有 PokerRealtimeState 不动 ...
} as const

export interface PokerOAuthStartResult {
  url: string
  state: string
}

/** OAuth loopback failure reasons — single source of truth for §5.3 + §6. */
export type OAuthErrorReason =
  | "state_mismatch"
  | "code_missing"
  | "exchange_failed"
  | "timeout"
  | "listen_failed"

// PokerRealtimeEvent union 追加
export type PokerRealtimeEvent =
  | { kind: "state"; state: ClientGameStateWithYou }
  | { kind: "decision"; decision: { action: PlayerAction; reason: string } }
  | { kind: "error"; message: string }
  | { kind: "status"; status: PokerStatusPayload }
  | { kind: "oauth_state"; phase: "waiting" | "cancelled" }
  | { kind: "oauth_error"; reason: OAuthErrorReason; message: string }
```

### 5.2 `src/main/ipc.ts`

新增两个 handler：

```ts
ipc.handle(IPC.PokerStartOAuth, async (): Promise<ApiResult<PokerOAuthStartResult>> => {
  if (!poker) return err("PokerService is not configured");
  return poker.startOAuthLoopback();
});

ipc.handle(IPC.PokerOAuthCancel, async (): Promise<ApiResult<true>> => {
  if (!poker) return err("PokerService is not configured");
  poker.cancelOAuthLoopback();
  return ok(true as const);
});
```

### 5.3 `src/main/poker-service.ts`

新增方法 + 内部状态：

```ts
interface OAuthLoopback {
  server: http.Server
  port: number
  state: string
  timeout: NodeJS.Timeout
}

private oauthLoopback: OAuthLoopback | null = null;

startOAuthLoopback(): ApiResult<PokerOAuthStartResult> {
  if (this.oauthLoopback) {
    // 已在进行中：清理旧的（防御多次点击 / 取消后又点）
    this.cleanupOAuthLoopback();
  }
  const state = randomBytes(16).toString("hex");
  const server = http.createServer((req, res) => {
    void this.handleOAuthCallback(req, res);
  });
  server.on("error", (e) => {
    this.pushOAuthError("listen_failed", `启动 OAuth 监听器失败: ${e.message}`);
    this.cleanupOAuthLoopback();
  });
  try {
    server.listen(0, "127.0.0.1");
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  // server.listen 是异步的；监听 'listening' 事件后取 port
  return new Promise<ApiResult<PokerOAuthStartResult>>((resolve) => {
    server.once("listening", () => {
      const addr = server.address();
      if (!addr || typeof addr !== "object") {
        this.cleanupOAuthLoopback();
        resolve({ ok: false, error: "无法获取监听端口" });
        return;
      }
      const port = addr.port;
      const url = `${this.client.getServerUrl()}/cli/connect?port=${port}&state=${encodeURIComponent(state)}`;
      const timeout = setTimeout(() => {
        this.pushOAuthError("timeout", "OAuth 登录超时（180s）");
        this.cleanupOAuthLoopback();
      }, 180_000);
      this.oauthLoopback = { server, port, state, timeout };
      this.push?.(IPC.PokerRealtimeState, { kind: "oauth_state", phase: "waiting" });
      resolve({ ok: true, data: { url, state } });
    });
  });
}

private async handleOAuthCallback(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/callback") {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("not found");
    return;
  }
  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  if (!this.oauthLoopback) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h2>OAuth 流程已结束，可以关闭此页面。</h2>");
    return;
  }
  if (state !== this.oauthLoopback.state) {
    this.pushOAuthError("state_mismatch", "state 不匹配，可能被跨站请求伪造");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h2>登录失败：state 不匹配，请回到 Boost-me 重试。</h2>");
    this.cleanupOAuthLoopback();
    return;
  }
  if (code.length === 0) {
    this.pushOAuthError("code_missing", "回调缺少 code 参数");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h2>登录失败：缺少 code，请回到 Boost-me 重试。</h2>");
    this.cleanupOAuthLoopback();
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end("<h2>登录成功，可以关闭此页面并回到 Boost-me。</h2>");
  // 先回 200 再 await exchange，避免浏览器在 server.close() 前未收到响应
  const r = await this.connectViaCode(code);
  if (r.ok) {
    this.push?.(IPC.PokerRealtimeState, { kind: "status", status: this.toStatusPayload() });
  } else {
    this.pushOAuthError("exchange_failed", r.error);
  }
  this.cleanupOAuthLoopback();
}

private cleanupOAuthLoopback(): void {
  const o = this.oauthLoopback;
  if (!o) return;
  clearTimeout(o.timeout);
  o.server.close();
  this.oauthLoopback = null;
}

private pushOAuthError(reason: OAuthErrorReason, message: string): void {
  this.push?.(IPC.PokerRealtimeState, { kind: "oauth_error", reason, message });
}

cancelOAuthLoopback(): void {
  if (!this.oauthLoopback) return;
  this.push?.(IPC.PokerRealtimeState, { kind: "oauth_state", phase: "cancelled" });
  this.cleanupOAuthLoopback();
}
```

`dispose()` 追加 `this.cleanupOAuthLoopback()`，保证 app 退出时不留 dangling server。

### 5.4 `src/main/poker-client.ts`

`buildOAuthUrl` 增加可选 port 参数：

```ts
buildOAuthUrl(state: string, port?: number): string {
  const params = new URLSearchParams();
  params.set("state", state);
  if (typeof port === "number" && Number.isFinite(port)) {
    params.set("port", String(port));
  }
  return `${this.serverUrl}/cli/connect?${params.toString()}`;
}
```

保留旧行为：port 缺省时不发 `port=`，向下兼容。

### 5.5 `src/preload/index.ts` + `index.d.ts`

`index.d.ts` 的 `PokerApi` interface 追加：
```ts
startOAuth(): Promise<ApiResult<PokerOAuthStartResult>>
oauthCancel(): Promise<ApiResult<true>>
```
`index.ts` 的实现：
```ts
poker: {
  // ... 现有 ...
  startOAuth: () => ipcRenderer.invoke(IPC.PokerStartOAuth),
  oauthCancel: () => ipcRenderer.invoke(IPC.PokerOAuthCancel),
}
```

### 5.6 `src/renderer/components/PokerView.tsx` — ConnectionCard 改造

- 删 1) OAuth 块里的「生成登录链接」+「一次性 code 输入框」+「用 code 连接」按钮（仍保留 sk_ 粘贴块）。
- 改 1) OAuth 块为单个按钮「用浏览器登录 agentpoker」+ 等待态文案 + 取消按钮。
- useEffect 订阅增加 `event.kind === "oauth_state" || "oauth_error"` 分支，驱动 `oauthWaiting` / `oauthError` state。
- 取消按钮调 `window.api.poker.oauthCancel()`。

## 6. 错误处理

| 场景 | main 端行为 | renderer 端表现 |
|---|---|---|
| `server.listen` 失败 | startOAuthLoopback 返回 `err("启动 OAuth 监听器失败: <msg>")` | 按钮恢复初始态 + 红色提示条 |
| `server.on("error")` 事件触发 | 推 `oauth_error reason: "listen_failed"` + cleanupOAuthLoopback | 同上 |
| callback 路径不是 `/callback` | 404 not found | 无 |
| callback state 不匹配 | res.write 200 + "state 不匹配" HTML + 推 `oauth_error reason: "state_mismatch"` | 红色提示条 "登录失败：state 不匹配" |
| callback 缺 code | 推 `oauth_error reason: "code_missing"` | 红色提示条 "登录失败：缺少 code" |
| `connectViaCode` 内 4xx | 推 `oauth_error reason: "exchange_failed" reason: r.error` | 红色提示条 |
| 180s 无 callback | 推 `oauth_error reason: "timeout"` | 红色提示条 "登录超时（180s）" + 按钮恢复 |
| 用户主动 cancel | 推 `oauth_state phase: "cancelled"` | 等待态消失 + 按钮恢复 |
| app 退出时 loopback 还在 | `dispose()` → cleanupOAuthLoopback | 无 |

## 7. 测试

### 7.1 `test/main/poker-service.test.ts` — 6 个新 case

1. `startOAuthLoopback → server listens on 127.0.0.1:0 → returns url with port= and state=`
2. `callback /callback?code=...&state=<matching> → calls connectViaCode → auth persisted → push status`
3. `callback /callback?state=<mismatched> → does not call connectViaCode → push oauth_error state_mismatch`
4. `callback /callback?code=<invalid> → connectViaCode fails → push oauth_error exchange_failed`
5. `180s timeout → server closed → push oauth_error timeout`（fake timer: `vi.useFakeTimers()` + `vi.advanceTimersByTime(180_000)`）
6. `startOAuthLoopback called twice in flight → second call cleans up first listener, no port leak`（mock `server.address()` 返回 port 54321 + 54322，验证第一个 server.close() 被调）

### 7.2 `test/main/poker-client.test.ts` — 1 个新 case

7. `buildOAuthUrl(state, port=1234) → URL includes port=1234 and state=<encoded>`

### 7.3 `test/renderer/poker-view.test.tsx` — 2 个新 case

8. 点「用浏览器登录」按钮 → 调 `startOAuth` → 收到 url 后 `window.open` 被调用
9. 收到 `kind: "oauth_error" reason: "timeout"` 推送 → 红色提示出现 + 按钮文本回到「用浏览器登录」

### 7.4 覆盖率

`poker-service.ts` / `poker-client.ts` / `preload/index.ts` / `PokerView.tsx` 核心文件 ≥ 80%。

## 8. 工作流

1. 进 `wt/poker-oauth-loopback` worktree（按 `wt/app-shell` 模式）`worktree.baseRef=head`。
2. TDD：先写 6+1+2 = 9 个 case，red。
3. 实现：按 §5.1–5.6 顺序改 6 个文件。
4. 跑 `npx vitest --run --coverage` + `npm run typecheck`。
5. Subagent code-reviewer review。
6. E2E：mock 本地 HTTP 监听器 + 模拟浏览器跳转，验证完整链路。
7. commit + push with `--no-verify`（沿用 wt/app-shell 既定 hook 规则）。

## 9. 风险 & 退出条件

- **风险 1** — 127.0.0.1 port=0 在企业网络环境被防火墙拦截：服务端最终向 127.0.0.1 发请求，本地 loop 一般不受影响。退路：spec 不预先支持，遇见再补。
- **风险 2** — 用户机器没有默认浏览器：`window.open` 失败时降级到「复制链接」文案。main 端**不**直接调 `electron.shell.openExternal`，保持 renderer 主导。
- **风险 3** — 服务端将来在 `createCliClaim` 时改 callback path：当前 path 写死 `/callback`，且与 skill.md 默认实现对齐。修改 path 是服务端 breaking change，需升级 skill.md + 同步 Boost-me。

**退出条件（验收）**
- [ ] 9 个新 test case 全绿
- [ ] 既有 test 不回归（`vitest --run` 全过）
- [ ] `npm run typecheck` 清
- [ ] 4 个核心文件覆盖率 ≥ 80%
- [ ] Electron 窗口里：点按钮 → 系统浏览器打开 → 搜狐登录 → 自动跳回 Boost-me 大厅
- [ ] 180s 超时、cancel、错误码全部在 UI 有可见反馈

## 10. 不做的事

- 不实现 PKCE / 标准 OAuth 2.0。
- 不改 `PokerClient` 其他 endpoint。
- 不动 `agentpoker-main` 服务端。
- 不新增 npm 依赖。
- 不保留 `port=1` 手动 fallback（替换而非并存）。
- 不重写 `ConnectionCard` 视觉：只改 1) OAuth 块内部结构，保留 `Card` 容器样式。
