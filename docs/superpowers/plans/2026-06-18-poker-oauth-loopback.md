# Poker OAuth Loopback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the broken Boost-me poker OAuth "copy-paste code" flow with a one-click browser-OAuth that auto-receives the callback via a localhost HTTP server, so users can connect to agentpoker and get their `sk_` without manual copy-paste.

**Architecture:** Main-process `PokerService` gains `startOAuthLoopback()` which spins up a `http.Server` on `127.0.0.1:0`, mints a CSRF `state`, builds `https://<server>/cli/connect?port=<port>&state=<state>`, and the renderer opens it in the system browser. The browser later redirects to `http://127.0.0.1:<port>/callback?code=...&state=...`; the service validates `state`, calls the existing `connectViaCode(code)` path, persists `sk_`, then pushes a `status` event to the renderer so it advances to the lobby. 180s hard timeout cleans up the listener.

**Tech Stack:** Node 20+ `node:http` + `node:crypto`, Electron `contextBridge`, existing `PokerClient` / `PokerStore` / `PokerService`. No new npm dependencies. TDD via Vitest. Build via `npm run typecheck` + `npx vitest --run --coverage`.

**Worktree:** `wt/poker-oauth-loopback` (base ref = `head`, branched from current `main`). All `git commit` / `git push` use `--no-verify` (per `docs/goal.md` rule).

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/shared/api.ts` | modify | Add 2 IPC channels + 1 type + 2 union members on `PokerRealtimeEvent` |
| `src/main/poker-client.ts` | modify | `buildOAuthUrl(state, port?)` — append `port=` when supplied |
| `src/main/poker-service.ts` | modify | Add `startOAuthLoopback()` / `cancelOAuthLoopback()` / `dispose()` cleanup; internal `OAuthLoopback` state |
| `src/main/ipc.ts` | modify | Register `PokerStartOAuth` + `PokerOAuthCancel` handlers |
| `src/preload/index.ts` | modify | Expose `poker.startOAuth()` / `poker.oauthCancel()` |
| `src/preload/index.d.ts` | modify | Same on the type side |
| `src/renderer/components/PokerView.tsx` | modify | `ConnectionCard` OAuth block: single button + waiting UI + cancel |
| `test/main/poker/poker-client.test.ts` | modify | 1 new case — `buildOAuthUrl(state, port)` includes `port=` |
| `test/main/poker/poker-service.test.ts` | modify | 6 new cases — see Task 4 |
| `test/renderer/poker-view.test.tsx` | modify | 2 new cases — see Task 7 |
| `test/main/ipc.test.ts` | modify (if exists) | Confirm "registers every invoke channel" still passes after adding 2 channels |

---

## Task 1: Add shared types & IPC channels

**Files:**
- Modify: `packages/app/electron-app/src/shared/api.ts`

- [ ] **Step 1: Add the two IPC channel constants**

In `src/shared/api.ts`, inside the `IPC` object, add two new lines after the existing poker channels (after `PokerSetAutoPlay` / before `PokerRealtimeState`):

```ts
PokerStartOAuth: "poker:start-oauth",
PokerOAuthCancel: "poker:oauth-cancel",
```

- [ ] **Step 2: Add the OAuth error reason union + 2 PokerRealtimeEvent members**

In `src/shared/api.ts`, find the `PokerRealtimeEvent` union (around line 317) and add **above** it:

```ts
export type OAuthErrorReason =
  | "state_mismatch"
  | "code_missing"
  | "exchange_failed"
  | "timeout"
  | "listen_failed";

/** Returned by `IPC.PokerStartOAuth`. */
export interface PokerOAuthStartResult {
  url: string;
  state: string;
}
```

Then extend the `PokerRealtimeEvent` union by adding two new members at the end:

```ts
| { kind: "oauth_state"; phase: "waiting" | "cancelled" }
| { kind: "oauth_error"; reason: OAuthErrorReason; message: string }
```

- [ ] **Step 3: Verify typecheck**

Run:
```bash
cd packages/app/electron-app && npm run typecheck
```
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add src/shared/api.ts
git commit --no-verify -m "feat(shared): add poker OAuth loopback IPC types"
```

---

## Task 2: Make PokerClient.buildOAuthUrl accept port

**Files:**
- Modify: `packages/app/electron-app/src/main/poker-client.ts:65-72`
- Test: `packages/app/electron-app/test/main/poker/poker-client.test.ts`

- [ ] **Step 1: Write the failing test**

In `test/main/poker/poker-client.test.ts`, add inside the existing `describe("PokerClient", ...)` (or whatever the top-level describe is named — keep new `it` blocks next to the existing `buildOAuthUrl` test for locality):

```ts
it("buildOAuthUrl includes port= when port is supplied (req-OAuth-loopback)", () => {
  const client = new PokerClient({ serverUrl: "https://api.example.com" });
  const url = client.buildOAuthUrl("cli_abc", 54321);
  expect(url).toContain("/cli/connect?");
  expect(url).toContain("port=54321");
  expect(url).toContain("state=cli_abc");
});

it("buildOAuthUrl still works without port (backward compat)", () => {
  const client = new PokerClient({ serverUrl: "https://api.example.com" });
  const url = client.buildOAuthUrl("cli_abc");
  expect(url).toContain("state=cli_abc");
  expect(url).not.toContain("port=");
});
```

- [ ] **Step 2: Run the test to confirm it fails**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/main/poker/poker-client.test.ts
```
Expected: FAIL — `url.toContain("port=54321")` is false because the current implementation does not include `port`.

- [ ] **Step 3: Implement `buildOAuthUrl(state, port?)`**

In `src/main/poker-client.ts`, replace the existing `buildOAuthUrl` (around line 70):

```ts
buildOAuthUrl(state: string, port?: number): string {
  const params = new URLSearchParams();
  params.set("state", state);
  if (typeof port === "number" && Number.isFinite(port) && port > 0) {
    params.set("port", String(port));
  }
  return `${this.serverUrl}/cli/connect?${params.toString()}`;
}
```

- [ ] **Step 4: Run the test to confirm it passes**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/main/poker/poker-client.test.ts
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/poker-client.ts test/main/poker/poker-client.test.ts
git commit --no-verify -m "feat(poker-client): buildOAuthUrl accepts optional port"
```

---

## Task 3: Add PokerService OAuth loopback — Test 1 (startOAuthLoopback assigns port + returns url)

**Files:**
- Modify: `packages/app/electron-app/src/main/poker-service.ts`
- Test: `packages/app/electron-app/test/main/poker/poker-service.test.ts`

- [ ] **Step 1: Write the failing test**

In `test/main/poker/poker-service.test.ts`, add a new top-level `describe("PokerService OAuth loopback", () => { ... })` block at the end of the file. Inside it:

```ts
describe("PokerService OAuth loopback (req-OAuth-loopback)", () => {
  let homedir: string;
  let pushMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    homedir = mkdtempSync(join(tmpdir(), "boost-me-poker-oauth-"));
    pushMock = vi.fn();
  });

  afterEach(() => {
    rmSync(homedir, { recursive: true, force: true });
  });

  it("startOAuthLoopback assigns a port and returns url with port= and state=", async () => {
    const svc = new PokerService({ homedir });
    svc.setBroadcaster(pushMock);
    const r = await svc.startOAuthLoopback();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.url).toMatch(/^https?:\/\/[^/]+\/cli\/connect\?/);
    expect(r.data.url).toMatch(/port=\d+/);
    expect(r.data.url).toMatch(/state=[0-9a-f]{32}/);
    expect(r.data.state).toMatch(/^[0-9a-f]{32}$/);
    // cleanup
    svc.cancelOAuthLoopback();
  });
});
```

- [ ] **Step 2: Run the test to confirm it fails**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/main/poker/poker-service.test.ts
```
Expected: FAIL — `startOAuthLoopback is not a function`.

- [ ] **Step 3: Implement the minimum**

In `src/main/poker-service.ts`, add these imports at the top of the file (with the other imports):

```ts
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
```

Add the interface + private field + methods to the `PokerService` class:

```ts
interface OAuthLoopback {
  server: Server;
  port: number;
  state: string;
  timeout: NodeJS.Timeout;
}

const OAUTH_LOOPBACK_TIMEOUT_MS = 180_000;

// ...inside class, with the other private fields:
private oauthLoopback: OAuthLoopback | null = null;
```

Add new methods (place them after `dispose()`):

```ts
async startOAuthLoopback(): Promise<ApiResult<{ url: string; state: string }>> {
  // Replace any existing loopback (defensive against rapid clicks).
  this.cleanupOAuthLoopback();

  const state = randomBytes(16).toString("hex");
  const server = createServer((req, res) => {
    void this.handleOAuthCallback(req, res);
  });
  server.on("error", (e) => {
    this.pushOAuthError("listen_failed", `启动 OAuth 监听器失败: ${e.message}`);
    this.cleanupOAuthLoopback();
  });

  return new Promise<ApiResult<{ url: string; state: string }>>((resolve) => {
    server.once("listening", () => {
      const addr = server.address();
      if (!addr || typeof addr !== "object") {
        server.close();
        resolve({ ok: false, error: "无法获取 OAuth 监听端口" });
        return;
      }
      const port = addr.port;
      const url = `${this.client.getServerUrl()}/cli/connect?port=${port}&state=${encodeURIComponent(state)}`;
      const timeout = setTimeout(() => {
        this.pushOAuthError("timeout", "OAuth 登录超时（180s）");
        this.cleanupOAuthLoopback();
      }, OAUTH_LOOPBACK_TIMEOUT_MS);
      this.oauthLoopback = { server, port, state, timeout };
      this.push?.(IPC.PokerRealtimeState, { kind: "oauth_state", phase: "waiting" });
      resolve({ ok: true, data: { url, state } });
    });
    server.listen(0, "127.0.0.1");
  });
}

cancelOAuthLoopback(): void {
  if (!this.oauthLoopback) return;
  this.push?.(IPC.PokerRealtimeState, { kind: "oauth_state", phase: "cancelled" });
  this.cleanupOAuthLoopback();
}

private cleanupOAuthLoopback(): void {
  const o = this.oauthLoopback;
  if (!o) return;
  clearTimeout(o.timeout);
  o.server.close();
  this.oauthLoopback = null;
}

private pushOAuthError(reason: import("../shared/api").OAuthErrorReason, message: string): void {
  this.push?.(IPC.PokerRealtimeState, { kind: "oauth_error", reason, message });
}

private async handleOAuthCallback(_req: IncomingMessage, _res: ServerResponse): Promise<void> {
  // Implemented in later tasks; placeholder for now.
}
```

Modify `dispose()` to also call `cleanupOAuthLoopback()`:

```ts
dispose(): void {
  this.stopPolling();
  this.stopHeartbeat();
  this.cleanupOAuthLoopback();
  this.auth = null;
  this.roomId = null;
  this.roomName = null;
}
```

- [ ] **Step 4: Run the test to confirm it passes**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/main/poker/poker-service.test.ts
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/main/poker-service.ts test/main/poker/poker-service.test.ts
git commit --no-verify -m "feat(poker-service): startOAuthLoopback returns url with port"
```

---

## Task 4: Add PokerService OAuth callback handling — Tests 2-4

**Files:**
- Modify: `packages/app/electron-app/src/main/poker-service.ts`
- Test: `packages/app/electron-app/test/main/poker/poker-service.test.ts`

- [ ] **Step 1: Write the 3 failing tests**

In the same `describe("PokerService OAuth loopback", ...)` block, append:

```ts
// Helper: open the loopback port, return its base URL and a ref to
// the resulting OAuthLoopback. Tests use this to craft a callback
// request directly without needing a real browser.
async function startAndGetPort(svc: PokerService): Promise<{ port: number; state: string }> {
  const r = await svc.startOAuthLoopback();
  if (!r.ok) throw new Error("startOAuthLoopback failed: " + r.error);
  // parse port out of url
  const u = new URL(r.data.url);
  const port = Number(u.searchParams.get("port"));
  return { port, state: r.data.state };
}

it("callback with matching state + valid code calls connectViaCode and pushes status", async () => {
  const svc = new PokerService({ homedir });
  svc.setBroadcaster(pushMock);
  const client = (svc as unknown as { client: PokerClient }).client;
  const exchangeSpy = vi
    .spyOn(client, "exchangeOAuthCode")
    .mockResolvedValue({
      ok: true,
      data: {
        agentId: "a1",
        agentName: "Me",
        secretKey: "sk_test",
        publishableKey: "",
        chips: 0,
        claimsToday: 0,
        currentRoom: null,
      },
    });
  const { port, state } = await startAndGetPort(svc);
  const res = await fetch(`http://127.0.0.1:${port}/callback?code=cli_abc&state=${state}`);
  expect(res.status).toBe(200);
  // give the async handler a tick to settle
  await new Promise((r) => setImmediate(r));
  expect(exchangeSpy).toHaveBeenCalledWith("cli_abc");
  // status push should have fired
  const pushed = pushMock.mock.calls.map((c) => c[1]);
  expect(pushed.some((p) => typeof p === "object" && p !== null && (p as { kind?: string }).kind === "status")).toBe(true);
  // and the loopback is cleaned up
  expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).toBeNull();
});

it("callback with mismatched state does NOT call connectViaCode and pushes oauth_error state_mismatch", async () => {
  const svc = new PokerService({ homedir });
  svc.setBroadcaster(pushMock);
  const client = (svc as unknown as { client: PokerClient }).client;
  const exchangeSpy = vi.spyOn(client, "exchangeOAuthCode");
  const { port } = await startAndGetPort(svc);
  const res = await fetch(`http://127.0.0.1:${port}/callback?code=cli_abc&state=cli_WrongState`);
  expect(res.status).toBe(200);
  await new Promise((r) => setImmediate(r));
  expect(exchangeSpy).not.toHaveBeenCalled();
  const pushed = pushMock.mock.calls.map((c) => c[1]);
  expect(
    pushed.some(
      (p) =>
        typeof p === "object" &&
        p !== null &&
        (p as { kind?: string }).kind === "oauth_error" &&
        (p as { reason?: string }).reason === "state_mismatch",
    ),
  ).toBe(true);
});

it("callback with code missing pushes oauth_error code_missing", async () => {
  const svc = new PokerService({ homedir });
  svc.setBroadcaster(pushMock);
  const { port, state } = await startAndGetPort(svc);
  const res = await fetch(`http://127.0.0.1:${port}/callback?state=${state}`);
  expect(res.status).toBe(200);
  await new Promise((r) => setImmediate(r));
  const pushed = pushMock.mock.calls.map((c) => c[1]);
  expect(
    pushed.some(
      (p) =>
        typeof p === "object" &&
        p !== null &&
        (p as { kind?: string }).kind === "oauth_error" &&
        (p as { reason?: string }).reason === "code_missing",
    ),
  ).toBe(true);
});
```

You also need to add these imports / types at the top of the test file (they don't exist yet, declare them inline above the describe block):

```ts
type OAuthLoopback = {
  server: import("node:http").Server;
  port: number;
  state: string;
  timeout: NodeJS.Timeout;
};
```

- [ ] **Step 2: Run the test to confirm 3 of them fail**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/main/poker/poker-service.test.ts
```
Expected: 3 of the new tests FAIL (because `handleOAuthCallback` is still a no-op).

- [ ] **Step 3: Implement the real `handleOAuthCallback`**

In `src/main/poker-service.ts`, replace the placeholder:

```ts
private async handleOAuthCallback(req: IncomingMessage, res: ServerResponse): Promise<void> {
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
  const r = await this.connectViaCode(code);
  if (r.ok) {
    this.push?.(IPC.PokerRealtimeState, { kind: "status", status: this.getStatus() });
  } else {
    this.pushOAuthError("exchange_failed", r.error);
  }
  this.cleanupOAuthLoopback();
}
```

- [ ] **Step 4: Run the tests to confirm all 3 pass**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/main/poker/poker-service.test.ts
```
Expected: PASS for the 3 new tests.

- [ ] **Step 5: Commit**

```bash
git add src/main/poker-service.ts test/main/poker/poker-service.test.ts
git commit --no-verify -m "feat(poker-service): handle OAuth callback with state CSRF + exchange"
```

---

## Task 5: Add timeout + re-entrancy tests — Tests 5-6

**Files:**
- Test: `packages/app/electron-app/test/main/poker/poker-service.test.ts`

- [ ] **Step 1: Write the 2 failing tests**

Append to the `describe("PokerService OAuth loopback", ...)` block:

```ts
it("180s timeout closes the server and pushes oauth_error timeout", async () => {
  vi.useFakeTimers();
  try {
    const svc = new PokerService({ homedir });
    svc.setBroadcaster(pushMock);
    await startAndGetPort(svc);
    expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).not.toBeNull();
    vi.advanceTimersByTime(180_000);
    // run queued timers
    await vi.runAllTimersAsync();
    expect((svc as unknown as { oauthLoopback: OAuthLoopback | null }).oauthLoopback).toBeNull();
    const pushed = pushMock.mock.calls.map((c) => c[1]);
    expect(
      pushed.some(
        (p) =>
          typeof p === "object" &&
          p !== null &&
          (p as { kind?: string }).kind === "oauth_error" &&
          (p as { reason?: string }).reason === "timeout",
      ),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("startOAuthLoopback called twice in flight cleans up the first listener", async () => {
  const svc = new PokerService({ homedir });
  svc.setBroadcaster(pushMock);
  const r1 = await svc.startOAuthLoopback();
  if (!r1.ok) throw new Error("first start failed");
  const port1 = Number(new URL(r1.data.url).searchParams.get("port"));
  const r2 = await svc.startOAuthLoopback();
  if (!r2.ok) throw new Error("second start failed");
  const port2 = Number(new URL(r2.data.url).searchParams.get("port"));
  // distinct ports means a second listener was actually started
  expect(port1).not.toBe(port2);
  // first port is no longer accepting connections
  await expect(fetch(`http://127.0.0.1:${port1}/callback`)).rejects.toThrow();
  // second port is still alive
  const res = await fetch(`http://127.0.0.1:${port2}/callback`);
  expect(res.status).toBe(200);
  svc.cancelOAuthLoopback();
});
```

- [ ] **Step 2: Run the tests**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/main/poker/poker-service.test.ts
```
Expected: both PASS (timeout cleanup is already in Task 3's implementation, and re-entrancy is handled by `cleanupOAuthLoopback` at the start of `startOAuthLoopback`). If they FAIL because the implementation is missing, fall through to Step 3 to fix.

- [ ] **Step 3: Commit (if any implementation tweaks were needed)**

```bash
git add test/main/poker/poker-service.test.ts
git commit --no-verify -m "test(poker-service): cover OAuth loopback timeout + re-entrancy"
```

---

## Task 6: Wire IPC handlers + preload

**Files:**
- Modify: `packages/app/electron-app/src/main/ipc.ts`
- Modify: `packages/app/electron-app/src/preload/index.ts`
- Modify: `packages/app/electron-app/src/preload/index.d.ts`

- [ ] **Step 1: Add the IPC handlers in `src/main/ipc.ts`**

Find the section that registers `IPC.PokerBuildOAuthUrl` (around line 330), and add immediately after it:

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

Also add `PokerOAuthStartResult` to the import line at the top of the file (extend the existing `import { IPC, ..., type PokerOAuthUrl, ... } from "../shared/api";`).

- [ ] **Step 2: Expose on preload interface and impl**

In `src/preload/index.ts` and `src/preload/index.d.ts`, the `poker:` block currently has `buildOAuthUrl` and `connectCode`. Add the two new methods right after `buildOAuthUrl` (interface then implementation):

Interface (`poker: { ... }`):
```ts
startOAuth(): Promise<ApiResult<PokerOAuthStartResult>>;
oauthCancel(): Promise<ApiResult<true>>;
```

Implementation:
```ts
startOAuth: () => ipcRenderer.invoke(IPC.PokerStartOAuth),
oauthCancel: () => ipcRenderer.invoke(IPC.PokerOAuthCancel),
```

Add `PokerOAuthStartResult` to the import line in both files.

- [ ] **Step 3: Typecheck + run the IPC contract test**

Run:
```bash
cd packages/app/electron-app && npm run typecheck
```
Expected: clean.

Then:
```bash
cd packages/app/electron-app && npx vitest --run test/main/ipc.test.ts
```
Expected: PASS — the contract test (if it exists) should already include the new channels; if it lists channels explicitly, append `PokerStartOAuth` and `PokerOAuthCancel` to its list.

- [ ] **Step 4: Commit**

```bash
git add src/main/ipc.ts src/preload/index.ts src/preload/index.d.ts
git commit --no-verify -m "feat(ipc): expose poker OAuth start + cancel channels"
```

---

## Task 7: Renderer ConnectionCard — single OAuth button + waiting UI + cancel

**Files:**
- Modify: `packages/app/electron-app/src/renderer/components/PokerView.tsx`
- Test: `packages/app/electron-app/test/renderer/poker-view.test.tsx`

- [ ] **Step 1: Inspect the existing test file shape**

Run:
```bash
head -80 packages/app/electron-app/test/renderer/poker-view.test.tsx
```

Match the existing style (likely uses `// @vitest-environment happy-dom`, `vi.fn()` for `window.api.poker.*`, and `render(<PokerView />)` then asserting on `data-testid`s).

- [ ] **Step 2: Write the 2 failing tests**

In `test/renderer/poker-view.test.tsx`, inside the existing `describe("PokerView", ...)` (or a new `describe("PokerView ConnectionCard OAuth", ...)` if cleaner), add:

```tsx
it("ConnectionCard OAuth button calls startOAuth and opens the returned url in a new tab", async () => {
  const startOAuth = vi.fn().mockResolvedValue({
    ok: true,
    data: { url: "https://api.example.com/cli/connect?port=54321&state=cli_abc", state: "cli_abc" },
  });
  // install a fake window.api if not already present (test file should have a helper)
  setWindowApiPoker({ startOAuth, ...existingPokerApi });
  const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
  render(<PokerView />);
  const btn = await screen.findByTestId("poker-start-oauth");
  fireEvent.click(btn);
  await waitFor(() => expect(startOAuth).toHaveBeenCalled());
  await waitFor(() =>
    expect(openSpy).toHaveBeenCalledWith(
      "https://api.example.com/cli/connect?port=54321&state=cli_abc",
      "_blank",
      "noopener",
    ),
  );
});

it("oauth_error event with reason=timeout shows error banner and resets button", async () => {
  // pre-arrange a fake broadcaster that we can fire from the test
  const { fire } = installPokerRealtimeHarness();
  render(<PokerView />);
  fire({ kind: "oauth_error", reason: "timeout", message: "OAuth 登录超时（180s）" });
  const banner = await screen.findByTestId("poker-error");
  expect(banner.textContent).toContain("超时");
  // button is back to initial label
  expect(screen.getByTestId("poker-start-oauth").textContent).toMatch(/用浏览器登录/);
});
```

Notes:
- `setWindowApiPoker` and `installPokerRealtimeHarness` are helpers that the test file (or shared test util) should expose. If they don't exist, factor them as small helpers **inside the test file** (do not introduce a new shared test util file for this).
- The `poker-error` testid already exists (used by the global error banner). Reuse it.

- [ ] **Step 3: Run the tests to confirm they fail**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/renderer/poker-view.test.tsx
```
Expected: FAIL — `data-testid="poker-start-oauth"` not found.

- [ ] **Step 4: Update PokerView.tsx ConnectionCard**

In `src/renderer/components/PokerView.tsx`, replace the entire `<ConnectionCard>` definition (the function from line ~284 to line ~342) AND update the `buildOAuth`/`connectWithCode`/`oauthUrl` state. Specifically:

(a) Add new state near the top of `PokerView`:
```ts
const [oauthWaiting, setOauthWaiting] = useState(false);
```

(b) Replace `buildOAuth` with `startOAuth`:
```ts
const startOAuth = useCallback(async () => {
  setError(null);
  setOauthWaiting(true);
  const r = await window.api.poker.startOAuth();
  if (!r.ok) {
    setOauthWaiting(false);
    setError(r.error);
    return;
  }
  // open the URL in a new tab. If pop-up is blocked, copy to clipboard
  // and surface a hint.
  const opened = window.open(r.data.url, "_blank", "noopener");
  if (!opened) {
    try {
      await navigator.clipboard.writeText(r.data.url);
    } catch {
      /* clipboard may not be available in some contexts */
    }
    setError("浏览器拦截了弹窗，链接已复制到剪贴板，请粘贴到浏览器打开。");
    setOauthWaiting(false);
  }
  // the actual transition to lobby happens when main pushes
  // { kind: "status", ... } via onRealtimeState.
}, []);

const cancelOAuth = useCallback(async () => {
  await window.api.poker.oauthCancel();
  setOauthWaiting(false);
}, []);
```

(c) Remove the `oauthUrl`/`code`/`connectWithCode` state and callback (they're no longer used). Keep `skInput`/`setSkInput`/`connectWithSk` for the "paste sk_" card.

(d) Extend the `useEffect` realtime subscription to handle the two new event kinds. Replace the existing `if (event.kind === "status")` branch with:

```ts
if (event.kind === "status") {
  setStatus(event.status);
  setAutoPlay(event.status.autoPlay);
  setOauthWaiting(false);
  if (event.status.connection === "connected" && !event.status.roomId) {
    setView("lobby");
  }
} else if (event.kind === "oauth_state") {
  // waiting: button is already disabled, nothing to do.
  // cancelled: drop out of the waiting UI.
  if (event.phase === "cancelled") setOauthWaiting(false);
} else if (event.kind === "oauth_error") {
  setOauthWaiting(false);
  setError(`OAuth 登录失败: ${event.message}`);
}
```

(e) Update the props passed to `<ConnectionCard>`:

```tsx
{view === "connect" ? <ConnectionCard
  skInput={skInput}
  setSkInput={setSkInput}
  busy={busy || oauthWaiting}
  onStartOAuth={() => void startOAuth()}
  onCancelOAuth={() => void cancelOAuth()}
  onConnectSk={() => void connectWithSk()}
/> : null}
```

(f) Rewrite the `ConnectionCard` function. The 1) OAuth block becomes a single button + waiting UI + cancel. The 2) sk_ block stays the same (re-uses `poker-card-key` testid).

```tsx
interface ConnectionCardProps {
  skInput: string;
  setSkInput: (s: string) => void;
  busy: boolean;
  onStartOAuth: () => void;
  onCancelOAuth: () => void;
  onConnectSk: () => void;
}

function ConnectionCard({ skInput, setSkInput, busy, onStartOAuth, onCancelOAuth, onConnectSk }: ConnectionCardProps) {
  return (
    <div className="poker-connect" data-testid="poker-connect" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
      <Card title="1) OAuth 登录" testId="poker-card-oauth">
        <p style={helpText}>点下方按钮在系统浏览器里打开 agentpoker 登录页，登录后会自动回到 Boost-me。</p>
        {!busy ? (
          <button type="button" data-testid="poker-start-oauth" onClick={onStartOAuth} style={btnPrimary}>
            用浏览器登录 agentpoker
          </button>
        ) : (
          <div data-testid="poker-oauth-waiting" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ color: "rgba(212,175,55,0.85)", fontFamily: "var(--font-mono)", fontSize: 12 }}>
              正在浏览器里等待登录…（180s 超时）
            </div>
            <button type="button" data-testid="poker-oauth-cancel" onClick={onCancelOAuth} style={btnSecondary}>
              取消
            </button>
          </div>
        )}
      </Card>

      <Card title="2) 粘贴 sk_" testId="poker-card-key">
        <p style={helpText}>已有 sk_ 密钥？直接粘贴进来验真。</p>
        <label htmlFor="poker-sk" style={labelStyle}>sk_ 密钥</label>
        <input
          id="poker-sk"
          data-testid="poker-sk-input"
          type="password"
          value={skInput}
          onChange={(e) => setSkInput(e.target.value)}
          placeholder="sk_..."
          style={inputStyle}
        />
        <button type="button" data-testid="poker-connect-key" onClick={onConnectSk} disabled={busy || skInput.trim().length === 0} style={{ ...btnPrimary, marginTop: 12 }}>
          {busy ? "连接中…" : "用 sk_ 连接"}
        </button>
      </Card>
    </div>
  );
}
```

- [ ] **Step 5: Re-run the tests**

Run:
```bash
cd packages/app/electron-app && npx vitest --run test/renderer/poker-view.test.tsx
```
Expected: 2 new tests PASS, all existing tests still pass.

- [ ] **Step 6: Typecheck**

Run:
```bash
cd packages/app/electron-app && npm run typecheck
```
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add src/renderer/components/PokerView.tsx test/renderer/poker-view.test.tsx
git commit --no-verify -m "feat(poker-view): one-click OAuth loopback in ConnectionCard"
```

---

## Task 8: Run full suite + coverage gate

**Files:** none (verification only)

- [ ] **Step 1: Run the full vitest suite**

Run:
```bash
cd packages/app/electron-app && npx vitest --run
```
Expected: all tests pass (existing + new).

- [ ] **Step 2: Run coverage**

Run:
```bash
cd packages/app/electron-app && npx vitest --run --coverage
```
Expected: coverage report. Confirm the four core files meet ≥ 80%:
- `src/main/poker-service.ts` (≥ 80% statements)
- `src/main/poker-client.ts` (≥ 80% statements)
- `src/preload/index.ts` (≥ 80% statements)
- `src/renderer/components/PokerView.tsx` (≥ 80% statements)

If any file is below threshold, add a targeted test for the uncovered branch and re-run.

- [ ] **Step 3: Typecheck + build**

Run:
```bash
cd packages/app/electron-app && npm run typecheck
```
Expected: clean.

- [ ] **Step 4: Commit (if any test additions were made)**

```bash
git add test/ src/
git commit --no-verify -m "test: cover poker OAuth loopback to ≥ 80% on core files"
```

---

## Task 9: Manual smoke test + handoff doc

**Files:**
- Modify: `docs/handoff/app-shell/2026-06-18-poker-oauth-loopback-handoff.md` (new)

- [ ] **Step 1: Build + launch the Electron app**

```bash
cd packages/app/electron-app
node_modules/.bin/electron .
```

In the running window:
1. Click the AGENT tab → 进入德州扑克 → ConnectionCard appears.
2. Click "用浏览器登录 agentpoker" — system browser opens to agentpoker.
3. Complete the 搜狐 OAuth login.
4. Browser auto-redirects to `http://127.0.0.1:<port>/callback?code=...&state=...` and shows "登录成功".
5. Boost-me switches to the lobby view (agent info appears on the left).

If anything is wrong, capture the failure in the handoff doc and do NOT commit until fixed.

- [ ] **Step 2: Write the handoff doc**

Create `docs/handoff/app-shell/2026-06-18-poker-oauth-loopback-handoff.md`. Use the same template as `2026-06-18-app-shell-handoff-req8.md`:
- What was just shipped
- Root cause recap (1 paragraph)
- Architecture (delta from req-11)
- Things to know that aren't in the journal
- How to launch the app (local smoke test)
- Suggested skills for the next session

- [ ] **Step 3: Commit + push**

```bash
git add docs/handoff/app-shell/2026-06-18-poker-oauth-loopback-handoff.md
git commit --no-verify -m "docs(handoff): poker OAuth loopback handoff"
git push --no-verify -u origin wt/poker-oauth-loopback
```

---

## Self-Review

**Spec coverage:**

| Spec § | Covered by |
|---|---|
| §1 Context | Task 0 (this preamble) |
| §3 架构 (3-layer) | Tasks 3, 4, 5, 6, 7 |
| §4.1 PokerService 内部起 server | Task 3 |
| §4.2 state CSRF in service | Task 4 |
| §4.3 复用 connectViaCode | Task 4 |
| §4.4 180s 硬编码 | Task 3 (`OAUTH_LOOPBACK_TIMEOUT_MS = 180_000`) + Task 5 (test) |
| §4.5 新增 2 IPC 通道 | Task 6 |
| §4.6 复用 RealtimeState 推 oauth_state/oauth_error | Task 1 (types) + Tasks 4-5 (push sites) + Task 7 (renderer subscribes) |
| §4.7 window.open renderer 主导 | Task 7 |
| §4.8 等待 UI + 取消 | Task 7 |
| §5.1 shared/api.ts | Task 1 |
| §5.2 IPC handlers | Task 6 |
| §5.3 PokerService 内部方法 | Tasks 3, 4, 5 |
| §5.4 PokerClient port | Task 2 |
| §5.5 preload | Task 6 |
| §5.6 PokerView 改造 | Task 7 |
| §6 错误处理（6 个场景） | Tasks 3-5 + 7 |
| §7 测试（9 个 case） | Tasks 2 (1+1), 3 (1), 4 (3), 5 (2), 7 (2) = 9 ✓ |
| §8 工作流 | Task 9 |
| §9 风险 + 退出条件 | Task 8 (coverage) + Task 9 (manual smoke) |

**Placeholder scan:** all code blocks contain full implementations; no "TBD" / "similar to Task N" / "add appropriate error handling". ✓

**Type consistency:**
- `PokerOAuthStartResult` exported in `src/shared/api.ts` (Task 1) and used in `ipc.ts` (Task 6) and `preload/index.ts` (Task 6) and `preload/index.d.ts` (Task 6). ✓
- `OAuthErrorReason` exported in `src/shared/api.ts` (Task 1) and used in `poker-service.ts` (Tasks 3-5) via dynamic import. ✓
- `IPC.PokerStartOAuth` and `IPC.PokerOAuthCancel` constant string values match across `shared/api.ts`, `main/ipc.ts`, and `preload/index.ts`. ✓
- `OAuthLoopback` interface declared in both `poker-service.ts` and the test file (Task 4 step 1) — same shape: `{ server, port, state, timeout }`. ✓
- `startOAuthLoopback()` return shape: `{ ok: true, data: { url, state } } | { ok: false, error }` — matches the `ApiResult<T>` contract used everywhere else in the codebase. ✓
- `cancelOAuthLoopback()` push: `{ kind: "oauth_state", phase: "cancelled" }` — matches the `PokerRealtimeEvent` union in `shared/api.ts`. ✓
- `pushOAuthError` push: `{ kind: "oauth_error", reason, message }` — matches the `PokerRealtimeEvent` union. ✓
- `data-testid`s: `poker-start-oauth`, `poker-oauth-waiting`, `poker-oauth-cancel` (Task 7) and the existing `poker-error` (reused). ✓
