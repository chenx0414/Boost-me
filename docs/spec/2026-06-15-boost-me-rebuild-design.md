# Boost-me Rebuild — Hermes Shell + TencentDB Memory, 4-worktree 并行

- **Date:** 2026-06-15
- **Status:** Draft — awaiting user review
- **Scope:** `pi-main` 基线 + 4 个并行 worktree,3 周内完成首版可启动的桌面。覆盖 `packages/memory/`(完全换底)、`packages/gateway-runner/`(新增)、`packages/app-shell/`(新增,Electron 风格)、`packages/shared/`(新增,IPC 契约)。
- **Goal:** 把 boost-me 从"在跑的 Tauri + 三池 + 6 个 worktree 散装状态"重整为"Hermes 桌面壳 + 腾讯 L0-L3 记忆底 + 网关独立 npm 包"的可长期维护形态。保留飞书长连 / 任务派发 / cron 调度 / rpc-mode 全部能力。

## 1. 背景与决策

### 1.1 当前状态(2026-06-15 基线)

- `boost-me` 仓库存在,基于 `pi-main` fork。已有 packages:`tui / ai / agent / coding-agent / memory / app`,其中 `app` 是 Tauri 2.x + React 7 视图 GUI。
- 已有 6 个 worktree(`feat-app / feat-feishuTask / feat-graphify / feat-sessions / fix-cli / merge-feishu`),主线 `feat/memory` 领先 origin 5 commit,正在做 proactive `memory_user_fact` + pool2 graph auto-rebuild。
- 3 个 remote feature branch(`origin/feat/channel`、`origin/feature/authority`、`origin/feature/boost`)。
- 飞书长连 + 任务派发、cron 调度器 + CLI、rpc-mode IPC socket、memory 工具集(参考 `.pi/extensions/memory.ts` 当前全部 `memory_*` 入口) + 19 个 `/memory` 子命令 — **已落地可用**。

### 1.2 决策(本次锁定)

| # | 决策 | 为什么 |
|---|---|---|
| 1 | **废弃 Boostme 原项目**,只在记忆系统的接口层参考。 | 原项目的三池架构、五阶段提示词、工具集的语义层与腾讯 L0-L3 体系难以并行维护。 |
| 2 | 基于 `pi-main`(原项目骨架)重新开发。 | pi 的 LLM facade、Agent 运行时、TUI 库、coding-agent 全部够用,不重写。 |
| 3 | 记忆系统"**完全换底**":SQLite + LanceDB 三池 → TencentDB L0-L3。 | 决策记录。底换完,所有 `memory_*` 工具的外部形状不变,内部实现改委托给 TdaiCore。 |
| 4 | App"**全抄 Hermes,只换视觉**":Electron + React + Tailwind 三段式,只改 tokens。 | 决策记录。Hermes 骨架成熟,主进程 / preload / renderer / shared 直接搬。 |
| 5 | 飞书长连 + 任务派发保留。 | 已在 `feat/channel` + `feature/feishuTask` 跑通,语义稳定。 |
| 6 | cron 调度器 + CLI + daemon 保留。 | 已在 `feat/sessions` 跑通,IPC socket 协议稳定。 |
| 7 | **4 个 worktree 并行**(`wt/memory-v2` / `wt/gateway-runner` / `wt/hermes-shell` / `wt/chat-ui`),合并路径自底向上。 | 决策记录。 |
| 8 | **IPC 契约第一周冻结**(`packages/shared/src/ipc-contract.ts`),只加不删。 | C 方案的核心纪律。`wt/chat-ui` 在契约冻结前不开。 |

### 1.3 非目标

- 不重写 `tui / ai / agent` 三个底层包,继承 pi-main 原状。
- 不引入 Hermes 的 3D 资产(`@react-three/fiber`)、遥测(`posthog-js`)、TTS / STT。
- 不重做飞书 / cron 的协议层,只在 IPC 适配层接入新壳。
- W3 末不交付 Settings / 记忆池浏览 / Cron 编辑器三个面板,只交付"能聊天"。
- macOS 开机自启(留接口,本阶段不接 `app.setLoginItemSettings`)。

## 2. 整体架构(4 worktree × 3 周)

### 2.1 拆分总图

```
        ┌──────────────────────────────────────────────────────┐
        │                  main 分支 (永远可启动)               │
        │                                                      │
        │  pi-monorepo 骨架 (继承自 pi-main)                   │
        │  packages/{tui, ai, agent, coding-agent}  ← 不动     │
        │  packages/app/                            ← 被废     │
        │  packages/memory/                         ← 被替换   │
        └──────────────────────────────────────────────────────┘
                ↑ ↑ ↑ ↑
                │ │ │ └───── wt/chat-ui       (Renderer, 纯渲染)
                │ │ └─────── wt/hermes-shell  (Electron 主进程壳, 锁 IPC)
                │ └───────── wt/gateway-runner (后台进程拉起器, 独立 npm 包)
                └─────────── wt/memory-v2      (新 pi-memory, 换 TencentDB 底)
```

### 2.2 合并路径(每周一次,周一上午)

| 周 | 合并动作 | main 状态 |
|---|---|---|
| W1 周一 | `wt/memory-v2` + `wt/gateway-runner` 创 worktree,起步 | 与基线一致 |
| W1 周末 | 两个后台 worktree 合 main(单测 + 集成测试全过) | npm 上 `pi-memory` v2 + `pi-gateway-runner` 可装可用 |
| W2 周一 | `wt/hermes-shell` 创 worktree,从 Hermes desktop 复制骨架 | 同上 |
| W2 周三 | `ipc-contract.ts` 冻结,提 PR | 同上 |
| W2 周末 | `wt/hermes-shell` 跑通"空白窗口",合 main | 桌面空壳可启 |
| W3 周一 | `wt/chat-ui` 创 worktree | 同上 |
| W3 周末 | `wt/chat-ui` 跑通"建会话 → 发消息 → 流式回复",合 main | **首版可启动的桌面完成** |

### 2.3 接口契约(4 个 worktree 的唯一同步点)

| 接口 | 类型 | 拥有者 | 消费者 | 冻结时间 |
|---|---|---|---|---|
| `@earendil-works/pi-memory` npm 包 API | TS type + 函数 | wt/memory-v2 | wt/hermes-shell(经 IPC), wt/chat-ui(经 IPC) | W1 周末定初版,W2 周三与 IPC 契约同步冻结 |
| `@earendil-works/pi-gateway-runner` npm 包 API | TS type + 函数 + 子进程 | wt/gateway-runner | wt/hermes-shell(经 IPC) | W1 周末定初版,W2 周三与 IPC 契约同步冻结 |
| `boostme-ipc-contract` | TS types in `packages/shared/` | wt/hermes-shell | 所有 | **W2 周三(硬性冻结)** |
| Electron IPC 通道字符串 | union 字符串类型 | wt/hermes-shell | wt/chat-ui(用同一份 types) | W2 周三 |

**`ipc-contract.ts` 纪律**:文件顶部加注释 `// ADDITIVE-ONLY. Bump IPC_VERSION on breaking change.`。一旦 `wt/chat-ui` 启动,改契约必须先在 `wt/hermes-shell` 提 PR,等 `wt/chat-ui` 同步,**再**合。

## 3. wt/memory-v2 — 换底后的记忆包

### 3.1 包形态

**保留**:包名 `@earendil-works/pi-memory`、`bin: { "boostme-memory": "./dist/bin.js" }`、`peerDependencies: { "@earendil-works/pi-coding-agent": "*" }`(仅 `pool2/graphify-env-pi.ts` 留作 Pi-aware 解析)。

**新增**:
- `dependencies`: `@tencentdb-agent-memory/memory-tencentdb`(v0.3.6)
- `dependencies`: `better-sqlite3`(若 TdaiCore 仍需本地 SQLite,跟随)

**删除**:`@lancedb/lancedb`、三池 SQLite 模式、原 `pool1/`、`pool2/`(除 `graphify-env-pi.ts`)。

### 3.2 目录结构

```
packages/memory/
├── src/
│   ├── core/
│   │   ├── tdai-core.ts          ← re-export from tencentdb 包
│   │   ├── pi-host-adapter.ts    ← 新增: pi ExtensionAPI → HostAdapter
│   │   └── session-mapper.ts     ← 新增: pi SessionManager → TdaiCore.SessionKey
│   ├── tools/                    ← 全部 memory_* 工具的薄包装 (内部实现重写, 签名不变)
│   │   ├── memory_search.ts
│   │   ├── memory_remember.ts
│   │   ├── memory_skill_crystallize.ts
│   │   ├── memory_user_fact.ts
│   │   ├── memory_pool1_import.ts        ← 改: TdaiCore L0 capture
│   │   ├── memory_pool1_import_text.ts
│   │   ├── memory_pool1_watch.ts         ← 改: TdaiCore L0 + L1 extractor
│   │   ├── memory_pool1_list.ts          ← 改: 读 L0 conversation
│   │   ├── memory_pool1_get.ts
│   │   ├── memory_pool1_rm.ts
│   │   ├── memory_pool2_remember.ts      ← 改: 写 L1 atom
│   │   ├── memory_pool2_get.ts           ← 改: 读 L1 atom
│   │   ├── memory_pool2_rm.ts
│   │   ├── memory_pool2_graph_build.ts   ← 走 graphify (与 TdaiCore 解耦)
│   │   ├── memory_pool2_graph_query.ts
│   │   ├── memory_pool2_graph_status.ts
│   │   ├── memory_recent.ts
│   │   └── ... (其他, 总数保持 22)
│   ├── cli/                      ← 19 个 /memory 子命令 (变薄, 内部委托)
│   │   ├── commands/init.ts
│   │   ├── commands/pool1.ts
│   │   ├── commands/pool2.ts
│   │   ├── commands/verify.ts
│   │   └── index.ts
│   ├── prompts/
│   │   ├── system-section.ts     ← 重写: pool1/2/3 → L0-L3 显式语义
│   │   └── proactive-section.ts  ← 保留结构, 改名: 提醒用 L3 Persona
│   ├── extension/
│   │   ├── register.ts           ← 全部工具 + 1 超级命令 + before_agent_start
│   │   └── session-start.ts      ← 改: 用 TdaiCore.readSessionRecent 替代 SQLite
│   ├── verify.ts                 ← 改: GRAPHIFY_* 错误码不变, 加 L0-L3 健康检查
│   ├── types.ts
│   ├── config.ts
│   ├── errors.ts                 ← 加: L0_LAYER_MISSING / L1_ATOM_DUPLICATE 等
│   ├── hash.ts
│   ├── id.ts                     ← 加: l0_/l1_/l2_/l3_ 命名空间 (替代 raw_/kn_)
│   └── index.ts                  ← named re-export (P2 bugfix 教训保留)
├── test/                         ← 全部重写, 假 TdaiCore
├── package.json
└── tsconfig.build.json
```

### 3.3 关键替换点

#### A. `before_agent_start` 提示词(`packages/memory/src/prompts/system-section.ts`)

原 Boostme 的"五阶段"(ingestion / discussion / crystallization / application / escalation)用 pool1/2/3 语言。换 TdaiCore 后,**语义层是 L0/L1/L2/L3**,不再是 pool1/pool2 + 隐式 pool3。提示词改成显式四层 + Mermaid 符号注入:

```text
<memory_layers>
L0 Conversation — raw dialogue archive (TdaiCore writes here automatically
  via before_prompt_build + agent_end). NEVER use directly; query by node_id
  to drill into a specific log.
L1 Atom — atomic facts extracted from L0 by local LLM. This is your
  reliable cross-session knowledge base. Use `memory_search` to recall.
L2 Scenario — scene blocks aggregating related L1 atoms. Use
  `memory_search` with scope=scenario for workflow patterns.
L3 Persona — synthesized user profile. Always-on context; do NOT call
  `memory_search` for it; it's already in <persona> via SOUL.md sync.
</memory_layers>

<symbolic_short_term>
For long tasks, the agent's Mermaid canvas replaces verbose logs in
context. The `<available_skills>` block and `node_id` references in
TdaiCore outputs let you drill into L0 only when necessary.
</symbolic_short_term>

<five_stages>
1. Ingestion — `memory_pool1_import` (never auto)
2. Discussion — talk through meaning in user's context
3. Crystallization — `memory_remember` (user says "remember this")
4. Application — `memory_search` (default; L1 only)
5. Escalation → Skill — if L1+L2+L3 can't answer, ask the user; once
   taught, `memory_skill_crystallize` writes a SKILL.md
</five_stages>
```

#### B. `PiHostAdapter`(`packages/memory/src/core/pi-host-adapter.ts`)

仿 `TencentDB-Agent-Memory/src/adapters/openclaw/host-adapter.ts`,实现 TdaiCore 的 `HostAdapter` 接口:

| 方法 | 实现来源 |
|---|---|
| `host: "pi"` | 常量 |
| `getSessionKey(ctx)` | 从 `pi.SessionManager` 拿 session 文件路径,哈希成稳定 key |
| `getCurrentTime / getTimeZone` | `Intl.DateTimeFormat().resolvedOptions()` |
| `readUserContext()` | 探 `~/.pi/agent/USER.md` + `~/.pi/agent/SOUL.md`(回退 `~/.pi/`) |
| `readSkill(name)` | 读 `~/.pi/agent/skills/<name>/SKILL.md` |
| `writeSkill(name, content)` | 写回 |
| `runLLM(prompt)` | 委托给 `pi-model-registry` 的 last-used model + `auth.json`,**不**走 TdaiCore 自带 LLM 路径 |
| `onEvent(event)` | 把 `before_prompt_build` / `agent_end` 翻译成 TdaiCore 钩子 |

#### C. 工具签名不变,内部重写

| 工具 | 新内部实现 |
|---|---|
| `memory_pool1_import(filePath)` | `tdaiCore.captureFromFile(filePath)` 返回 L0 entryId |
| `memory_search({ query, scope })` | `tdaiCore.recall({ query, layers: scope==="knowledge" ? ["L1"] : scope==="scenario" ? ["L2"] : ["L1","L2"] })` |
| `memory_remember(content)` | `tdaiCore.capture({ layer: "L1", content })` + L1 去重(本地 LLM 调 `runLLM`) |
| `memory_user_fact(...)` | 直接写 USER.md(行为与 `proactive-user-fact-memory-design.md` 一致) |
| `memory_skill_crystallize(...)` | `writeSkill(name, content)` |
| `memory_pool2_graph_*` | 委托 graphify,与 TdaiCore 解耦 |

**外部 API 形状(给 pi 和给 chat-ui 看的)不变**;只是底层换。

#### D. session-extract skill 重写

原 `~/.pi/agent/skills/session-extract/SKILL.md` 是"sweep TUI sessions → boostme pool1"。**重写**为 "sweep → L0":

```text
tdaiCore.captureFromJsonl(piSessionPath, {
  layer: "L0",
  metadata: { source: "sweep", original_session_id, sweep_timestamp }
})
```

### 3.4 测试

- **单元**:全部工具的薄包装用假 TdaiCore(可配置 `memory_fake` 双关)
- **集成**:`tdaiCore + piHostAdapter` 跑完整 pi session,验证 L0 capture / L1 extract / L2 scene / L3 persona 链路
- **真 TdaiCore 烟雾测试**:`TENCENTDB_INTEGRATION=1` 跑 `boostme-memory init` + `memory_pool1_import_text`
- **回归守卫**:沿用 `proactive-user-fact-memory-design.md` 的回归断言(中文 记忆 字样、`### Proactive memory` 段落、tool index 完整)

## 4. wt/gateway-runner — 独立的后台进程拉起器

### 4.1 包形态

`packages/gateway-runner/`,`name: "@earendil-works/pi-gateway-runner"`,**不**依赖 `@earendil-works/pi-coding-agent`(避免循环)。通过 `child_process.spawn` 调 `pi` CLI。

### 4.2 管的三个后台进程

| 进程 | 命令 | 责任 | 健康检查 | 重启策略 |
|---|---|---|---|---|
| **rpc-mode** | `pi --mode rpc` | cron 增删改查、chat session 推送、模型查询 | unix socket 探活 (`~/.pi/agent/rpc.sock`) | 崩溃立即拉起,3 次/60s 后报警 |
| **feishu 长连** | `pi --mode feishu-chat-bot` | WebSocket 飞书长连 + 消息派发 | 心跳 + ping/pong(每 30s) | 断开 5s 内重连,3 次失败后报警 |
| **cron daemon** | `pi cron daemon start` | 单进程守护,跑 `scheduler-jobs.json` | pid 文件 + `process.kill(pid, 0)` | 同 rpc-mode |

三进程必须**同 cwd**(`$BOOSTME_CWD`,默认 `~/`)启动,共享 `~/.pi/agent/` 状态。

### 4.3 协调机制

`ProcessSupervisor` 类(单文件 `packages/gateway-runner/src/supervisor.ts`):

```ts
class ProcessSupervisor {
  start(): Promise<void>                 // 串行: rpc → feishu → cron,各启后 1s 探活
  stop(): Promise<void>                  // 反向 SIGTERM,等 5s,SIGKILL 兜底
  restart(which: 'rpc' | 'feishu' | 'cron'): Promise<void>
  state(): Observable<GatewayState>      // 推流: RPC up/down, Feishu connected/disconnected, Cron running/idle, 最近错误
  onLogs(cb: (line: LogLine) => void): Unsubscribe
}
```

### 4.4 IPC 给桌面壳

通过 Electron 主进程的 `BrowserWindow.webContents.send`(不直接走 Node IPC):

| 通道 | 方向 | 载荷类型 |
|---|---|---|
| `gateway:state` | push | `GatewayState`(每次状态变化) |
| `gateway:logs` | push | `LogLine` |
| `gateway:start` | command-response | `void` |
| `gateway:stop` | command-response | `void` |
| `gateway:restart` | command-response | `void` |

### 4.5 桌面壳集成

```ts
import { GatewaySupervisor } from '@earendil-works/pi-gateway-runner';

const gw = new GatewaySupervisor({
  cwd: app.getPath('home'),
  piBinary: resolvePiBinary(),  // dev: pi-test.sh, prod: packaged bin
  env: { FEISHU_APP_ID, FEISHU_APP_SECRET },  // 从 ~/.pi/agent/feishu.json 读
});

gw.onState((s) => mainWindow.webContents.send('gateway:state', s));
gw.onLogs((l) => mainWindow.webContents.send('gateway:logs', l));

await gw.start();  // 应用启动时立即调用,符合"打开 app 自动起网关"
app.on('before-quit', () => gw.stop());
```

### 4.6 测试

- **单元**:`ProcessSupervisor` 状态机,假 spawn 函数
- **集成**:真起三个子进程,跑 30s,模拟崩溃,验证重启计数与告警
- **E2E**:`wt/hermes-shell` 起来后跑 `e2e/gateway.test.ts`

## 5. wt/hermes-shell — Electron 主进程壳

### 5.1 从 Hermes 搬的清单

| 搬过来 | 来源 | 用法 | 备注 |
|---|---|---|---|
| `electron-vite` 配置 | `electron.vite.config.ts` | 原样 | main/preload/renderer 三段式 |
| `tailwindcss + @tailwindcss/vite` | 同上 | 原样 | 视觉层后面会改 tokens |
| `src/main/` 整体 | Hermes | 改名 `src/main/index.ts` + `src/main/host.ts` + ... | 单实例、菜单、托盘、IPC 总线 |
| `src/preload/index.ts` | Hermes | 用 | contextBridge |
| `src/preload/askpass.ts` | Hermes | 留 | 独立对话框的 preload,本版先不接 UI |
| `src/shared/` | Hermes | 用 | `ipc-contract.ts`、`types.ts`、`messaging-platforms.ts` |
| `electron-builder.yml` | Hermes | 改: name=`Boost-me`, productName=`Boost-me` | macOS 签名后续处理 |
| `src/main/auxiliary-config.ts` | Hermes | 用 | 读 `~/.pi/agent/auth.json` 等 |
| `src/main/host-derived-env.ts` | Hermes | 用 | 派生 `BOOSTME_HOME` 等 |
| `src/renderer/src/chat-stream.ts` | Hermes | 改: 订阅本地 IPC 桥接到 pi rpc-mode | 流式 reducer 复用 |
| `src/renderer/src/profileColors.ts` | Hermes | 用 | 头像/会话颜色 |
| `src/renderer/src/registry.ts` | Hermes | 用 | 命令面板 / 注册表 |
| `src/renderer/src/url-key-map.ts` | Hermes | 用 | deep link / 协议解析 |

**不搬**:`@react-three/fiber` 3D 资产、`posthog-js`、TTS / STT、`web-content-core` / `speech-core`、Hermes 自己的 Hermes Gateway。

### 5.2 IPC 契约(`packages/shared/src/ipc-contract.ts`)— **W2 周三冻结**

```ts
// packages/shared/src/ipc-contract.ts
// ADDITIVE-ONLY. Bump IPC_VERSION on breaking change.

export const IPC_VERSION = '0.1.0';

export type IpcChannel =
  // --- chat (renderer → main) ---
  | 'chat:list-sessions'
  | 'chat:create-session'
  | 'chat:delete-session'
  | 'chat:open-session'
  | 'chat:send'
  | 'chat:abort'
  | 'chat:stream';  // subscription: main → renderer

export type ChatSendParams = {
  sessionId: string;
  content: string;
  attachments?: Array<{ kind: 'file' | 'image'; path: string; mime: string }>;
};

export type ChatStreamEvent =
  | { type: 'text_delta'; sessionId: string; delta: string }
  | { type: 'thinking_delta'; sessionId: string; delta: string }
  | { type: 'tool_call_start'; sessionId: string; toolName: string; args: unknown }
  | { type: 'tool_call_end'; sessionId: string; result: unknown }
  | { type: 'message_end'; sessionId: string; usage?: { input: number; output: number } }
  | { type: 'error'; sessionId: string; message: string };

export type SessionSummary = {
  id: string;
  title: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  isMain: boolean;  // mainChatId for feishu
};

// --- gateway ---
export type GatewayState = {
  rpc: 'starting' | 'up' | 'down' | 'error';
  feishu: 'connecting' | 'connected' | 'disconnected' | 'error';
  cron: 'starting' | 'running' | 'idle' | 'down' | 'error';
  errors: Array<{ process: 'rpc' | 'feishu' | 'cron'; message: string; ts: number }>;
};

// --- memory (pass-through, type from pi-memory) ---
export type MemorySearchParams = { query: string; scope?: 'L1' | 'L2' };
export type MemoryRememberParams = { content: string; tags?: string[] };
// ... (其他 20 个工具的类型都从 pi-memory 直接 re-export, 不在契约层定义)

// --- settings ---
export type AppSettings = {
  piBinaryPath: string;
  defaultCwd: string;
  feishu: { appId?: string; appSecret?: string };
  embedding: { provider: string; model: string; dim: number };
  appearance: { theme: 'liquid-glass' | 'soft-card'; accent: string };
};
```

### 5.3 Tailwind 视觉替换(只换 tokens,不换结构)

| 维度 | Hermes | Boostme |
|---|---|---|
| 调色板 | 紫黑(`#7B61FF` / `#0a0a0a`) | 暖底(`#F8F4EE` / `#1A1A1A` / 强调 `#D4A574`) |
| 圆角 | `rounded-2xl` | `rounded-3xl`(卡) + `rounded-full`(chip) |
| 字体 | `Inter` | `Inter` + `Noto Serif SC` |
| 玻璃 | `backdrop-blur-2xl bg-white/5` | `bg-cream/80 backdrop-blur-sm shadow-[0_2px_8px_rgba(0,0,0,0.04)]` |
| 装饰 | `@react-three/fiber` 3D | 不要 |

**实现方式**:只动 `tailwind.config.js` 的 `theme.extend` 与 CSS 变量,**不动组件结构、不动 props、不动 IPC**。

### 5.4 第一周冻结的执行机制

| 时点 | 动作 |
|---|---|
| W2 周一上午 | `wt/hermes-shell` 创 worktree,从 Hermes desktop 完整复制骨架 + 占位 `ipc-contract.ts` |
| W2 周三 | `ipc-contract.ts` 写完一版,PR 提给 main,**冻结** |
| W2 周五 | 跑通 `electron-vite dev` 弹出**空白窗口**(只一个 `Hello Boost-me`) |
| W2 周末 | 合 main |

### 5.5 测试

- **单元**:`ipc-contract.ts` 的类型用 mock runtime 验证(`zod` schema 反序列化跑一遍)
- **E2E**:`playwright/_electron` 起空壳,断言"窗口出现 + 标题为 Boost-me + 托盘图标存在"

## 6. wt/chat-ui — 渲染层

### 6.1 Renderer 范围(W3)

只画两个核心页:
- **SessionList** — 侧栏:会话列表 + 搜索 + 新建/删除 + 主会话标识(`isMain` 飞书主聊天)
- **ChatView** — 主区域:消息流 + 输入框 + 工具调用展示 + 流式渲染

**不画**的(留给 W4+):
- 飞书配置页 — 用 `~/.pi/agent/feishu.json` 文本编辑
- 嵌入模型配置页 — 用 `~/.pi/agent/auth.json` 文本编辑
- 记忆池浏览页 — `boostme-memory` CLI 跑通后,Renderer 不重画
- Cron 编辑器 — `pi cron` CLI 跑通后,Renderer 不重画

W3 末做到"**能聊天**"就算交付。

### 6.2 状态管理

**Zustand**(每个 store 一个文件):

| Store | 文件 | 责任 |
|---|---|---|
| `useChatStore` | `state/chat.ts` | 会话列表 + 当前会话 + 流式缓冲 |
| `useGatewayStore` | `state/gateway.ts` | 网关状态(订阅 IPC push) |
| `useSettingsStore` | `state/settings.ts` | AppSettings(主进程侧持久化) |
| `useUiStore` | `state/ui.ts` | 主题、模态、toast |

所有 store 用 `subscribeWithSelector` 中间件,允许 IPC push 时精准更新(不重渲整个 store)。

### 6.3 与 IPC 契约的对接

`wt/chat-ui` **只 import 类型**,不写实际 IPC 通道字符串。类型来自 `packages/shared/src/ipc-contract.ts`。

```tsx
// src/renderer/src/hooks/useChat.ts
import type { ChatSendParams, ChatStreamEvent } from 'boostme-shared/ipc-contract';
import { electronAPI } from '@/preload';

export function useChat(sessionId: string) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState(false);

  useEffect(() => {
    const unsub = electronAPI.on('chat:stream', (e: ChatStreamEvent) => {
      if (e.sessionId !== sessionId) return;
      // dispatch by e.type
    });
    return unsub;
  }, [sessionId]);

  const send = (content: string) =>
    electronAPI.invoke<ChatSendParams, void>('chat:send', { sessionId, content });

  return { messages, streaming, send };
}
```

**类型 + 通道字符串**都从 `ipc-contract.ts` 来(`'chat:send'` 是字面量 union 成员)。preload 侧 `electronAPI` 用 `Record<IpcChannel, Handler>` 强约束。

### 6.4 视觉替换的 Renderer 落点

| 元素 | Hermes | Boostme |
|---|---|---|
| 消息气泡 | `bg-zinc-800/50 rounded-2xl` | `bg-cream rounded-3xl shadow-[0_2px_8px_rgba(0,0,0,0.04)]` |
| 输入框 | `bg-white/5 border-white/10` | `bg-white border-cream-200 rounded-2xl` |
| 工具调用展示 | `border-l-2 border-purple-500` 代码块 | `border-l-2 border-accent bg-cream-50` |
| 会话列表项 | `hover:bg-white/5` | `hover:bg-cream-100`,主会话 `chip` 高亮(`bg-accent/10 text-accent rounded-full px-2`) |
| 侧栏 | `bg-black/40 backdrop-blur-2xl` | `bg-cream/90 backdrop-blur-sm` |
| 字体 | `Inter` | 消息正文 `Noto Serif SC`(中文) / `Inter`(英文/代码),placeholder italic |
| thinking 块 | `text-zinc-500` | `text-cream-600` |
| 3D 装饰 | `@react-three/fiber` | 不要 |

### 6.5 流式渲染

`chat-stream.ts` 流式 reducer 复用 Hermes 的(append text_delta、合并 thinking_delta、聚合 tool_call_start/end)。SSE 部分换成 IPC 监听器:

```ts
electronAPI.on('chat:stream', (e: ChatStreamEvent) => dispatch(e));
```

## 7. 整体收口

### 7.1 W3 末 E2E 流程

```bash
# 1. 装所有包
npm install --ignore-scripts

# 2. memory-v2 通过单测 + 集成测试
./test.sh

# 3. 跑 boostme-memory CLI
node packages/memory/dist/bin.js init
node packages/memory/dist/bin.js verify
# 期望: L0/L1/L2/L3 全部就绪

# 4. 起 gateway-runner
node packages/gateway-runner/dist/cli.js start
# 期望: 三个子进程全部 up,5s 内无 error

# 5. 起 Electron 桌面
cd packages/app-shell && npm run dev
# 期望: 窗口出现, 标题 Boost-me, 侧栏空, 状态栏显示三个子进程全绿

# 6. Playwright Electron 跑会话流程
pnpm exec playwright test e2e/chat.test.ts
# 期望: 新建会话 → 输入 "你好" → 看到流式回复 → 工具调用展示 → /quit 退出
```

### 7.2 收口清单(W3 末 PR 合 main 的条件)

- [ ] `boostme-memory verify` 报 `ok: true`(`packages/memory` 装好后)
- [ ] `gateway-runner start` 在 5s 内拉起三个子进程,无 error
- [ ] Electron 桌面启动 ≤ 3s 出现窗口
- [ ] Playwright E2E 走完"建会话 → 发消息 → 收流式回复"全流程
- [ ] 所有 80% 单元覆盖率门槛
- [ ] 三个 worktree 的 PR 全部合到 main
- [ ] Boostme 原 `packages/app/` 移除(或归档为 `packages/_archived/app-old-tauri/`)
- [ ] 原 `packages/memory` 的 `pool1/`、`pool2/`(除 `graphify-env-pi.ts`)、`runtime.ts` 删除
- [ ] `boostme/docs/legacy-boostme.md` 写一段"为什么废弃"留给后来人

## 8. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| TdaiCore `HostAdapter` 接口与 pi extension 钩子不严丝合缝 | `wt/memory-v2` 卡住 | W1 周三前先写最小 `PiHostAdapter` + 假实现,跑通一个 memory_* 工具 |
| Hermes 主进程 / preload 复制后 npm 装不上 | `wt/hermes-shell` 卡住 | W2 周一先复制,周二 npm 装,周三再写 IPC |
| IPC 契约中途必改 | 拖累 `wt/chat-ui` | 提前把"破坏性变更"提 PR 流程,所有 worktree 同步更新再合 |
| Electron 在 macOS 签名 / 公证麻烦 | 打包阶段(W3 末不打包,只 dev) | W3 末只跑 `electron-vite dev`,签名留 W4 |
| 4 worktree 互踩 main | merge 冲突 | 每周只合一次,周一上午统一 merge,rebase 优先 |
| TdaiCore 0.3.6 的 `extract` 可能不可用(原 Boostme 文档提到过 graphify 0.4.x 缺 `extract`) | `memory_pool2_graph_*` 工具行为不同 | 走 primary `update` 路径,LLM extract 留 opt-in 标记 `GRAPHIFY_NOT_AVAILABLE` 错误码 |

## 9. 后续(W4+ 不在本 spec)

- Settings 面板(LLM / 嵌入 / 飞书凭证 / cron 默认项)
- 记忆池浏览页(在 Renderer 里浏览 L0-L3)
- Cron 编辑器
- macOS 开机自启(`app.setLoginItemSettings`)
- 签名 + 公证 + 打包
- pi-coding-agent 自带工具(读文件 / bash / 编辑)与 TdaiCore 工具的并集策略

## 10. 决策记录(完整)

1. **废弃 Boostme 原项目** — 用户在 2026-06-15 确认"先拆掉重来",仅参考
2. **记忆完全换底(腾讯 L0-L3)** — 用户确认"完全换底",不并存
3. **App 全抄 Hermes,只换视觉** — 用户确认,暗色豪华换"软卡片 + chip 组"
4. **4-5 个 worktree 并行** — 用户确认 4 个
5. **飞书长连 + 任务派发保留** — 用户确认
6. **cron 调度器 + CLI + daemon 保留** — 用户确认
7. **IPC 契约 W2 周三冻结** — 设计阶段确定
8. **W3 末只交付"能聊天"** — 设计阶段确定,Settings 等面板留 W4+
9. **macOS 签名 / 公证留 W4** — 设计阶段确定
10. **Tauri 资产废弃,改用 Electron** — 设计阶段确定(基于"全抄 Hermes"决策)
