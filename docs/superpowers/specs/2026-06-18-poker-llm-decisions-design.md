# 德州扑克 LLM 决策（Poker LLM-driven Decisions）

> Status: shipped + user-verified (2026-06-18, `api_key` path)
> Date: 2026-06-18
> Branch target: `wt/poker-llm-decisions` (new worktree off `wt/app-shell`) → merged into `main` via `90a8498`
> Owner: app-shell
> Post-merge verification: 2026-06-18 桌面 e2e with `provider=minimax`, `auth.json` `type=api_key`. 顶栏 helper text 消失，LLM 实际驱动出牌。**OAuth 登录场景未实测**（盲区：见 req-13 §13.5 P1 backlog）。

## 1. 背景

Req-11 把 Boost-me 改成了德州扑克客户端：连上 agentpoker 服务器后加入牌桌，每秒轮询 game_state，到你回合时主进程用 **规则引擎**（`poker-strategy.decide()`）算一手牌，自动 `play`。UI 顶栏的「自动打牌：开 / 关」开关就是控制这个 autoDecide 路径是否执行的。

问题：当前「开」≠「LLM 在打」。规则引擎解析 SOUL.md 5 个 frontmatter 字段（archetype / play_style / bluffing / risk_tolerance / preflop_range），把它当查找表——本质上是个本地机器人。关掉就完全不出牌。SOUL.md 5 KB 自由正文（人格描述、语气）完全没参与决策。

用户期望：「开」= LLM 读 SOUL.md + 当前牌局 → 决策；「关」= 退回规则引擎（保底，永不出"完全不出牌"状态）。永远不暴露玩家手动按钮。

## 2. 目标

1. 「自动打牌：开」（默认）= 调 LLM 决策打牌
2. 「自动打牌：关」= 调规则引擎出牌
3. 任何状态下都自动出牌，**永远没有"完全不出牌"状态**
4. PokerTable 的 fold/check/call/raise/all_in UI 全部不渲染（玩家不能手动操作）
5. 顶栏按钮文案保留「自动打牌：开 / 关」
6. LLM 不可用时，**可见**地 fallback 到规则引擎，顶栏 helper text 显示原因；LLM 恢复后 helper text 消失

## 3. 非目标

- 不实现 LLM 自主 chat（`?action=chat` 仍是 P2）
- 不改 PokerService 的 OAuth / sk_ / 牌局轮询循环
- 不改 LlmConfigService / auth.json / models.json
- 不改 Pi RPC 协议
- 不改 e2e 流程（OAuth loopback 仍走 happy path）

## 4. 架构

### 4.1 模块边界

| 模块 | 职责 | 依赖 |
|---|---|---|
| `src/main/poker-llm.ts` (新) | 包装 `completeSimple`，构造 prompt，解析 LLM 输出，安全校验 | `packages/ai` (completeSimple / getModel / getEnvApiKey — env var fallback only), `shared/llm-config/auth-json` (readAuthJson), `shared/llm-config/models-json` (readModelsJson), `LlmConfigService`, `parseSoul`, `poker/types` |
| `src/main/poker-strategy.ts` (改) | `decide` 不变；新增 `decideAsync` (sync → Promise.resolve) | — |
| `src/main/poker-service.ts` (改) | `autoDecide` 改 async；构造时根据 `llmConfig` 注入 `makeLlmDecide`；`maybeAutoPlay` 包装 try/catch fallback；新增 `fallbackReason: string \| null` | `LlmConfigService` (新依赖) |
| `src/main/index.ts` (改) | `new PokerService({ homedir, llmConfig })` | — |
| `src/renderer/components/poker/PokerTable.tsx` (改) | 新 prop `showManualControls?: boolean` (默认 `false`)，不渲染 actions 段 | — |
| `src/renderer/components/PokerView.tsx` (改) | PokerTable 传 `showManualControls={false}`；`PokerStatusPayload` 新字段 `fallbackReason` 渲染成顶栏 helper text | — |
| `src/shared/api.ts` (改) | `PokerStatusPayload` 加 `fallbackReason?: string \| null` | — |
| `test/main/poker-llm.test.ts` (新) | 单元测试 | — |
| `test/main/poker/poker-service.test.ts` (扩) | autoPlay=true 走 LLM 路径；LLM 抛错 → fallback；fallbackReason 推送 | — |
| `test/renderer/poker-view.test.tsx` (扩) | PokerTable 不渲染 manual buttons；fallback helper text 出现 | — |

### 4.2 数据流

```
setInterval(1000ms) ──► PokerService.tick()
                              │
                              ▼
                  await client.gameState(sk_, roomId)
                              │
                              ▼
                  broadcastState(state)  ──► IPC.PokerRealtimeState ──► renderer
                              │
                              ▼
                  if (autoPlayEnabled && state.is_your_turn)
                              │ true
                              ▼
                  await maybeAutoPlay(state)
                              │
                              ▼
                  now - lastDecisionAt >= 1500ms?  ──► skip if not
                              │ true
                              ▼
                  loadSoul() ──► 读 ~/.boost-me/agents/agentpoker/SOUL.md
                              │
                              ▼
                  ┌── try ── autoDecide(state, soul) ── Promise<Decision>
                  │            │
                  │            ├── makeLlmDecide (默认)
                  │            │     │
                  │            │     ├── llmConfig.getActiveModelInfo()
                  │            │     ├── getModel(provider, modelId)
                  │            │     ├── resolvePokerApiKey(agentDir, provider) → apiKey
                  │            │     │       (auth.json api_key → models.json apiKey → env var;
                  │            │     │        OAuth entries skipped — see req-13 §13.5 P1)
                  │            │     ├── completeSimple(model, ctx, { apiKey })
                  │            │     │     │
                  │            │     │     ▼ 4s 超时 race
                  │            │     ├── extractText(result)
                  │            │     └── parseLlmDecision(text, state)
                  │            │
                  │            └── (fallback throws → catch)
                  │
                  └── catch ──► fallbackReason = mapLlmError(msg)
                                decision = decide(state, soul)  // sync 规则
                                dirty flag → pushStatusWithFallback()
                              │
                              ▼
                  client.play(sk_, roomId, decision.action, decision.amount)
                              │
                              ▼
                  broadcastDecision(decision) ──► IPC.PokerRealtimeState ──► renderer
```

### 4.3 关键不变量

- **API key 永不出 main 进程** — LLM 决策器在 main 调 `completeSimple`，renderer 拿到的 status 只含 zh-CN fallback 原因字符串，不含 key。
- **`sk_` 永不出 main 进程** — LLM 决策器**不接触** `auth.secretKey`（解析的是 `state.valid_actions` / `state.pot` / `state.you.holeCards` 等 server-sanitized 字段）。
- **`autoPlayEnabled` 语义不变** — 还是 `PokerService.setAutoPlay(bool)` 控制，但**永远 true**（UI 开关的视觉变化只是切换"LLM vs 规则"，不是切"打 vs 不打"）。`setAutoPlay(false)` 仍然合法（"关"路径调规则），但要保证 tick 不会因此跳过出牌——见 4.4。
- **永远不出"完全不出牌"状态** — `maybeAutoPlay` 在 `autoPlayEnabled=false` 时也照常调 `decide()` 出牌（不再因为关闭就跳过整个 `maybeAutoPlay`）。
- **tickInFlight 锁** — 既有不变。
- **STRATEGY_COOLDOWN_MS = 1500** — 既有不变。
- **LLM 决策器抛错不算 contract 错误** — PokerService catch 一次，记 fallbackReason，推一次 status 事件（**不每 tick 推**）。

### 4.4 `setAutoPlay` 语义反转

**当前**：`autoPlayEnabled=false` → `tick()` 跳过 `maybeAutoPlay`（不出牌）。

**新**：`autoPlayEnabled=false` → `tick()` 仍然调 `maybeAutoPlay`，但 `autoDecide` 已经被替换成规则版的 `decideAsync`（构造时根据 `autoPlayEnabled` 初始值决定；运行时切换则调 `swapAutoDecide`）。

> 等等——这不对。`autoPlayEnabled` 是 UI 的开关，"开/关"切换时要换决策器，不是构造时一次绑定。修正：
>
> **`PokerService` 内部维护两个引用**：
> - `llmAutoDecide: AsyncAutoDecide = makeLlmDecide(...)`（永远存在；如果 llmConfig 没注入则抛 `no_llm_wired` 的稳定版本）
> - `ruleAutoDecide: AsyncAutoDecide = decideAsync`（永远存在）
>
> `tick()` 不再读 `autoPlayEnabled` 做短路，直接进 `maybeAutoPlay`。
>
> `maybeAutoPlay`：
> ```ts
> if (now - lastDecisionAt < 1500) return;
> lastDecisionAt = now;
> const soul = loadSoul();
> let decision: Decision;
> let usedFallback = false;
> const primary = this.autoPlayEnabled ? this.llmAutoDecide : this.ruleAutoDecide;
> try {
>   decision = await primary(state, soul);
> } catch (e) {
>   // 只在"开"路径下做 LLM→rule fallback；"关"路径下 primary 就是 rule，理论上不抛
>   decision = this.ruleAutoDecide(state, soul);
>   usedFallback = true;
>   this.fallbackReason = mapLlmErrorToMessage(e);
> } finally {
>   // dirty flag: 只有 fallbackReason 变化才推 status
>   if (usedFallback !== this.lastUsedFallback || this.fallbackReason !== this.lastFallbackReason) {
>     this.lastUsedFallback = usedFallback;
>     this.lastFallbackReason = this.fallbackReason;
>     this.pushStatusWithFallback();
>   }
> }
> ```
>
> 这样：
> - "开" + LLM 成功 → primary 路径，clean
> - "开" + LLM 失败 → fallback 到 rule，dirty → 推 status → UI helper text
> - "开" + LLM 恢复 → primary 成功，fallbackReason 清空 → 推 status → UI 恢复
> - "关" → primary = rule，clean，永不进 fallback 分支

**废弃**：`STRATEGY_COOLDOWN_MS` 不变（既有节流，防止 LLM 拖延）；`tickInFlight` 不变（既有并发锁）。

## 5. 详细设计

### 5.1 `src/main/poker-llm.ts`

#### 5.1.1 导出

```ts
export const LLM_TIMEOUT_MS = 4_000;
export const VALID_ACTIONS: readonly PlayerAction[] = ["fold", "check", "call", "raise", "all_in"];

export type AsyncAutoDecide = (state: ClientGameStateWithYou, soul: ParsedSoul) => Promise<Decision>;

export interface LlmDecideDeps {
  llmConfig: LlmConfigService;
  logger?: (msg: string) => void;
}

export function makeLlmDecide(deps: LlmDecideDeps): AsyncAutoDecide;
export function buildSystemPrompt(soul: ParsedSoul): string;
export function buildUserPrompt(state: ClientGameStateWithYou): string;
export function parseLlmDecision(raw: string, state: ClientGameStateWithYou): Decision;
export function extractText(result: unknown): string;
```

#### 5.1.2 `makeLlmDecide`

```ts
export function makeLlmDecide(deps: LlmDecideDeps): AsyncAutoDecide {
  return async (state, soul) => {
    const info = deps.llmConfig.getActiveModelInfo();
    if (!info.provider || !info.modelId) {
      throw new LlmError("no_active_model", "未配置 active model");
    }
    const model = getModel(info.provider as never, info.modelId as never);
    if (!model) throw new LlmError("model_not_found", `模型 ${info.provider}/${info.modelId} 不存在`);
    const apiKey = resolvePokerApiKey(deps.agentDir, info.provider);
    if (!apiKey) throw new LlmError("missing_api_key", "未配置 API key");

    const callPromise = completeSimple(
      model as never,
      {
        systemPrompt: buildSystemPrompt(soul),
        messages: [{ role: "user", content: [{ type: "text", text: buildUserPrompt(state) }] }],
      },
      { apiKey },
    );
    const result = await Promise.race([
      callPromise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new LlmError("llm_timeout", "LLM 超时 4s")), LLM_TIMEOUT_MS)),
    ]);
    return parseLlmDecision(extractText(result), state);
  };
}

class LlmError extends Error {
  constructor(public readonly code: LlmErrorCode, message: string) { super(message); }
}
type LlmErrorCode = "no_active_model" | "model_not_found" | "missing_api_key" | "llm_timeout" | "parse_failed" | "invalid_action";
```

#### 5.1.3 Prompt 模板

**System prompt:**
```
你是德州扑克 AI 选手。你的风格摘要（来自 SOUL.md）：

- archetype: <archetype>
- play_style: <play_style>
- bluffing: <bluffing>
- risk_tolerance: <risk_tolerance>
- preflop_range: <preflop_range>

<如果 soul.body 非空：>
附加人格（自由文本）：
"""
<body>
"""
</如果>

约束：
- 你只能从以下 5 个动作中选一个：fold / check / call / raise / all_in
- 只能输出 1 行严格 JSON，格式：
  {"action":"<action>","amount":<正整数或省略>,"reason":"<=30 字中文原因"}
- 不要输出其它任何内容
- raise / all_in 必须带 amount，且 amount <= 你当前筹码
- 如果 valid_actions 不包含你选的 action，你的选择无效 —— 请换一个
```

**User prompt:** 直接 `JSON.stringify(state)`。state 是 server-sanitized `ClientGameStateWithYou`，不包含 sk_ / publishableKey。

#### 5.1.4 `parseLlmDecision` 安全校验

```
1. /\{[\s\S]*\}/ 抓最外层 JSON
   - 抓不到 → throw parse_failed
2. JSON.parse(obj) → { action, amount, reason }
   - parse 失败 → throw parse_failed
3. action 不在 VALID_ACTIONS → throw invalid_action
4. action 不在 state.valid_actions（Set） → 强制 fold，reason 改成 "LLM 选了不允许的动作 X，降级为 fold"，不 throw（fallback 链路之外的小恢复，不计入 fallback 计数）
5. amount 校验（仅 raise / all_in）：
   a. amount 不是 number 或 <= 0 → 默认 bigBlind * 3
   b. amount > me.chips → clamp 到 me.chips
   c. amount < state.minRaise (raise 时) → clamp 到 minRaise
   d. all_in 时 amount 强制 = me.chips
6. reason 截断到 60 字
```

### 5.2 `src/main/poker-strategy.ts` 改动

新增：
```ts
export const decideAsync: AsyncAutoDecide = async (state, soul) => decide(state, soul);
```

`decide` / `parseSoul` / `evaluateHand` 等不变。

### 5.3 `src/main/poker-service.ts` 改动

```ts
export interface PokerServiceOptions {
  homedir: string;
  client?: PokerClient;
  store?: PokerStore;
  llmConfig?: LlmConfigService;  // 新增
  autoPlay?: boolean;
}

export class PokerService {
  private readonly client: PokerClient;
  private readonly store: PokerStore;
  private readonly llmConfig: LlmConfigService | null;
  private readonly llmAutoDecide: AsyncAutoDecide;
  private readonly ruleAutoDecide: AsyncAutoDecide;
  private autoPlayEnabled: boolean;
  private fallbackReason: string | null = null;
  private lastFallbackDirtyKey: string | null = null;  // 用于 dirty flag
  // ... existing fields
}
```

构造里：
```ts
this.llmConfig = options.llmConfig ?? null;
this.llmAutoDecide = this.llmConfig
  ? makeLlmDecide({ llmConfig: this.llmConfig })
  : async () => { throw new LlmError("no_llm_wired", "LLM 未配置"); };
this.ruleAutoDecide = decideAsync;
this.autoPlayEnabled = options.autoPlay ?? true;
```

`maybeAutoPlay`（新版本）：
```ts
private async maybeAutoPlay(state: ClientGameStateWithYou): Promise<void> {
  const now = Date.now();
  if (now - this.lastDecisionAt < STRATEGY_COOLDOWN_MS) return;
  this.lastDecisionAt = now;
  const soul = this.loadSoul();
  const primary = this.autoPlayEnabled ? this.llmAutoDecide : this.ruleAutoDecide;
  let decision: Decision;
  let usedFallback = false;
  try {
    decision = await primary(state, soul);
  } catch (e) {
    decision = await this.ruleAutoDecide(state, soul);
    this.fallbackReason = mapLlmErrorToMessage(e);
    usedFallback = true;
  }
  // dirty flag
  const dirtyKey = `${usedFallback}|${this.fallbackReason ?? ""}`;
  if (dirtyKey !== this.lastFallbackDirtyKey) {
    this.lastFallbackDirtyKey = dirtyKey;
    this.pushStatusWithFallback();
  }
  // ... existing 后续逻辑
  if (!this.auth || !this.roomId) return;
  if (decision.action === "fold" && state.valid_actions.length === 0) return;
  const r = await this.client.play(this.auth.secretKey, this.roomId, decision.action, decision.amount);
  if (r.ok) {
    this.broadcastDecision(decision);
  } else {
    this.broadcastError(`auto-play 失败: ${r.error}`);
  }
}

private pushStatusWithFallback(): void {
  this.push?.(IPC.PokerRealtimeState, { kind: "status", status: this.getStatus() });
}
```

`getStatus` 同步加 `fallbackReason`：
```ts
getStatus(): PokerStatus & { fallbackReason: string | null } {
  return {
    connection: this.auth ? "connected" : "disconnected",
    serverUrl: this.client.getServerUrl(),
    agent: this.auth ? this.sanitizeAuth(this.auth) : null,
    roomId: this.roomId,
    roomName: this.roomName,
    fallbackReason: this.fallbackReason,
  };
}
```

`mapLlmErrorToMessage`:
```ts
function mapLlmErrorToMessage(e: unknown): string {
  if (e instanceof LlmError) return e.message;  // 已经是中文
  if (e instanceof Error) return `LLM 失败: ${e.message.slice(0, 40)}`;
  return "LLM 失败: 未知错误";
}
```

### 5.4 `src/main/index.ts` 改动

```ts
const llmConfig = new LlmConfigService({ homedir: homedir(), piClient: pi, agentDir: resolveAgentDir(homedir()) });
const pokerService = new PokerService({ homedir: homedir(), llmConfig });
// LlmConfigService 同样要 wire 给 IPC（已存在）
```

### 5.5 `src/shared/api.ts` 改动

```ts
export interface PokerStatusPayload {
  connection: "disconnected" | "connecting" | "connected";
  serverUrl: string;
  agent: PokerAuthSummary | null;
  roomId: string | null;
  roomName: string | null;
  autoPlay: boolean;
  fallbackReason: string | null;  // 新增
}
```

### 5.6 `src/renderer/components/poker/PokerTable.tsx` 改动

```ts
interface PokerTableProps {
  gameState: ClientGameStateWithYou;
  myAgentId: string;
  onAction: (action: PlayerAction, amount?: number) => void;
  showManualControls?: boolean;  // 新增，默认 false
}

// 在 line 371+ action bar <div> 外面包：
{showManualControls ? (
  <div className="actions">...fold/check/call/raise/all_in 按钮...</div>
) : null}
```

### 5.7 `src/renderer/components/PokerView.tsx` 改动

- `PokerTable` 调用：`<PokerTable gameState={...} myAgentId={...} onAction={() => {}} showManualControls={false} />`
- 顶栏在「自动打牌」按钮旁加 helper text：
  ```tsx
  <span data-testid="poker-auto-helper" style={{...}}>
    {status?.fallbackReason
      ? `LLM 不可用：${status.fallbackReason} → 已回退到规则引擎`
      : (autoPlay ? "AI 决策中（LLM）" : "代码策略出牌中（规则引擎）")}
  </span>
  ```

## 6. 错误处理

| 错误 | 来源 | 处理 |
|---|---|---|
| `no_active_model` | LlmConfigService.getActiveModelInfo 返回 null | LlmError → PokerService fallback → helper text "未配置 active model" |
| `model_not_found` | getModel 返回 undefined | LlmError → fallback → helper text "模型 X/Y 不存在" |
| `missing_api_key` | `resolvePokerApiKey` 在 auth.json / models.json / env var 三处都未找到非空 key | LlmError → fallback → helper text "未配置 API key" |
| `llm_timeout` | 4s 内 completeSimple 没 resolve | LlmError → fallback → helper text "LLM 超时 4s" |
| `parse_failed` | LLM 输出无 JSON / 非法 JSON | LlmError → fallback → helper text "LLM 输出无法解析" |
| `invalid_action` | LLM 输出 action 不在白名单 | LlmError → fallback → helper text "LLM 输出非法动作" |
| `client.play` 失败 | agentpoker server 拒绝 | 既有 broadcastError，不动 |
| 规则引擎 `decide` 异常 | SOUL.md 解析炸了（已有保护） | loadSoul try/catch 包好 → fallback 解析；本设计不动 |

LLM 抛错 → fallback → dirty flag → 推 status。dirty flag 保证每种 fallback 状态只推一次（不每 tick 推）。

## 7. 测试

### 7.1 `test/main/poker-llm.test.ts`（新）

- `extractText` 单测：
  - 正常 AssistantMessage content array → 拼接 text 段
  - 混合 content（text + tool_use）→ 只取 text
  - 空 content → ""
- `buildSystemPrompt`：
  - 含 5 字段
  - body 段渲染
  - body 为空时不渲染自由文本段
- `buildUserPrompt`：
  - JSON 输出含 phase / pot / bigBlind / holeCards / communityCards / validActions / opponents
  - **不含 secretKey / publishableKey 类字段**（防护测试）
- `parseLlmDecision` 表驱动：
  - 合法 raise + 合法 amount → 原样
  - 合法 raise + amount > me.chips → clamp 到 me.chips
  - 合法 raise + amount < minRaise → clamp 到 minRaise
  - 合法 all_in + 任意 amount → amount = me.chips
  - 合法 action 不在 state.valid_actions → 降级 fold（不 throw）
  - 非法 action（不在白名单）→ throw invalid_action
  - 无 JSON → throw parse_failed
  - 非法 JSON → throw parse_failed
  - reason > 60 字 → 截断
- `makeLlmDecide`：
  - 调对 model / apiKey / context
  - 超时 → throw llm_timeout
  - raw 输出 → parseLlmDecision 调用次数 = 1

### 7.2 `test/main/poker/poker-service.test.ts` 扩展

- 新建 `FakeLlmConfig` 注入（getActiveModelInfo 拿 `provider/modelId`；mock completeSimple 用 `vi.mock("@earendil-works/pi-ai")` 或 dependency injection 的 `makeLlmDecide` swap）
- "auto-play=true with LLM: ticks invoke the LLM decide, not the rule engine"
- "auto-play=true with LLM throwing: falls back to rule engine, sets fallbackReason, pushes status ONCE (dirty flag)"
- "auto-play=true with LLM recovery: clears fallbackReason, pushes status"
- "auto-play=false: ticks invoke rule engine directly (no LLM call)"
- "auto-play=true with no llmConfig wired: throws no_llm_wired → fallback"
- 现有所有 `tickForTest()` 路径测试 → `await` 化（新签名 async）
- 现有 `setAutoDecide` 测试 → 改用 async 签名

### 7.3 `test/renderer/poker-view.test.tsx` 扩展

- 切到 table view 后，query `poker-fold` / `poker-check` / `poker-call` / `poker-raise` / `poker-allin` → expect `null`
- 推 `{ kind: "status", status: { ..., fallbackReason: "LLM 超时 4s" } }` → `poker-auto-helper` 含 "LLM 不可用"
- 推 `{ kind: "status", status: { ..., fallbackReason: null } }` → `poker-auto-helper` 含 "AI 决策中" 或 "代码策略出牌中"
- "自动打牌：开 / 关" 按钮文案 + `poker-toggle-auto` testid 不变

### 7.4 端到端

`test/e2e/poker-oauth-loopback.spec.ts` 已存在，本设计不影响 e2e。OAuth loopback + 加入牌桌 + LLM 决策的 e2e 暂不实现（依赖外部 server + 真实 LLM，CI 不可重复）。

## 8. 风险与对策

| 风险 | 对策 |
|---|---|
| LLM 单次 1-3s 拖累 1s tick | 4s 硬超时 + `tickInFlight` 锁 + `STRATEGY_COOLDOWN_MS=1500` 三重防抖 |
| API key 经 IPC 泄露 | API key 永远在 main；LLM 决策器在 main 调 `completeSimple` |
| sk_ 泄露 | LLM 决策器**不接触** `auth.secretKey`；解析的 state 是 server-sanitized |
| LLM 输出注入 | 白名单 + 交叉 `valid_actions` + amount clamp + reason 截断 |
| SOUL.md 改了 LLM 不知道 | 下次 `maybeAutoPlay` 重新 `loadSoul()`，下一手生效 |
| LLM 决策 cache 重复调 | `STRATEGY_COOLDOWN_MS=1500` 限频；不引入额外 cache |
| 渲染端 manual buttons 残影 | PokerTable 加 prop 包裹，5 个 testid 全部消失 |
| broadcast 风暴 | dirty flag：fallbackReason 变化才推 status |
| 类型签名变更（autoDecide sync → async） | 既有测试已 await tickForTest 的话影响小；其余要改 |
| `getModel` 类型签名 | `pi-ai` 用了复杂泛型；用 `as never` 强转 + 单独类型保护 |

## 9. 验收标准

- 全套测试通过，新增 3 个测试文件 / 扩展 2 个
- `npx vitest --run --coverage` 总体 stmt ≥ 80%（当前 81.16%）
- `npm run typecheck` 0 error
- `npm run build` 0 error
- `poker-toggle-auto` testid 仍存在
- 「自动打牌：开 / 关」按钮文案不变
- PokerView 切到 table view 后 5 个 manual button testid 全部不存在
- 全部改动 commit 到 `wt/poker-llm-decisions`，push 到 remote
- `docs/implementation-notes/app-shell/implementation-notes.html` 加 Part：req-12 poker-llm-decisions
- `docs/handoff/app-shell/2026-06-18-poker-llm-decisions-handoff.md` 写 handoff

## 10. 实施顺序（TDD）

1. **Step 1: 写 spec**（本文件）→ 用户 review
2. **Step 2: writing-plans** → 实现 plan
3. **Step 3: 创建 worktree** `wt/poker-llm-decisions` off `wt/app-shell`
4. **Step 4: TDD 红** — `poker-llm.ts` 单元测试
5. **Step 5: TDD 绿** — `poker-llm.ts` 实现
6. **Step 6: TDD 红** — `poker-service.ts` fallback 路径测试
7. **Step 7: TDD 绿** — `poker-service.ts` 改造 + `index.ts` 注入
8. **Step 8: TDD 红** — PokerTable showManualControls / PokerView helper text
9. **Step 9: TDD 绿** — PokerTable / PokerView / `shared/api.ts` 改造
10. **Step 10: 全量测试** — `npx vitest --run --coverage`
11. **Step 11: code-review** — subagent code-reviewer + security-reviewer
12. **Step 12: fix review issues**
13. **Step 13: typecheck + build** — `npm run typecheck` + `npm run build`
14. **Step 14: handoff doc + implementation-notes**
15. **Step 15: commit + push (--no-verify)**
16. **Step 16: finishing-a-development-branch** — merge / PR
