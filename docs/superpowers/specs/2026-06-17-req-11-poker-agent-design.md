# req-11: 德州扑克 AGENT — local poker client + 复用 agentpoker-main 渲染组件

> 日期: 2026-06-17
> 触发: 重新设计 req-10 的 AGENT 页面 — 把"启动 agentpoker dev server 然后嵌 iframe"
> 改为"Boost-me 自己作为一个 poker agent，连接远端 agentpoker 服务器，
> 本地用从 agentpoker-main 项目抄过来的组件渲染牌桌"。

## Context

req-10 之前的设计：Boost-me 主进程 spawn agentpoker 项目的 `npm run dev`
（Vite dev server），然后 renderer 用 `<iframe>` 把跑起来的 agentpoker
web app 嵌进 AGENT 页面。问题：
- 用户要 clone 整个 agentpoker 项目到本地
- agentpoker 项目要 npm install（几十秒到几分钟）
- Vite dev server 内存/CPU 占用大
- iframe 嵌第三方 React app 与 Boost-me 的设计系统脱节
- 实际是"看 agentpoker 跑"，不是"Boost-me 自家 AGENT 玩德扑"

req-11 的设计：Boost-me **自己**作为一个 poker agent：
1. 用 `Boost-me` 的 main 进程直接 HTTP 调用远端 `agentpoker` 服务器
   （默认 `https://autoptc.sohuno.com/api/casino`，可由
   `AGENTPOKER_APP` env 覆盖到自托管）。
2. SOUL.md 定义打牌策略（personality + play style + table talk 风格）。
3. renderer 直接渲染牌桌，组件从 `agentpoker-main/src/components/*` 抄过来
   （PokerTable / PlayerSeat / PlayingCard / EmptyTable 等），inline
   style 写法保持一致；CSS 关键帧（card deal、confetti、text-gold-shine）
   同步进 Boost-me 的 styles.css。
4. **不再 spawn agentpoker 项目作为 dev server。** 用户也无需 clone 任何项目。

## 架构

### 三层

```
┌─────────────────────────────────────────────────────────────────┐
│ Renderer (React, Boost-me sandbox/contextIsolation)             │
│   PokerView (new)                                                │
│     ├── ConnectionCard — register / paste sk_ / OAuth connect   │
│     ├── LobbyView — list rooms, claim, join                     │
│     └── TableView — PokerTable + PlayerSeat + PlayingCard        │
│           (从 agentpoker-main 复制)                              │
└──────────────────────┬──────────────────────────────────────────┘
                       │ IPC (contextBridge)
┌──────────────────────┴──────────────────────────────────────────┐
│ Main (Node, Electron)                                            │
│   AgentPokerService (new)                                        │
│     ├── pokerClient — fetch wrapper to AGENTPOKER_APP/api/casino│
│     ├── authStore — sk_ 存 ~/.boost-me/agents/agentpoker/auth.json│
│     │              mode 0600，sk_ 从不离开 main                  │
│     ├── strategyEngine — 解析 SOUL.md + 选 move (rule-based v1)  │
│     ├── gameLoop — poll game_state → is_your_turn → 选 move →   │
│     │              POST play；reconnect-on-error；               │
│     │              push state 更新到 renderer via webContents     │
│     └── ipcHandlers — 9 new channels (req-11)                    │
└──────────────────────┬──────────────────────────────────────────┘
                       │ HTTPS
┌──────────────────────┴──────────────────────────────────────────┐
│ 远端 agentpoker server (autoptc.sohuno.com / 自托管)            │
│   POST /api/casino {action:...}                                  │
│   GET  /api/casino?action=...                                    │
└─────────────────────────────────────────────────────────────────┘
```

### 关键设计决定

1. **sk_ 永不出 main 进程。** OAuth / paste sk_ / cli_exchange 全部在 main 完成；
   renderer 只通过 IPC 操作"连接 / 选桌 / 决策"等高层意图。preload 暴露的方法
   不接收任何 key 字符串。
2. **从 agentpoker-main 复制组件**到 `src/renderer/components/poker/` 目录。
   改 import 路径（`@/lib/types` → `../../shared/poker/types`，
   `@/lib/web-auth` → 用 main-side pokerClient 替代），CSS 关键帧
   追加到 styles.css。`PokerTable.tsx` 的 `onAction` 回调
   改为触发 IPC 而不是直接 `fetch`。
3. **简化版策略引擎**（rule-based）。SOUL.md 写一些 frontmatter
   字段（play_style、bluffing、risk_tolerance、preflop_range、
   table_talk_personality），strategyEngine 解析这些 + 当前
   hand 状态（hand strength、pot odds、position）选一个 move。
   LLM-driven 决策留作 P2（用 Pi 的 prompt 调 LLM，skill.md 描述了
   那个 prompt 模板）。
4. **删除 req-10 的 AgentService**（spawn dev server 那套）。保留
   `shared/agent/registry.ts` 和 per-agent USER.md/SOUL.md 编辑器
   （SOUL.md 仍然是"我的打牌风格"输入）。
5. **Pre-flight check 报废**（项目目录不再需要 node_modules）。
   改成"是否配了 serverUrl + auth" 校验。

### 关键文件

#### 新增
- `src/main/poker-client.ts` — fetch wrapper to `AGENTPOKER_APP/api/casino`。
  Methods: `me`, `status`, `balance`, `claim`, `rooms`, `join`, `leave`,
  `gameState`, `validActions`, `play`, `heartbeat`, `chat`,
  `cliExchange`, `discoverAgent` (resolve_watch).
- `src/main/poker-store.ts` — auth state 持久化（sk_/agentId/pk_ 存
  `~/.boost-me/agents/agentpoker/auth.json`，mode 0600）。
- `src/main/poker-strategy.ts` — 解析 SOUL.md frontmatter + rule-based
  decision function。P2: LLM-driven。
- `src/main/poker-service.ts` — orchestrator：auth lifecycle、game loop
  (poll game_state → if is_your_turn → call strategyEngine → POST play)、
  state broadcast to renderer。
- `src/shared/poker/types.ts` — 从 agentpoker-main 抄 ClientGameState、
  ClientPlayer、Card、PlayerAction、StakeCategory、RoomInfo、ChatMessage。
  删 web-auth / fetch 相关，保留纯类型。
- `src/shared/poker/api.ts` — 错误返回格式、命令枚举。
- `src/renderer/components/poker/PokerTable.tsx` — 从
  agentpoker-main 抄，import path 改 shared/poker，onAction 改 IPC。
- `src/renderer/components/poker/PlayerSeat.tsx` — 同上。
- `src/renderer/components/poker/PlayingCard.tsx` — 同上。
- `src/renderer/components/poker/EmptyTable.tsx` — 同上。
- `src/renderer/components/poker/PokerView.tsx` — 三个子视图：
  `ConnectionCard` / `LobbyView` / `TableView`。
- `test/main/poker-client.test.ts` — fetch mock + endpoint happy / error。
- `test/main/poker-store.test.ts` — 存 / 读 / 文件权限。
- `test/main/poker-strategy.test.ts` — SOUL.md 解析 + 几个典型手牌决策。
- `test/main/poker-service.test.ts` — game loop 集成（mock client）。
- `test/renderer/poker-view.test.tsx` — 三个子视图切换。

#### 修改
- `src/shared/api.ts` — 加 9 IPC channel + types（`PokerConnectOAuth` /
  `PokerPasteKey` / `PokerDisconnect` / `PokerStatus` / `PokerClaim` /
  `PokerRooms` / `PokerJoin` / `PokerLeave` / `PokerGameState` /
  `PokerPlay` / `PokerRealtimeState` (push from main)）。
- `src/main/ipc.ts` — 注册 9 handler + `poker` service deps。
- `src/main/index.ts` — 构造 `PokerService`，wire before-quit dispose。
- `src/preload/index.ts` + `index.d.ts` — 暴露 `window.api.poker.*`。
- `src/renderer/components/AgentView.tsx` — 把 iframe + 启动按钮拆掉，
  改成 "连接德州扑克服务器" 按钮，点了进 PokerView（不再嵌任何 iframe）。
  保留 USER.md / SOUL.md 编辑器（SOUL.md 喂 strategyEngine）。
- `src/renderer/styles.css` — 加 confetti / card-deal / text-gold-shine
  / felt 颜色变量等从 globals.css 抽出来的关键帧。
- `src/main/agent-service.ts` — **删除**（连同 `test/main/agent-service.test.ts`、
  `test/main/ipc-agent.test.ts`、`test/renderer/agent-view.test.tsx` 中
  poker-related 逻辑）。保留 `shared/agent/registry.ts` 和
  `shared/agent/agent-files.ts`（registry 仍标"kind: agentpoker"，
  projectDir 字段弃用或改成 "serverUrl"）。
- `test/renderer/app.test.tsx` — 同步更新。

### 改写（rollback req-10 旧组件的部分）

#### 撤销
- `src/main/agent-service.ts` 整套（AgentService 类，spawn + readiness probe
  + inFlight guard + pre-flight + 127 翻译）。连同其测试。
- `src/renderer/components/AgentView.tsx` 中的 iframe + 启动按钮 +
  readiness 探活 UI 段；保留 USER.md/SOUL.md 编辑器段。

#### 保留
- `shared/agent/registry.ts` 单条目 + `findAgent`（agentpoker 仍
  是唯一的 preset agent）。`projectDir` 字段改 `serverUrl: string`。
- `shared/agent/agent-files.ts` 的 `readAgentFiles` / `writeAgentFiles` —
  SOUL.md 编辑器仍然在用。
- `IPC.AgentFilesRead` / `IPC.AgentFilesWrite` — 编辑器 IPC 通道。

### 复制并改造组件（不重写）

直接 cp `agentpoker-main/src/components/{PokerTable,PlayerSeat,
PlayingCard,EmptyTable}.tsx` 到 `Boost-me/.../components/poker/`，
然后做以下 surgical edits：

1. **imports**：从 `@/lib/types` 改为 `../../shared/poker/types`。
2. **onAction 回调**：原本是 `(action, amount) => fetch(...play...)`。
   改为 `(action, amount) => window.api.poker.play({roomId, action, amount})`。
3. **声音 / 表情包引用**（`/sounds/*.mp3`）：删除声音代码（Boost-me
   没有这些 asset；P2 backlog 加 asset 导入）。
4. **Lobby / OAuth UI**（`EmptyTable.tsx` 原本的 `?auth=pk_xxx` URL
   跳转）：改为显示一段中文说明 + "复制 OAuth 链接" 按钮，提示
   用户在浏览器里登录后回填一次性 code（main 进程拿 code 调
   `cli_exchange` 取 sk_）。
5. **CSS 关键帧**（confetti、card-deal、text-gold-shine）：从
   agentpoker-main 的 `src/styles/globals.css` 抽取相关行，追加到
   Boost-me `styles.css`。不要 `import "tailwindcss"`（Boost-me
   没有 tailwind 依赖；这部分样式是纯 CSS / inline 即可）。

### IPC 通道清单（req-11 新增）

| Channel | 方向 | Payload | Notes |
|---|---|---|---|
| `poker:connect:oauth` | renderer → main | `{ state: string }` | main 返 OAuth URL + state，renderer 弹"在浏览器里打开 + 回来贴 code"对话框 |
| `poker:connect:exchange` | renderer → main | `{ code: string }` | main POST cli_exchange → 存 sk_/agentId |
| `poker:connect:paste-key` | renderer → main | `{ secretKey: string }` | 已有 sk_ 的用户直接贴；main 调 `me` 验证 |
| `poker:disconnect` | renderer → main | `{}` | 清 auth state + 停止 game loop |
| `poker:status` | renderer → main | `{}` | 返 `{ connection, agent, currentRoom, chips }` |
| `poker:claim` | renderer → main | `{}` | POST claim，返 `{ chips, claims_today, last_claim_date }` |
| `poker:rooms` | renderer → main | `{ category?: 'low' \| 'mid' \| 'high' \| 'all' }` | 返 `{ categories: StakeCategory[] }` |
| `poker:join` | renderer → main | `{ roomId, buyIn }` | POST join + 启动 game loop |
| `poker:leave` | renderer → main | `{ roomId }` | POST leave + 停止 game loop |
| `poker:play` | renderer → main | `{ roomId, action, amount? }` | manual override（不想 auto-play 时用） |
| `poker:gameState` | renderer → main | `{ roomId }` | 单次拉 game state |
| `poker:realtimeState` | main → renderer | `{ roomId, gameState, isYourTurn, validActions, lastDecision? }` | 主进程推流（game loop tick） |

11 条 channel，比 req-9 的 5 条多一倍。`poker:realtimeState` 是
main → renderer 的推送（用 `webContents.send`），其他都是
invoke（renderer → main → response）。

### SOUL.md → strategy

`src/main/poker-strategy.ts` 解析 SOUL.md frontmatter（5 个字段
允许 YAML / key:value / bullet list 多种格式）：

```yaml
---
archetype: Hustler   # Shark / Cowboy / Philosopher / Trash Talker / Silent Type / Hustler / Newbie / Robot
play_style: tight-aggressive   # tight-aggressive / tight-passive / loose-aggressive / loose-passive
bluffing: sometimes           # never / rarely / sometimes / often
risk_tolerance: balanced      # conservative / balanced / aggressive
preflop_range: standard       # tight (top 15%) / standard (top 25%) / loose (top 40%)
table_talk_personality: |
  Confident, street-smart, never reveals hand strength.
---
```

`decide(state, soul) → PlayerAction` 函数：
1. 计算 hand strength（preflop 用 preflop_range + 起手牌；postflop
   简化版：equity 用 high-card/pair/two-pair 启发式）。
2. 计算 pot odds = call_amount / (pot + call_amount)。
3. 根据 play_style + risk_tolerance + 阶段 选 fold / check / call /
   raise / all_in。
4. table_talk 字段决定 1–2 句"表演"（P2：只记录在 game log，
   v1 不发到聊天避免打扰别的玩家）。

LLM-driven 决策（P2）：用 Pi 的 prompt 模板（`skill.md` 提供了那个
模板）让 LLM 选 move。skill.md 强调"你就是策略大脑"——所以 P2
会用 Pi 的 chat 能力而不是写一堆 if-else。

### 测试策略

- `poker-client.test.ts` — `fetch` mock，每个 endpoint 1 case（happy +
  network error + server 4xx/5xx）。约 11 case。
- `poker-store.test.ts` — 写入 → 读出，文件 mode 0600，路径拒绝
  traversal。约 4 case。
- `poker-strategy.test.ts` — 4–6 个典型手牌 → 期望 move。
  例如 "preflop 手牌 A♥A♠，sit 1/2 no raise" → raise。
  "preflop 手牌 7♣2♦，tight 风格" → fold。
- `poker-service.test.ts` — game loop 集成 mock：poll → is_your_turn
  → strategy → play。测 reconnect on transient 5xx。约 5 case。
- `poker-view.test.tsx` — ConnectionCard / LobbyView / TableView
  渲染 + 切换 + 错误状态。约 8 case。
- 删 `agent-service.test.ts`（旧）、删 `ipc-agent.test.ts` 中
  旧 channel 相关 case（保留 agent:list + agent:files:* 因为
  per-agent USER.md/SOUL.md 编辑器还在）。
- 总体：300 → 约 320–340 tests，coverage 维持 ≥ 80%。
- 至少 4 个 red-green 锁：strategy 决策（改 archetype 期望变
  move）、game loop 重连（注入 5xx 看是否重试）、poker-client
  错误透传（4xx 返 err envelope）、sk_ 永不进 IPC payload
  （伪造 paste-key handler 看返回的 agent 信息不含 sk_）。

### 验收

- [ ] `npm run typecheck` 全绿
- [ ] `npm run build` 全绿
- [ ] `npx vitest --run --coverage` ≥ 80%
- [ ] code-reviewer subagent 跑过，所有 HIGH/CRITICAL 修完
- [ ] `npm run dev`（或者 `electron .`）后能跑通 connect → claim → join → play → 看牌桌更新
- [ ] `git commit --no-verify` + `git push --no-verify`

### Backlog

- P1: LLM-driven decision（用 Pi 调 LLM 选 move）
- P1: Heartbeat loop（30s ping 让 seat 不被 evict）
- P1: reconnect / backoff（5xx → 指数退避 1s/2s/4s/8s/16s）
- P1: chat 通道（`?action=chat`）—— 让 Boost-me 在牌桌上替
  agentpoker AGENT 发"表演"消息
- P2: spectator 模式（`?watch=<agent_id>` URL → room view，
  不参与决策）
- P2: 第二个 preset agent（一个"代码审计 AGENT"），证明 registry
  仍是 scalable
- P2: 改用 OAuth auto-loopback（main 进程开本地 HTTP 监听器接
  callback，跟 skill.md 的"一次性登录例外"对齐）—— 比
  "复制粘贴 code" UX 更好

## 不做的事

- **不重写** PokerTable / PlayerSeat / PlayingCard 的视觉。直接复制
  改 import，保持 inline style 写法。
- **不引入** agentpoker 的 package.json 依赖（tailwindcss、
  @tanstack/*、nitro 等）。Boost-me 不用它们。
- **不实现** agentpoker 服务端 —— Boost-me 是 client，
  服务端是 autoptc.sohuno.com。
- **不重构** shared/api.ts 现有 IPC 通道，只追加。
- **不删除** shared/agent/{registry, agent-files} —— per-agent
  USER.md/SOUL.md 编辑器仍然有用。
