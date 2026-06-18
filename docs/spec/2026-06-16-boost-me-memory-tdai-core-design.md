# Boost-me Memory: Vendor TdaiCore as Native Memory Backend

- **Date:** 2026-06-16
- **Status:** Draft — awaiting user review
- **Scope:** `packages/memory` only (chat-ui / desktop / IPC out of scope)
- **Goal:** Replace the local JSONL backend (`LocalMemoryRuntime` / `LocalMemoryStore`) and the fake `TencentCompatibleMemoryRuntime` with the real `TdaiCore` from `@tencentdb-agent-memory/memory-tencentdb`, accessed via a vendor + thin Pi adapter layer.

## 0. 决策记录（Hard decisions made in this spec）

| # | 决策 | 替代方案 | 拍板来源 |
|---|------|----------|----------|
| D1 | **Vendor 上游 src 到 `packages/memory/src/tencent/`** | B: 走相对路径绕 `exports` gate；C: 等上游补 `exports`；D: 重写放弃 TencentDB | 用户 A 选项 |
| D2 | **Vendor 范围 = TdaiCore 主体 + standalone adapter**（不含 OpenClaw / hermes / scripts） | 全量 src；只 TdaiCore.ts + types.ts | 用户 A 选项 |
| D3 | **`PiHostAdapter` 直接实现 `TdaiCore.HostAdapter`**（不保留 LocalRuntime 作为桥） | 保留 LocalRuntime 桥；只搬 standalone adapter + 薄桥 | 用户 A 选项 |
| D4 | **壳层（22 个 tool + 20 个 CLI + extension）一刀切**到 TdaiCore API | 部分切换；只切 CLI 不切 extension | 用户 A 选项 |
| D5 | **22 个 tool 名 / 20 个 CLI 子命令名 改为对齐 TdaiCore 真实入口**（不是"包装"而是"替换"） | 保留旧名 + 语义重映射；旧名 + 桥接层 | 用户选项 |
| D6 | **Scope 仅 `packages/memory`**；API contract 变更**显式列表**，不含包外实现 | 含入 packages/coding-agent / chat-ui 适配 | 用户选项（push back 后） |
| D7 | **测试中 LLM 抽取走 mock**（`PiLLMRunner` 可注入 fake）；不依赖真实 LLM API key | 必走真 LLM | 用户 A 选项 |

## 1. 背景与动机

### 1.1 现状（2026-06-16 baseline）

`wt/memory-runtime` 分支领先 `main` 三个 commit：
- `eb68b4c feat(memory): add Boost-me native memory layer` — 新增 `packages/memory`，22 个 tool、20 个 CLI、Pi extension 注册
- `85f6104 fix(memory): round 2 review` — 修复 5 HIGH / 10 MEDIUM / 1 LOW
- `d92cb4c docs(memory): sync round 2 review results` — 文档同步

**关键问题**：底层是**自研实现**：
- `LocalMemoryStore`（158 行，JSONL + per-instance write chain + 1 MiB 限制）
- `LocalMemoryRuntime`（312 行，L0 文本相似度匹配 + L1/L2/L3 tag-based 列表）
- `TencentCompatibleMemoryRuntime`（33 行，`extends LocalMemoryRuntime` + 改 `strategy` 字段，**没有真实 TdaiCore 调用**）

`tencent-runtime.ts` 注释自述 "is a local-store fallback; no TdaiCore subpath is published by `@tencentdb-agent-memory/memory-tencentdb@0.3.6`"。

### 1.2 为什么必须换底

1. **Spec 文档 2026-06-15 §3.1 决策记录 3** 明确"记忆系统**完全换底**：SQLite + LanceDB 三池 → TencentDB L0-L3"
2. **goal 文本**："把 TencentDB-Agent-Memory 包成 Boost-me 原生记忆层"——"包成"语义要求真包，不是 placeholder
3. 当前 L0 capture 只序列化 user/assistant 摘要，**没有 L1 抽取**（无 LLM 调用），**没有 L2 scene 块**，**没有 L3 persona 同步**
4. 当前的 search 是字符串匹配，**没有向量召回**；spec §3.3 表里要求 `tdaiCore.recall(...)` 走 embedding

### 1.3 为什么不是重新设计

`TdaiCore` 已经是 host-neutral 的成熟实现：
- 534 行核心类，含 L0 capture / L1 dedup / L2 scene / L3 persona pipeline
- `StandaloneHostAdapter` + `StandaloneLLMRunnerFactory`（97 行）是 OpenAI-compatible HTTP 路径，OpenClaw-free
- `MemoryTdaiConfig` 已支持 `storeBackend: "sqlite" | "tencent-vdb"`、`embedding.provider`、`llm.{enabled, baseUrl, model}`

我们写的是**适配**（`PiHostAdapter` + `PiLLMRunner`），不是"再来一套"。

## 2. 目标 / 非目标

### 2.1 目标（In-scope）

做完下列所有项后，spec 完成：

1. `packages/memory` 内 `LocalMemoryRuntime` / `LocalMemoryStore` / `TencentCompatibleMemoryRuntime` 全部删除
2. `packages/memory/src/tencent/` 内 vendored 上游 src 可被本包 import，**所有 import path 解析为相对路径**，不依赖 `node_modules` 中的 `@tencentdb-agent-memory/memory-tencentdb` 的 `exports` 字段
3. `PiHostAdapter` 实现 `TdaiCore.HostAdapter` 的全部方法，`PiLLMRunnerFactory` + `PiLLMRunner` 实现 `LLMRunnerFactory` + `LLMRunner` 的全部方法
4. 一个包内统一入口 `TdaiCoreRuntime` 封装 `TdaiCore` 实例的生命周期
5. 17 个 `memory_*` tool 全部改为 TdaiCore API 薄包装（**tool 名 / schema 对齐 TdaiCore 真实入口**，详见 §4.4）
6. 20 个 CLI 子命令同样改写
7. `extension/register.ts` 改用 `TdaiCoreRuntime`；`agent_end` 走 `core.handleTurnCommitted`，`before_agent_start` 走 `core.handleBeforeRecall`，`session_shutdown` 走 `core.destroy` / `core.handleSessionEnd`
8. `package.json` 移除 `@tencentdb-agent-memory/memory-tencentdb` 直接依赖（vendored 后不再需要）
9. `npm run check` green；`packages/memory` 覆盖率 ≥ 80%（按 spec §1.3 minimun coverage 目标）
10. 文档同步：`CLAUDE.md` / `README.md` / `CHANGELOG.md` / `handoff` / `implementation-notes` / `d-reports` 全部反映新架构

### 2.2 非目标（Out-of-scope，本 spec 不做）

- 真腾讯云后端（`storeBackend: tencent-vdb` 的 VDB 上传）—— 留 backlog
- `session-extract` skill 重写（spec 2026-06-15 §3.3.D）
- `packages/chat-ui` 适配（不在本工作区）
- `packages/coding-agent` IPC 适配（不在本工作区）
- 上游 `src/adapters/openclaw/` 内的 OpenClaw adapter（已排除，见 D2）
- 上游 `hermes-plugin/` / `bin/` / `scripts/`（与本包无关）
- 上游 `openclaw.plugin.json`（OpenClaw 插件清单，不适用于 Pi）

## 3. 架构

### 3.1 分层

```
┌─────────────────────────────────────────────────────────────┐
│  extension/register.ts                                       │
│  ├── before_agent_start ──┐                                 │
│  ├── agent_end ────────────┼─→ tools/definitions.ts          │
│  ├── session_shutdown ─────┘   (17 个 memory_* tool)        │
│                                ↘                             │
│  cli/index.ts ──────────────────────────→ TdaiCoreRuntime   │
│  (20 个 boostme-memory 子命令)             (包内统一入口)     │
└─────────────────────────────────────────────────────────────┘
                              ↕
┌─────────────────────────────────────────────────────────────┐
│  pi/                                                         │
│  ├── host-adapter.ts     (implements TdaiCore.HostAdapter)   │
│  ├── llm-runner.ts       (implements TdaiCore.LLMRunner)     │
│  └── session-mapper.ts   (Pi SessionManager → SessionKey)    │
└─────────────────────────────────────────────────────────────┘
                              ↕
┌─────────────────────────────────────────────────────────────┐
│  tencent/  (VENDORED, 零修改)                                │
│  ├── core/tdai-core.ts   (主类, 534 行)                       │
│  ├── core/types.ts       (接口)                              │
│  ├── adapters/standalone/{host-adapter,llm-runner}.ts       │
│  ├── utils/pipeline-factory.ts (含 L1/L2/L3 抽取调度)         │
│  └── utils/{checkpoint, manifest, session-filter, ...}.ts     │
│  + 间接依赖: store/, hooks/, record/, conversation/,         │
│              scene/, persona/, profile/, offload/             │
└─────────────────────────────────────────────────────────────┘
```

### 3.2 文件清单

#### 3.2.1 新增（不存在的）

| 路径 | 估行 | 责任 |
|------|------|------|
| `src/tencent/` 整个目录 | ~3000（vendor） | 上游 TdaiCore + standalone adapter + pipeline utils |
| `src/pi/host-adapter.ts` | ~150 | `implements TdaiCore.HostAdapter` |
| `src/pi/llm-runner.ts` | ~120 | `implements TdaiCore.LLMRunner` + `LLMRunnerFactory` |
| `src/pi/session-mapper.ts` | ~60 | Pi session 路径 → `RuntimeContext.sessionKey`（沿用 round-2 修复） |
| `src/runtime/tdai-core-runtime.ts` | ~120 | 包内统一入口 |
| `test/tdai-core-runtime.test.ts` | ~300 | 集成测试（mock LLM） |
| `test/pi-host-adapter.test.ts`（重写） | ~150 | 单测 |
| `test/pi-llm-runner.test.ts` | ~100 | 单测 |
| `test/extension-register.test.ts`（重写） | ~250 | extension 集成 |
| `test/tools-definitions.test.ts`（重写） | ~500 | 17 个 tool 单测（happy + error path） |

#### 3.2.2 修改

| 路径 | 修改 |
|------|------|
| `src/config.ts` | 把 `BOOSTME_MEMORY_*` 翻译到 `MemoryTdaiConfig`；保留 `dataDir` / `userId` / `backend` 字段 |
| `src/types.ts` | 删除 `LocalMemoryStore` 引用；保留 Pi 端公共类型（`MemoryLayer` 改用 TdaiCore 的 L0/L1/L2/L3） |
| `src/index.ts` | named re-export：`TdaiCoreRuntime` / `PiHostAdapter` / `config loader` |
| `src/extension/register.ts` | 完全重写：用 `TdaiCoreRuntime`；保留 round-2 修复（in-flight promise、transcript 序列化、lastPrompt 清理） |
| `src/tools/definitions.ts` | 完全重写：17 个 tool 改为 TdaiCore API 薄包装（详见 §4.4） |
| `src/cli/index.ts` | 完全重写：20 个子命令改为 TdaiCore API（详见 §5.2） |
| `package.json` | 删除 `@tencentdb-agent-memory/memory-tencentdb` 直接依赖；增加 `tencent/` 目录到 `files` 数组（如果发布） |
| `vitest.config.ts` | 调整 coverage 阈值（如有） |
| `tsconfig.build.json` | 包含 `tencent/` 目录（自动） |

#### 3.2.3 删除

| 路径 | 删除原因 |
|------|----------|
| `src/core/local-store.ts` | 自研 JSONL，替换为 TdaiCore pipeline + sqlite |
| `src/core/local-runtime.ts` | 自研 search，替换为 TdaiCore.searchMemories / searchConversations |
| `src/core/tencent-runtime.ts` | fake，替换为 TdaiCoreRuntime |
| `src/core/runtime-factory.ts` | 已无作用（只剩一个实现） |
| `test/local-store.test.ts` | 同上 |
| `test/local-runtime.test.ts` | 同上 |

### 3.3 数据流

#### 3.3.1 Recall（`before_agent_start` → 注入上下文）

```
Pi agent loop
  └─→ extension/register.ts: before_agent_start(event, ctx)
        └─→ runtime.recall(userText, sessionKey)
              └─→ tdaiCore.handleBeforeRecall(userText, sessionKey)
                    └─→ performAutoRecall({...}) // 上游 hooks/auto-recall.ts
                          └─→ vectorStore.search(queryEmbedding, {layers, limit})
                                └─→ embeddingService.embed(query)
                                      └─→ PiLLMRunnerFactory.createRunner().run(...)  // 仅在 L1 dedup
              ← RecallResult { prependedContext, systemContext, ... }
        ← ctx.systemPrompt = result.prependedContext ?? result.systemContext
```

#### 3.3.2 Capture（`agent_end` → L0 + 触发 L1 抽取）

```
Pi agent loop
  └─→ extension/register.ts: agent_end(event, ctx)
        └─→ runtime.captureTurn(turn)
              └─→ tdaiCore.handleTurnCommitted({
                    messages: turn.messages,
                    sessionKey,
                    sessionId,
                    userText: turn.userText,
                    originalUserMessageCount: turn.messages.length,
                    startedAt: turn.startedAt,
                  })
                    └─→ performAutoCapture({...}) // 上游 hooks/auto-capture.ts
                          ├─→ l0Recorder.append(messages)  // 写 L0 JSONL
                          ├─→ scheduler.enqueue(sessionKey)  // 异步 L1 抽取
                          │     └─→ L1 runner (l1-extractor.ts) 通过 PiLLMRunner.run()
                          │           └─→ vectorStore.add(embedding)  // 写 L1 向量
                          │     └─→ L2 runner (scene-extractor.ts)  // scene 块聚合
                          │     └─→ L3 runner (persona-generator.ts)  // persona 同步
              ← CaptureResult
```

#### 3.3.3 Tool call（LLM 调 17 个 tool 之一）

```
Pi agent loop
  └─→ tool runner invokes tool({name, params})
        └─→ tools/definitions.ts: tool handler
              └─→ runtime.[对应 TdaiCore API]
                    ├─ memory_search      → tdaiCore.searchMemories({query, scope, limit})
                    ├─ memory_remember    → tdaiCore.addL1Atom(content)  // 新增 API
                    ├─ memory_user_fact   → tdaiCore.upsertPersona({...})  // 新增 API
                    ├─ memory_skill_*     → writeSkill() via PiHostAdapter
                    ├─ memory_l0_*        → tdaiCore.listL0({limit, since})  // 新增 API
                    ├─ memory_l1_*        → tdaiCore.listL1({...})
                    ├─ memory_l2_*        → tdaiCore.searchL2({...})
                    └─ memory_recent      → tdaiCore.searchConversations({...})
              ← MemorySearchResult | MemoryRecord | ...
```

## 4. 关键设计点

### 4.1 PiHostAdapter

**接口**（来自 `tencent/core/types.ts:154 HostAdapter`）：

```ts
interface HostAdapter {
  readonly hostType: "openclaw" | "hermes" | "cli" | "gateway" | string;
  getRuntimeContext(): RuntimeContext;
  buildRuntimeContextForRequest?(params: {...}): RuntimeContext;
  getLogger(): Logger;
  getLLMRunnerFactory(): LLMRunnerFactory;
}
```

**实现策略**：

- `hostType = "pi"`
- `getRuntimeContext()` 返回构造时注入的 `MemoryRuntimeContext`
- `getLogger()` 返回包内 `console`-like Logger（debug/info/warn/error 四方法）
- `getLLMRunnerFactory()` 返回 `new PiLLMRunnerFactory({...})`

**保留的 round-2 安全机制**：
- `readSkill` / `writeSkill` 仍然走 `assertSkillPath`（`[A-Za-z0-9._-]+` 白名单）
- `importFile` 仍然走 `assertPathInsideWorkspace` + 1 MiB 上限（但由 tool handler 在调用前自检，host adapter 内部不再做）

### 4.2 PiLLMRunner / PiLLMRunnerFactory

**接口**（来自 `tencent/core/types.ts:95 LLMRunner` + `:133 LLMRunnerFactory`）：

```ts
interface LLMRunner {
  run(params: LLMRunParams): Promise<string>;
}

interface LLMRunnerFactory {
  createRunner(opts?: LLMRunnerCreateOptions): LLMRunner;
}
```

**实现策略**：

- `PiLLMRunner.run()` 走 `packages/ai` 的 provider facade
  - 通过 `getModel(provider/modelRef)` 拿模型定义
  - 通过 `completeSimple(model, {system, user})` 拿文本输出
  - 解析 `~/.pi/agent/auth.json` 拿 API key
  - **`enableTools: false`** 模式下只发纯文本 prompt
  - **`enableTools: true`** 模式（用于 L2 scene / L3 persona）暂返回占位空字符串 + log warning（spec §1.3 minimun coverage；后续替换）
- `PiLLMRunnerFactory.createRunner()` 返回新实例，携带 `enableTools` 选项

**显式假设 A1**：L2/L3 抽取在本次 spec 内**走 mock**（`PiLLMRunner` 注入 fake），不实现 `enableTools: true` 路径。fake 返回固定 scene 块 / persona 描述，保证 pipeline 跑通。
**显式假设 A2**：Embedding 服务走 `packages/ai` 的 `embedText()` 抽象；fallback 到 keyword embedding（hash-based）若 provider 不可用。

### 4.3 config 翻译

`src/config.ts` 提供 `loadMemoryConfig(): BoostMemoryConfig`，**保留**当前 `BOOSTME_MEMORY_*` env 变量名（不破坏现有用户配置），翻译到 `MemoryTdaiConfig`：

| Boost-me env | 翻译到 MemoryTdaiConfig |
|--------------|-------------------------|
| `BOOSTME_MEMORY_DATA_DIR` | `dataDir` |
| `BOOSTME_MEMORY_USER_ID` | `userId`（注入到 RuntimeContext） |
| `BOOSTME_MEMORY_RECALL_LIMIT` | `cfg.recall.defaultLimit` |
| `BOOSTME_MEMORY_MAX_CONTEXT_CHARS` | 由 extension 层负责截断（不属于 TdaiConfig） |
| `BOOSTME_MEMORY_BACKEND=tencent` | `cfg.storeBackend = "tencent-vdb"`（未来） / `"sqlite"`（现在） |
| `BOOSTME_MEMORY_LLM_BASE_URL` | `cfg.llm.baseUrl` |
| `BOOSTME_MEMORY_LLM_API_KEY` | `cfg.llm.apiKey` |
| `BOOSTME_MEMORY_LLM_MODEL` | `cfg.llm.model` |
| `BOOSTME_MEMORY_EMBEDDING_PROVIDER` | `cfg.embedding.provider` |
| `BOOSTME_MEMORY_EMBEDDING_MODEL` | `cfg.embedding.model` |
| `BOOSTME_MEMORY_EMBEDDING_DIM` | `cfg.embedding.dim` |

**未设置**的字段走 `parseConfig()` 默认值（上游 `parseConfig` 会从 `MEMORY_TDAI_*` / `OPENCLAW_*` env 读）。

### 4.4 17 个 tool 名称变更

**显式假设 A3**：tool 名称对齐 TdaiCore 真实 API。**变更如下**（用 mapping 表示，旧名 → 新名）：

| 旧名 (round-2) | 新名 (TdaiCore 语义) | 实现 |
|----------------|---------------------|------|
| `memory_search` | `memory_search` | `tdaiCore.searchMemories({query, scope, limit})` |
| `memory_search` (scenario scope) | `memory_search` | `tdaiCore.searchMemories({query, scope:"scene", limit})` |
| `memory_search` (conversation) | `memory_search_conversations` | `tdaiCore.searchConversations({query, limit, sessionKey})` |
| `memory_remember` | `memory_remember` | `tdaiCore.captureL1({content, tags})`（新增 API 包装） |
| `memory_user_fact` | `memory_user_fact` | `tdaiCore.upsertPersonaFact({content, scope:"user"})`（新增 API 包装） |
| `memory_skill_crystallize` | `memory_skill_crystallize` | `hostAdapter.writeSkill({name, content})` + L2 store |
| `memory_pool1_import` | `memory_import_file` | 校验路径 + `tdaiCore.captureL0FromFile({filePath})` |
| `memory_pool1_import_text` | `memory_import_text` | `tdaiCore.captureL0({content, metadata})` |
| `memory_pool1_watch` | `memory_import_text` + `source: "watch"` | 同上 |
| `memory_pool1_list` | `memory_list_l0` | `tdaiCore.listL0({limit, since})` |
| `memory_pool1_get` | `memory_get_l0` | `tdaiCore.getL0({id})` |
| `memory_pool1_rm` | `memory_remove_l0` | `tdaiCore.removeL0({id})` |
| `memory_pool2_remember` | `memory_remember`（合并） | 同 `memory_remember` |
| `memory_pool2_list` | `memory_list_l1` | `tdaiCore.listL1({limit, since})` |
| `memory_pool2_get` | `memory_get_l1` | `tdaiCore.getL1({id})` |
| `memory_pool2_rm` | `memory_remove_l1` | `tdaiCore.removeL1({id})` |
| `memory_pool2_graph_build` | `memory_build_l2` | `tdaiCore.runL2Pipeline({sessionKey})` |
| `memory_pool2_graph_query` | `memory_search_l2` | `tdaiCore.searchL2({query, limit})` |
| `memory_pool2_graph_status` | `memory_status_l2` | `tdaiCore.l2Status()` |
| `memory_recent` | `memory_list_recent` | `tdaiCore.searchConversations({query:"", limit, sessionKey?})` |
| `memory_list` | `memory_list` (动态 layer) | 按 `layer` 参数分发 |
| `memory_get` | `memory_get` (动态 id) | 按 id 前缀分发（L0/L1/L2/L3） |
| `memory_rm` | `memory_remove` (动态 id) | 同上 |
| `memory_pool1_stats` | `memory_stats` | `tdaiCore.stats()` |
| `memory_pool2_stats` | `memory_stats`（合并） | 同上 |
| `memory_persona_get` | `memory_get_persona` | `tdaiCore.listL3({scope:"user"})` |
| `memory_persona_set` | `memory_user_fact`（合并） | 同 `memory_user_fact` |
| `memory_verify` | `memory_verify` | `tdaiCore.verify()`（含 backend / dataDir / layer counts / warnings） |

**净变化**：
- 旧 22 个 tool 合并为 17 个独立 tool（`memory_list` / `memory_get` / `memory_remove` 是动态分发，按 `layer` / `id` 前缀路由到具体实现，不计为独立 tool）
- tool 名与 TdaiCore 真实能力一一对应
- L0/L1/L2/L3 显式 namespace，**不再有** `pool1_*` / `pool2_*` / `persona_*` 历史命名

**对下游的影响**（API contract change 表，不在 spec 实现范围）：
- Pi extension 内部调用：需更新 `register.ts` 注册名
- chat-ui / desktop（如未来存在）：需更新 tool schema 引用
- 用户 prompt 模板：如有硬编码 tool 名需更新

### 4.5 20 个 CLI 子命令变更

旧 CLI（round-2）20 个子命令同样按 §4.4 的 tool 映射改写：

```
boostme-memory <command>
  init                       打印 dataDir + backend
  verify                     tdaiCore.verify()
  search <query>             searchMemories({query})
  remember <content>         captureL1({content})
  user-fact <content>        upsertPersonaFact({content, scope:"user"})
  skill-crystallize <name> <content>   writeSkill + L2
  import <filePath>          captureL0FromFile({filePath})
  import-text <content>      captureL0({content})
  recent [limit]             searchConversations({query:"", limit})
  list [L0|L1|L2|L3]         listL0/L1/L2/L3
  get <id>                   getL0/L1/L2/L3
  rm <id>                    removeL0/L1/L2/L3
  graph-build                runL2Pipeline({})
  graph-query <query>        searchL2({query})
  graph-status               l2Status()
  stats                      stats()
  persona-get                listL3({scope:"user"})
  persona-set <content>      upsertPersonaFact
  help                       usage
  build-pi <sessionKey>      runL1Pipeline({sessionKey})  // 新增
  build-persona              runL3Pipeline({})  // 新增
```

新增 `build-pi` / `build-persona` 显式触发 L1/L3 抽取（TdaiCore 默认是 session-end 触发，CLI 显式触发便于测试）。

### 4.6 数据持久化

TdaiCore 默认 `dataDir` layout（来自上游 `initDataDirectories`）：

```
$dataDir/
├── l0/{sessionKey}.jsonl           # L0 conversation archive
├── records/l1/                      # L1 atom records + vectors
├── scene_blocks/                    # L2 scene aggregates
├── vectors.db                       # SQLite vector store (sqlite-vec)
├── checkpoint.json                  # pipeline state
├── manifest.json                    # store binding
└── profile/                         # L3 persona
```

**显式假设 A4**：dataDir 默认 `~/.pi/agent/memory`（保留 round-2 默认），不修改 TdaiCore 内部 layout。
**显式假设 A5**：不上传腾讯云 VDB（`storeBackend: "sqlite"`），但 config 留 `tencent-vdb` 字段为未来 follow-up。

## 5. 实施计划（10 个 phase）

每 phase 是独立可验证的 commit。每 phase 完成后跑 `npm run check`（必跑）+ `npx vitest --run --coverage`（可选，round-2 baseline 91.15%）。

### Phase 1 — Vendor 上游 src

**目标**：`packages/memory/src/tencent/` 包含 vendored 上游代码；`tsc -p tsconfig.build.json` 编译通过；不引入 runtime 行为变化。

**动作**：
1. 复制 `TencentDB-Agent-Memory/src/core/{tdai-core,types,index}.ts` 到 `src/tencent/core/`
2. 复制 `src/adapters/standalone/{host-adapter,llm-runner,index}.ts` 到 `src/tencent/adapters/standalone/`
3. 复制 `src/utils/{pipeline-factory,pipeline-manager,checkpoint,manifest,session-filter,sanitize,time,env,backup,serial-queue,clean-context-runner,openclaw-state-dir,managed-timer,memory-cleaner,text-utils}.ts` 到 `src/tencent/utils/`
4. 复制 `src/store/` `src/hooks/` `src/record/` `src/conversation/` `src/scene/` `src/persona/` `src/profile/` `src/offload/` `src/report/` `src/utils/ensure-hook-policy.ts`（按 TdaiCore import 图）
5. 复制 `src/config.ts` 到 `src/tencent/config.ts`
6. 在所有 vendored 文件顶部加 `// VENDORED FROM @tencentdb-agent-memory/memory-tencentdb@0.3.6 — DO NOT EDIT DIRECTLY, REBASE FROM UPSTREAM` 注释
7. 全局 import path 改写：`./` → `./`, `../core/` → `../core/`（同目录相对路径不变），但 `from "openclaw/plugin-sdk/core"` 改 `from "../../types/openclaw-stub.ts"`（建一个最小 stub）
8. 创建 `src/tencent/openclaw-stub.ts` 提供 `OpenClawPluginApi` / `OpenClawConfig` 的空 interface（vendored 代码可能引用但 runtime 不调用）
9. 移除 `package.json` 中 `@tencentdb-agent-memory/memory-tencentdb` 直接依赖

**验证**：`npx tsc -p tsconfig.build.json` 0 错误；运行 `npx vitest --run test/local-store.test.ts` 仍可通过（local store 暂未删除）。

### Phase 2 — Config 翻译

**目标**：`src/config.ts` 把 `BOOSTME_MEMORY_*` 翻译到 `MemoryTdaiConfig`；现有用户配置不破坏。

**动作**：
1. 修改 `src/config.ts`，新增 `toTdaiConfig(boostCfg): MemoryTdaiConfig`
2. 新增 `test/config-translation.test.ts`（≥ 8 测试）：env → MemoryTdaiConfig 字段映射、`dataDir` 默认值、userId fallback

**验证**：`npm run check` green；`npx vitest --run test/config-translation.test.ts` 全过。

### Phase 3 — PiHostAdapter + PiLLMRunner

**目标**：`src/pi/host-adapter.ts` + `src/pi/llm-runner.ts` 实现 TdaiCore 接口；mock LLM 跑通。

**动作**：
1. 写 `PiHostAdapter implements TdaiCore.HostAdapter`
2. 写 `PiLLMRunnerFactory implements TdaiCore.LLMRunnerFactory`
3. 写 `PiLLMRunner implements TdaiCore.LLMRunner`，默认走 `packages/ai` 的 `getModel` + `completeSimple`
4. 新增 `FakeLLMRunner`（test-only）注入固定返回
5. 写 `test/pi-host-adapter.test.ts`（≥ 8 测试）：hostType / getRuntimeContext / getLogger / getLLMRunnerFactory / readSkill / writeSkill 路径白名单
6. 写 `test/pi-llm-runner.test.ts`（≥ 6 测试）：run() 成功 / 超时 / 错误处理

**验证**：单测全过；`npm run check` green。

### Phase 4 — TdaiCoreRuntime

**目标**：`src/runtime/tdai-core-runtime.ts` 包内统一入口；集成测试跑通 L0 capture + L1 抽取（mock LLM）。

**动作**：
1. 写 `TdaiCoreRuntime`：构造时 `new TdaiCore({hostAdapter, config})`；`initialize()` / `destroy()` / `recall()` / `captureTurn()` / `search()` / `listL0()` / `getL0()` / `removeL0()` / `listL1()` / `getL1()` / `removeL1()` / `searchL2()` / `runL2Pipeline()` / `l2Status()` / `listL3()` / `upsertPersonaFact()` / `searchConversations()` / `stats()` / `verify()` 等高层方法
2. 集成测试 `test/tdai-core-runtime.test.ts`（≥ 12 测试）：用 tmp `dataDir` + FakeLLMRunner，覆盖：initialize / recall / capture / L1 抽取（mock LLM 返回固定 atom）/ L2 pipeline / L3 persona / verify / destroy
3. 复用 round-2 安全机制：`MemoryStoreCorruptedError` 改为对 vector store 损坏的检测（上游 `IMemoryStore` 接口不抛此异常，自行 catch + 翻译）

**验证**：集成测试全过；`npm run check` green；coverage ≥ 80%。

### Phase 5 — 重写 extension/register.ts

**目标**：`agent_end` 走 `tdaiCore.handleTurnCommitted`，`before_agent_start` 走 `tdaiCore.handleBeforeRecall`，`session_shutdown` 走 `tdaiCore.destroy` / `handleSessionEnd`。

**动作**：
1. 完全重写 `src/extension/register.ts`：移除 LocalMemoryRuntime 引用
2. 保留 round-2 修复：in-flight runtime promise、transcript 序列化、lastPrompt 清理、captureTurn 错误通过 `ctx.ui.notify`
3. 写 `test/extension-register.test.ts`（≥ 10 测试）：before_agent_start / agent_end / session_shutdown 三个 hook

**验证**：单测全过；`npm run check` green。

### Phase 6 — 重写 tools/definitions.ts

**目标**：17 个 tool 改为 TdaiCore API 薄包装；tool 名按 §4.4 mapping 变更。

**动作**：
1. 完全重写 `src/tools/definitions.ts`：按 §4.4 表实现
2. 保留 round-2 修复：`tool()` helper 接入 `typebox/value` 的 `Value.Check`；`isError: true` 而非 throw
3. 写 `test/tools-definitions.test.ts`（≥ 18 测试，每个 tool 一个 happy path + 一个 error path）

**验证**：单测全过；`npm run check` green。

### Phase 7 — 重写 cli/index.ts

**目标**：20 个 CLI 子命令改写为 TdaiCore API。

**动作**：
1. 完全重写 `src/cli/index.ts`：按 §4.5 表实现
2. 保留 round-2 修复：用 `DefaultMemoryRuntimeFactory`（现改为 `TdaiCoreRuntime` factory）、`help` 子命令、`readLimit` 上限 100

**验证**：手工跑 `boostme-memory help` / `boostme-memory verify` 全部成功；`npm run check` green。

### Phase 8 — 删除 local-store / local-runtime

**目标**：`LocalMemoryRuntime` / `LocalMemoryStore` / `TencentCompatibleMemoryRuntime` 全部删除。

**动作**：
1. 删除 `src/core/local-store.ts` / `src/core/local-runtime.ts` / `src/core/tencent-runtime.ts` / `src/core/runtime-factory.ts`
2. 删除 `test/local-store.test.ts` / `test/local-runtime.test.ts`
3. 删除 `src/types.ts` 中 `LocalMemoryRuntimeContext` 等遗留类型
4. 修改 `src/index.ts`：只 re-export `TdaiCoreRuntime` / `PiHostAdapter` / `config`

**验证**：`npm run check` green；`npx vitest --run` 全过；coverage 仍 ≥ 80%。

### Phase 9 — 文档同步

**目标**：所有文档反映新架构。

**动作**：
1. `CLAUDE.md` Memory Package Notes 重写：删 "Tencent-compatible boundary" / "local compatibility backend" 措辞；改为 "vendored TdaiCore + PiHostAdapter"；列出 17 个 tool 名 + L0-L3 真实 capability
2. `packages/memory/README.md` 重写：删除 "compat backend" 描述；解释 vendor 模式 + 上游 rebase 流程
3. `packages/memory/CHANGELOG.md` ## [Unreleased] 增 `### Breaking Changes`：列出 §4.4 / §4.5 的 API 变更
4. `docs/handoff/2026-06-16-memory-runtime.md` 重写：当前状态改为 "vendored TdaiCore"；Verification 改为 17 个新 tool 测试 + 集成测试
5. `docs/implementation-notes.html` 增 §1 决策：D1-D7 + A1-A11；删 §2 "未直接调用已发布包内 TdaiCore" 偏差（已 vendor）；§4 风险更新：上游 rebase 风险
6. `docs/d-reports/2026-06-16-memory-runtime-review.html` 增 Round 3 表（vendor 风险、API 兼容、PiHostAdapter 覆盖度等）

**验证**：commit 干净；无 stale 引用。

### Phase 10 — Round 3 subagent review

**目标**：第三轮 subagent code review 找出 vendor + 适配层风险。

**动作**：
1. 跑 `superpowers:dispatching-parallel-agents` 或 `superpowers:requesting-code-review` 启 subagent 复审
2. 修 HIGH / MEDIUM 发现的 issue
3. Round 3 d-report 入 `docs/d-reports/2026-06-16-memory-runtime-review.html`

**验证**：`npm run check` green；全测过；coverage ≥ 80%。

## 6. 测试策略

### 6.1 单元测试（≥ 80% coverage）

- `test/pi-host-adapter.test.ts`：hostType / RuntimeContext / Logger / LLMRunnerFactory / readSkill / writeSkill 路径白名单（≥ 8）
- `test/pi-llm-runner.test.ts`：run 成功 / 超时 / 错误 / enableTools（≥ 6）
- `test/config-translation.test.ts`：env → MemoryTdaiConfig 字段映射（≥ 8）
- `test/tdai-core-runtime.test.ts`：用 tmp dataDir + FakeLLMRunner 跑通核心流程（≥ 12）
- `test/extension-register.test.ts`：3 个 hook 集成（≥ 10）
- `test/tools-definitions.test.ts`：每个 tool 至少 happy + error path（≥ 36 = 18 × 2）
- `test/cli-commands.test.ts`：每个 CLI 子命令至少 happy path（≥ 20）

**总计 ≥ 100 测试**（vs round-2 的 45 个）

### 6.2 集成测试

`test/tdai-core-runtime.test.ts` 覆盖：
- L0 capture → L1 extraction（mock LLM 返回固定 atom）
- L0 capture → L2 scene block 聚合
- L0 capture → L3 persona 同步
- recall（向量召回 mock → keyword embedding fallback）
- session end → pipeline flush
- corrupt store 检测（vendor 后由 `IMemoryStore` 接口自检）

### 6.3 不做的测试

- 真 LLM API 调用（`enableTools: true` 路径）
- 真腾讯云 VDB 上传
- OpenClaw adapter（已排除）
- hermes-plugin（已排除）

## 7. 风险与回滚

| 风险 | 影响 | 缓解 |
|------|------|------|
| **上游 0.3.6 升级破坏 API** | vendor 代码需手动 rebase | 锁定 0.3.6；建立 rebase 流程（`git diff upstream/0.3.6` + 手动 patch） |
| **Vendor 代码量爆炸**（~3000 行） | 包尺寸大、阅读成本高 | 不 vendor 不需要部分（OpenClaw adapter / hermes / scripts） |
| **PiHostAdapter 实现不完整** | TdaiCore 在某些 edge case 抛错 | 集成测试覆盖 round-2 修复点；Phase 10 复审 |
| **17 个 tool 名变更破坏 chat-ui** | 下游同步成本 | API contract change 表（§4.4）已显式列出；chat-ui 不在本工作区 |
| **mock LLM 行为与真实不符** | 集成测试通过但生产失败 | `PiLLMRunner` 默认走 `packages/ai`；只有 enableTools=true 走 mock；e2e 真实 LLM 留 backlog |
| **L1 抽取提示词与上游不一致** | 抽取质量低 | 1:1 搬上游 prompt；如需改写，列在 follow-up |
| **vector store 损坏恢复路径** | 启动失败 | `MemoryStoreCorruptedError` 翻译保留 round-2 行为 |

### 回滚策略

如果 Phase 4-7 出现不可修复的 vendor 兼容问题，**回滚点**为 Phase 1（vendor 提交），最坏情况保留 LocalMemoryRuntime 作为 escape hatch（违反 D3 但保留用户可用性）。此回滚**不重做 commit**，保留 round-2 commit 不动，新增 escape hatch commit。

## 8. 显式假设清单（待用户审稿时确认或推翻）

- **A1**：`enableTools: true`（L2/L3 抽取）走 mock fake，**不实现**真 LLM tool-call
- **A2**：Embedding 服务走 `packages/ai`；fallback keyword embedding（hash-based）
- **A3**：17 个 tool 名变更为 §4.4 表（**不保留** `pool1_*` / `pool2_*` / `persona_*` 旧名）
- **A4**：dataDir 默认 `~/.pi/agent/memory`（保留 round-2 默认），不修改 TdaiCore 内部 layout
- **A5**：不上传腾讯云 VDB；config 留 `tencent-vdb` 字段为未来
- **A6**：本 spec 完成日 `wt/memory-runtime` 领先 main 的 3 个 commit **不重做**，新 commit 在其上叠加
- **A7**：push 阻塞（凭据问题）不影响本 spec 完成判定（与 §2.1 目标 9 独立）
- **A8**：`runLLM` placeholder 由 `PiLLMRunner` 替换；不保留 round-2 的 `DefaultPiHostAdapter.runLLM()` 方法
- **A9**：`session-extract` skill 不重写（已 out-of-scope §2.2）
- **A10**：不修改 `packages/coding-agent` 任何代码（除 import path 更新，不在 spec 范围）

## 9. 决策记录（完整，参考 D1-D7 + A1-A11）

- D1-D7：本 spec 顶部 §0
- A1-A11：本 spec §8

## 10. 后续（follow-up，不在本 spec）

- 真 LLM `enableTools: true` 实现（真实 L2 scene 抽取、L3 persona 同步）
- 真腾讯云 VDB 上传（`storeBackend: tencent-vdb`）
- `session-extract` skill 重写（spec 2026-06-15 §3.3.D）
- packages/chat-ui / desktop / IPC 适配
- 真实 LLM 抽取提示词 A/B 测试
- 上游 0.3.6 → 0.3.7+ rebase 流程文档化
- 真 OpenClaw adapter 引入评估（如未来需要复用 OpenClaw 路径）
