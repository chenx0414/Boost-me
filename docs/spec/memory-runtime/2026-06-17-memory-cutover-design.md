# Boost-me Memory: 22→17 Tool Full Cutover + PiLLMRunner → packages/ai

- **Date:** 2026-06-17
- **Status:** Draft — awaiting user review
- **Spec supersedes:** `2026-06-16-boost-me-memory-tdai-core-design.md` 仅在 §4.4 / §4.5 / §4.2 / A2 决策项上(本 spec 是其 §5 phase 4-8 的执行扩展)
- **Scope:** `packages/memory` only;vendored `src/tencent/` 不动;`packages/coding-agent` / chat-ui 不在范围(只通过 CHANGELOG 通知 Breaking Changes)
- **Goal:** 把 v1 22 tool + 20 CLI 子命令 + LocalMemoryRuntime + LocalMemoryStore + DefaultPiHostAdapter + runtime-factory 一次性切到 TdaiCore-only 17 tool 表面 + TdaiCore-only 17 CLI,PiLLMRunner 切到 `packages/ai` 的 `completeSimple()`,delete 所有 v1 死代码。

## 0. 决策记录(Hard decisions)

| # | 决策 | 替代方案 | 拍板来源 |
|---|------|----------|----------|
| **D1** | 22→17 tool cutover **一次性原子切**(单 PR 删 v1 22 tool + 20 CLI,只留 17 tool + 17 CLI) | B: deprecation alias; C: feature flag 两阶段 | 用户选定 "完整破坏性 cutover" |
| **D2** | PiLLMRunner **只替换 raw fetch → `packages/ai` `completeSimple()`**;`enableTools=true` 仍 stub(spec A1 保留为 follow-up) | B: 同时实现真 LLM tool-call;A1 也消; | 用户选定 "仅替换 raw fetch" |
| **D3** | TdaiCoreRuntime 17 method 表面按 spec §4.4 §4.5 一一对齐,id 前缀(l0_/l1_/l2_/l3_)做 `memory_list/get/remove` 动态分发 | 17 个独立 method,无动态分发 | 2026-06-16 spec §4.4 锁定 |
| **D4** | CLI 子命令名按 spec §4.5(去 pool1-* / pool2-* / pool1-stats / persona-set;新增 list-recent;合 graph-build/build-l2) | 保留 v1 子命令名 | 2026-06-16 spec §4.5 锁定 |
| **D5** | 删除 v1 全部 v1-only 死代码(`LocalMemoryRuntime` / `LocalMemoryStore` / `DefaultPiHostAdapter` / `core/runtime-factory.ts` / `tools/definitions.ts` v1 表面 / `tools/tdai-definitions.ts` / `cli/index.ts` v1 子命令 / 对应 v1 test) | 保留 v1 路径做 deprecation shim | D1 |
| **D6** | `core/session-mapper.ts` 保留(round-2 R12 修复跨盘 fallback 必须保留);TdaiCore sessionKey 计算迁入 | 删 mapper,迁 inline | round-2 review 教训 |
| **D7** | `package.json` `pi.extensions` 入口从 `register.ts` 保持(路径不变,内容简化) | 改名 register-v2 | D5 + 避免下游 break |
| **D8** | `dataDir` 默认 `~/.pi/agent/memory`(保留 round-2 默认) | 改路径 | 2026-06-16 spec A4 |
| **D9** | `storeBackend: "sqlite"` 保留(spec A5 推迟 VDB 上传) | 上 VDB | 2026-06-16 spec A5 |
| **D10** | vitest coverage 排除 `src/tencent/**`(vendored 19k 行不进 coverage,与 Phase 1-3 一致) | 计入 | Phase 3 R3-7 |

## 1. 背景与动机

### 1.1 现状(2026-06-17 baseline)

工作区领先 main **26 commits**(2026-06-16 的 Phase 1-8):

- vendored TdaiCore 19k 行(`src/tencent/`,`@ts-nocheck` + VENDORED + biome/`check-ts-relative-imports` ignore)
- `PiHostAdapter`(92 行,`src/pi/host-adapter.ts`)+ `PiLLMRunner`(95 行,`src/pi/llm-runner.ts`,raw fetch 实现)+ `FakeLLMRunnerFactory`(39 行)
- `toTdaiConfig()`(`src/config.ts`)env → `MemoryTdaiConfig` 翻译
- `TdaiCoreRuntime`(135 行,`src/runtime/tdai-core-runtime.ts`)7 个方法:`initialize / destroy / captureTurn / recall / search / listL0 / verify`
- 5 个 `memory_tdai_*` tools(`src/tools/tdai-definitions.ts`,209 行)**additive 演示**
- **v1 22 tool**(`src/tools/definitions.ts`,301 行)**仍是 extension 的 active 路径**
- **v1 20 CLI**(`src/cli/index.ts`,209 行)**仍直接 `new LocalMemoryRuntime`**
- **v1 真运行时** `LocalMemoryRuntime`(312 行)+ `LocalMemoryStore`(158 行)+ `DefaultPiHostAdapter`(125 行)+ `core/runtime-factory.ts`(20 行)
- 双 runtime 桥接:`src/extension/register.ts` 297 行,`before_agent_start` 先 TdaiCore recall → fallback `LocalMemoryRuntime.keyword recall`;`agent_end` 双写;`session_shutdown` 双 destroy
- 测试 **73/73 pass** · coverage 90.81% / 82.01% / 96.19% / 90.81%

**关键问题**(导致现在必须切):

1. v1 22 tool 名字 + schema 与 TdaiCore 真实能力错位(`memory_pool1_*` / `memory_pool2_*` / `memory_persona_*` 是历史命名,跟 L0/L1/L2/L3 显式语义不一致)
2. `LocalMemoryRuntime` 没有 L1 抽取(无 LLM 调用)、没有 L2 scene 块、没有 L3 persona 同步;只是文本相似度匹配
3. `search` 是字符串匹配,**没有向量召回**(spec §3.3 表要求 `tdaiCore.recall(...)` 走 embedding)
4. `memory_pool2_graph_build` 是从 L1 列表拼字符串,不是真 L2 pipeline
5. PiLLMRunner raw fetch 不复用 `packages/ai` 的 provider / model registry / auth

### 1.2 为什么必须现在切

- **D1 已选完整破坏性 cutover** —— 不留 deprecation shim,单 PR 收口
- spec 2026-06-16 §4.4 §4.5 锁定的 17 tool 名 + 17 CLI 是 2026-06-15 spec §3.1 决策记录 3 "记忆系统**完全换底**"的具像
- 当前 v1 22 tool + v1 20 CLI 是历史包袱,留着只会让 chat-ui / desktop 持续面对"两套 tool 名"

### 1.3 为什么不重新设计

- 17 tool 表已锁定(spec §4.4),只是落地
- TdaiCore 公共 API 已通过 Phase 4-8 集成测试,7 个 method 跑通
- packages/ai 已被 packages/coding-agent 的多个 test 用(completeSimpleMock 模式),PiLLMRunner 切过去是工程化收口,不是设计新东西

## 2. 目标 / 非目标

### 2.1 目标(In-scope)

1. **`tools/definitions.ts` 重写为 17 tool 表面**(spec §4.4 表)
2. **`tdai-definitions.ts` 整体删除**(5 个 `memory_tdai_*` 整合进 17 tool)
3. **`extension/register.ts` 简化为单 runtime 桥接**:只走 TdaiCoreRuntime;删双 runtime 双写
4. **`cli/index.ts` 重写为 17 subcommand**(spec §4.5 表)
5. **`runtime/tdai-core-runtime.ts` 扩展至 17 method 表面**(补 10 个新方法)
6. **`pi/llm-runner.ts` 改用 `packages/ai` `completeSimple()`**,删 raw fetch
7. **删除 v1 死代码**:
   - `src/core/local-runtime.ts` (312 行)
   - `src/core/local-store.ts` (158 行)
   - `src/core/pi-host-adapter.ts` (125 行)
   - `src/core/runtime-factory.ts` (20 行)
   - `src/tools/tdai-definitions.ts` (209 行)
   - `test/local-runtime.test.ts`
   - `test/local-store.test.ts`
   - `test/pi-host-adapter-legacy.test.ts`
   - `test/config-runtime.test.ts` 中只测 v1 backend 路径的 case
8. **`src/index.ts` 简化 re-export**:删 v1 专用 export
9. **`src/types.ts` 简化**:删 v1 `LocalMemoryStore` / `LocalMemoryRuntimeContext` 引用;`MemoryLayer` 改用 TdaiCore 的 L0/L1/L2/L3 命名
10. **PiLLMRunner 单元测试**(使用 `vi.mock` 替换 `completeSimple`)+ 17 tool 集成测试 + TdaiCoreRuntime 17 method 集成测试
11. **CHANGELOG** ## [Unreleased] 增 `### Breaking Changes` 列 §3 的 API 变更
12. **`docs/handoff/2026-06-16-memory-runtime.md` 重写** + **新增 `docs/d-reports/2026-06-17-memory-runtime-review.html` Round 5** + **更新 `docs/implementation-notes.html` 增 Phase 9-10 记录**
13. **CLAUDE.md / README 同步**

### 2.2 非目标(Out-of-scope,本 spec 不做)

- **真 `PiLLMRunner.enableTools=true` 实现**(spec A1) —— 仍 stub,留 follow-up release
- **真腾讯云 VDB 上传**(`storeBackend: "tencent-vdb"`,spec A5)
- **`session-extract` skill 重写**(2026-06-15 spec §3.3.D)
- **packages/chat-ui / desktop / coding-agent IPC 适配** —— 在 spec 范围外,仅通过 CHANGELOG Breaking Changes 通知
- **改 vendored `src/tencent/`** —— DO NOT EDIT 契约;若需上游 API 调整,走 `src/pi/` adapter
- **真 OpenClaw adapter / hermes-plugin / scripts** —— spec 2026-06-16 §2.2 已排除
- **修改 `packages/ai` 公共 API** —— `getModel` / `completeSimple` 签名与 spec §4.2 一致,不二次开发

## 3. Breaking Changes(对下游)

| 范围 | 旧 API | 新 API | 影响面 |
|------|--------|--------|--------|
| Pi extension 注册的 tool | `memory_pool1_import` / `memory_pool1_import_text` / `memory_pool1_watch` / `memory_pool1_list` / `memory_pool1_get` / `memory_pool1_rm` / `memory_pool1_stats` | `memory_import_file` / `memory_import_text` / `memory_list_l0` / `memory_get_l0` / `memory_remove_l0` | chat-ui 调用方(范围外) |
| Pi extension 注册的 tool | `memory_pool2_remember` / `memory_pool2_list` / `memory_pool2_get` / `memory_pool2_rm` / `memory_pool2_graph_build` / `memory_pool2_graph_query` / `memory_pool2_graph_status` | `memory_remember`(合并) / `memory_list_l1` / `memory_get_l1` / `memory_remove_l1` / `memory_build_l2` / `memory_search_l2` / `memory_status_l2` | chat-ui 调用方 |
| Pi extension 注册的 tool | `memory_persona_get` / `memory_persona_set` | `memory_get_persona` / `memory_user_fact` | chat-ui 调用方 |
| Pi extension 注册的 tool | `memory_recent` | `memory_list_recent` | chat-ui 调用方 |
| Pi extension 注册的 tool | `memory_verify`(已存在) | `memory_verify`(保留) | 无变化 |
| `boostme-memory` CLI | `pool1-import` / `pool1-import-text` / `pool1-watch` / `pool1-list` / `pool1-get` / `pool1-rm` / `pool1-stats` / `pool2-remember` / `pool2-list` / `pool2-get` / `pool2-rm` / `persona-set` | `import` / `import-text` / `list` / `get` / `rm` / `stats` / `user-fact` / `build-l2` / `search-l2` / `status-l2` / `list-recent` / `get-persona` | 终端用户 / 文档 |
| `boostme-memory` CLI | `graph-build` / `graph-query` / `graph-status` | `build-l2` / `search-l2` / `status-l2` | 终端用户 |
| `boostme-memory` CLI | `tdai-verify` | `verify`(同一实装,删旧名,只留 `verify`) | smoke 脚本 |
| `@earendil-works/pi-memory` 公共 export | `LocalMemoryRuntime` / `DefaultPiHostAdapter` / `DefaultMemoryRuntimeFactory` | 删;只保留 `TdaiCoreRuntime` / `PiHostAdapter` / `PiLLMRunner` / `FakeLLMRunner` / `toTdaiConfig` / `loadMemoryConfig` | 任何 import 这些符号的下游 |

## 4. 架构终态

### 4.1 目录(终态)

```
packages/memory/src/
├── pi/
│   ├── host-adapter.ts          (保留; 92 行)
│   ├── llm-runner.ts            ★ 重写 (用 packages/ai)
│   └── fake-llm-runner.ts       (保留; 39 行)
├── runtime/
│   └── tdai-core-runtime.ts     ★ 扩展 (7 method → 17 method)
├── tools/
│   ├── definitions.ts           ★ 重写 (17 tool 表面)
│   └── tdai-definitions.ts      ✗ 删除
├── extension/
│   └── register.ts              ★ 简化 (单 runtime 桥接)
├── cli/
│   └── index.ts                 ★ 重写 (17 subcommand)
├── core/
│   ├── local-runtime.ts         ✗ 删除
│   ├── local-store.ts           ✗ 删除
│   ├── pi-host-adapter.ts       ✗ 删除 (被 src/pi/host-adapter.ts 替代)
│   ├── runtime-factory.ts       ✗ 删除
│   └── session-mapper.ts        ✓ 保留 (TdaiCore sessionKey 计算)
├── config.ts                    ✓ 保留 (toTdaiConfig)
├── types.ts                     ★ 简化 (删 v1 引用)
├── errors.ts                    ✓ 保留
├── hash.ts                      ✓ 保留
├── id.ts                        ✓ 保留
├── index.ts                     ★ 简化 re-export
└── tencent/                     (不动, 19k 行 vendored)
```

### 4.2 数据流

#### 4.2.1 Recall(`before_agent_start` → 注入上下文)

```
Pi agent loop
  └─→ extension/register.ts: before_agent_start(event, ctx)
        └─→ tdaiRuntime.recall({userText, sessionKey})
              └─→ tdaiCore.handleBeforeRecall(userText, sessionKey)
                    └─→ performAutoRecall(...) (vendored hooks/auto-recall.ts)
                          └─→ vectorStore.search(queryEmbedding, {layers, limit})
                          └─→ embeddingService.embed(query)  (走 packages/ai 如可用)
        ← RecallResult { prependedContext, systemContext }
        ← ctx.systemPrompt = ...
        (无 fallback; TdaiCore unavailable 直接走空 context, agent 继续)
```

#### 4.2.2 Capture(`agent_end` → L0 + 触发 L1 抽取)

```
Pi agent loop
  └─→ extension/register.ts: agent_end(event, ctx)
        └─→ tdaiRuntime.captureTurn(turn)
              └─→ tdaiCore.handleTurnCommitted({messages, sessionKey, ...})
                    └─→ performAutoCapture(...)
                          ├─→ l0Recorder.append(messages)  // 写 L0 JSONL
                          └─→ scheduler.enqueue(sessionKey)  // 异步 L1/L2/L3 抽取
                                └─→ L1 runner → PiLLMRunner.run()  (走 packages/ai completeSimple)
                                └─→ L2 runner (scene aggregation)
                                └─→ L3 runner (persona sync)
```

#### 4.2.3 Tool call(LLM 调 17 tool 之一)

```
Pi agent loop
  └─→ tool runner invokes tool({name, params})
        └─→ tools/definitions.ts: tool handler (经过 Value.Check)
              └─→ tdaiRuntime.<对应 method>(params)
                    ├─ memory_search             → tdaiCore.searchMemories({query, scope, limit})
                    ├─ memory_search_conversations → tdaiCore.searchConversations({query, limit, sessionKey?})
                    ├─ memory_remember            → tdaiCore.handleTurnCommitted(合成 turn) → L1 抽取
                    ├─ memory_user_fact           → tdaiCore.upsertPersonaFact({content, scope: 'user'})
                    ├─ memory_skill_crystallize   → hostAdapter.writeSkill + L2 marker
                    ├─ memory_import_file         → workspace-bound check + tdaiCore.captureL0FromFile
                    ├─ memory_import_text         → tdaiCore.captureL0({content, metadata})
                    ├─ memory_list_l0/get_l0/remove_l0 → tdaiCore.listL0/getL0/removeL0
                    ├─ memory_list_l1/get_l1/remove_l1 → tdaiCore.listL1/getL1/removeL1
                    ├─ memory_build_l2            → tdaiCore.runL2Pipeline({sessionKey})
                    ├─ memory_search_l2           → tdaiCore.searchL2({query, limit})
                    ├─ memory_status_l2           → tdaiCore.l2Status()
                    ├─ memory_list_recent         → tdaiCore.searchConversations({query: '', limit, sessionKey?})
                    ├─ memory_list                → 按 layer 分发到 L0/L1/L2/L3
                    ├─ memory_get                 → 按 id 前缀 (l0_/l1_/l2_/l3_) 分发
                    ├─ memory_remove              → 同上
                    ├─ memory_stats               → tdaiCore.stats()
                    ├─ memory_get_persona         → tdaiCore.listL3({scope: 'user'})
                    └─ memory_verify              → tdaiCore.verify()
```

### 4.3 PiLLMRunner 切到 packages/ai(草案)

```ts
// src/pi/llm-runner.ts (NEW)
import { getModel, completeSimple, type Model } from "@earendil-works/pi-ai";
import type {
  LLMRunner, LLMRunParams, LLMRunnerFactory, LLMRunnerCreateOptions,
} from "../tencent/core/types.ts";

export interface PiLLMRunnerOptions {
  provider: string;     // "anthropic" | "openai" | "google" | ...
  modelId: string;      // "claude-sonnet-4-5" | "gpt-4o-mini" | ...
  apiKey?: string;
  enableTools: boolean;
  maxTokens?: number;
  timeoutMs?: number;
}

export class PiLLMRunner implements LLMRunner {
  private readonly opts: PiLLMRunnerOptions;
  constructor(opts: PiLLMRunnerOptions) { this.opts = opts; }

  async run(params: LLMRunParams): Promise<string> {
    if (this.opts.enableTools) {
      console.warn(`[memory] PiLLMRunner.enableTools=true not implemented; returning empty for taskId=${params.taskId}`);
      return "";
    }
    const model = getModel(this.opts.provider as never, this.opts.modelId as never) as Model<never>;
    const context = {
      ...(params.systemPrompt ? { system: params.systemPrompt } : {}),
      messages: [{ role: "user" as const, content: params.prompt, timestamp: Date.now() }],
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? this.opts.timeoutMs ?? 120000);
    try {
      const result = await completeSimple(model, context, {
        ...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
        ...(this.opts.maxTokens ? { maxTokens: this.opts.maxTokens } : {}),
        signal: controller.signal,
      });
      return result.content
        .filter((c) => c.type === "text" && typeof c.text === "string")
        .map((c) => (c as { text: string }).text)
        .join("\n");
    } finally {
      clearTimeout(timer);
    }
  }
}

export class PiLLMRunnerFactory implements LLMRunnerFactory {
  constructor(private readonly opts: Omit<PiLLMRunnerOptions, "enableTools">) {}
  createRunner(o?: LLMRunnerCreateOptions): LLMRunner {
    return new PiLLMRunner({ ...this.opts, enableTools: o?.enableTools ?? false });
  }
}
```

**Env mapping**(写回 `src/config.ts`):

| Boost-me env | 用途 |
|--------------|------|
| `BOOSTME_MEMORY_LLM_PROVIDER` | `getModel(provider, modelId)` 的 provider(必填;默认 `openai`) |
| `BOOSTME_MEMORY_LLM_MODEL` | `modelId`(必填;默认 `gpt-4o-mini`) |
| `BOOSTME_MEMORY_LLM_API_KEY` | 显式 apiKey;不传则 `packages/ai` 走 `getEnvApiKey(provider)` |
| `BOOSTME_MEMORY_LLM_BASE_URL` | 不直接用(`packages/ai` 走 provider 内置 endpoint);保留为占位 |
| `BOOSTME_MEMORY_LLM_MAX_TOKENS` | 默认 2048 |
| `BOOSTME_MEMORY_LLM_TIMEOUT_MS` | 默认 120000 |

### 4.4 TdaiCoreRuntime 17 method(终态)

```ts
class TdaiCoreRuntime {
  // 基础
  async initialize(): Promise<void>
  async destroy(): Promise<void>
  async verify(): Promise<MemoryVerifyResult>

  // Capture / Recall
  async captureTurn(turn: MemoryCaptureTurn): Promise<MemoryCaptureResult>
  async recall(params: { userText: string; sessionKey?: string }): Promise<MemoryRecallResult>

  // Search
  async search(params: MemorySearchParams): Promise<MemorySearchResult>
  async searchConversations(params: { query: string; limit?: number; sessionKey?: string }): Promise<MemorySearchResult>
  async searchL2(params: { query: string; limit?: number }): Promise<MemorySearchResult>

  // L0
  async importText(content: string, metadata?: Record<string, string>): Promise<MemoryRecord>
  async importFile(filePath: string): Promise<MemoryRecord>     // workspace-bound + 1 MiB
  async listL0(limit?: number): Promise<MemoryRecord[]>
  async getL0(id: string): Promise<MemoryRecord | undefined>
  async removeL0(id: string): Promise<boolean>

  // L1
  async remember(content: string, tags?: string[]): Promise<MemoryRecord>     // 写 L1 atom
  async listL1(limit?: number): Promise<MemoryRecord[]>
  async getL1(id: string): Promise<MemoryRecord | undefined>
  async removeL1(id: string): Promise<boolean>

  // L2
  async buildL2(sessionKey?: string): Promise<{ status: string; sceneCount?: number }>
  async statusL2(): Promise<{ count: number; lastBuiltAt?: number }>

  // L3
  async userFact(content: string, scope?: "user" | "agent"): Promise<MemoryRecord>
  async getPersona(): Promise<MemoryRecord[]>

  // 杂
  async writeSkill(name: string, content: string): Promise<{ name: string; path: string }>
  async listRecent(limit?: number): Promise<MemoryRecord[]>
  async list(layer?: MemoryLayer, limit?: number): Promise<MemoryRecord[]>
  async get(id: string): Promise<MemoryRecord | undefined>      // id 前缀分发
  async remove(id: string): Promise<boolean>                    // id 前缀分发
  async stats(): Promise<Record<MemoryLayer, number>>
}
```

**id 前缀分发**(D3):`memory_get` / `memory_remove` 按 id 前缀 `l0_/l1_/l2_/l3_/raw_/kn_` 路由到对应 layer handler;旧 v1 命名前缀(`raw_/kn_`) 仍兼容(spec §4.4 显式接受)。

## 5. 实施 phase(给 writing-plans 用)

每个 phase 是独立可验证的 commit。每 phase 完成后跑 `npm run check`(必跑)+ `cd packages/memory && npx vitest --run --coverage`(必跑)。

| Phase | 内容 | 验证 | 涉及 commit 类型 |
|-------|------|------|----------------|
| **0** | 写 `test/tdai-core-runtime.test.ts` 增 10 个新 method 的 failing test(`listL0 / getL0 / removeL0 / listL1 / getL1 / removeL1 / buildL2 / searchL2 / statusL2 / listRecent / getPersona / remember / userFact / writeSkill / importFile / importText / stats / list / get / remove`) | RED | test |
| **1** | 扩展 `tdai-core-runtime.ts` 补全 17 method 表面 | GREEN,coverage ≥ 80% | feat |
| **2** | 改 `pi/llm-runner.ts` 走 `packages/ai` `completeSimple()`;fake 不动;加 `test/pi-llm-runner.test.ts` 用 `vi.mock` 替换 completeSimple | GREEN | feat |
| **3** | 重写 `tools/definitions.ts` 为 17 tool 表面;删 `tools/tdai-definitions.ts`;`tools/definitions.ts` 注册函数仍叫 `registerMemoryTools` | GREEN | feat + chore(del) |
| **4** | 简化 `extension/register.ts`:删双 runtime 桥接,只走 TdaiCoreRuntime;`LocalMemoryRuntime` / `DefaultPiHostAdapter` / `DefaultMemoryRuntimeFactory` 引用全删;`lastPrompt` 保留(round-2 修复) | GREEN | refactor |
| **5** | 重写 `cli/index.ts` 为 17 subcommand(spec §4.5);旧 `tdai-verify` 删名,合并入 `verify` subcommand(同样调 TdaiCoreRuntime.verify) | smoke 跑得动 | feat |
| **6** | 删 v1 死代码: `core/local-runtime.ts` / `core/local-store.ts` / `core/pi-host-adapter.ts` / `core/runtime-factory.ts` / `test/local-runtime.test.ts` / `test/local-store.test.ts` / `test/pi-host-adapter-legacy.test.ts` / `test/config-runtime.test.ts` 中只测 v1 backend 路径的 case | tsc + tests 干净 | chore(del) |
| **7** | 简化 `src/index.ts` re-export;简化 `src/types.ts`(删 v1 引用);`core/session-mapper.ts` 仍保留 | GREEN | refactor |
| **8** | 文档同步:`CHANGELOG.md` ## [Unreleased] 增 `### Breaking Changes`;`README.md` 重写 17 tool 列表 + 17 CLI 表;`CLAUDE.md` Memory Package Notes 重写;`docs/handoff/2026-06-16-memory-runtime.md` 重写;`docs/implementation-notes.html` 增 Phase 9-10 记录 | docs 干净 | docs |
| **9** | 第 5 轮 subagent review(Round 5);修 HIGH/MEDIUM;`docs/d-reports/2026-06-17-memory-runtime-review.html` 新建 + Round 5 表 | tsc + tests + coverage ≥ 80% | docs + fix |

**总 commit 预计** 10-15 个(Phase 0-9)。每 phase 内部可再拆细,但每 commit 都可独立跑 `npm run check` + `npx vitest --run`。

### 5.1 TDD 纪律

- Phase 0 必须 RED(测试 import 路径不存在)
- Phase 1 写完立刻跑 vitest 看 GREEN
- Phase 3-6 每步都先跑 vitest 看现状(可能 RED),再改实现,再 GREEN
- Phase 6(删 v1)前必须确认 Phase 0-5 全 GREEN,否则盲删

### 5.2 Husky pre-commit 约束

- 项目 husky pre-commit 跑 `tsgo --noEmit`,意味着新文件 / 改 import 路径要保证 tsc 干净
- `npx vitest --run` 不在 pre-commit 范围内,但每个 commit 后手动跑

## 6. 测试策略

### 6.1 单元测试(必跑)

| 测试文件 | 覆盖 | 估计 case 数 |
|----------|------|------------|
| `test/tdai-core-runtime.test.ts` | 17 method 全部 happy + 关键 error path | 30+ |
| `test/pi-llm-runner.test.ts` | 真实 `completeSimple` 调用(用 `vi.mock` 替换);`enableTools=true` stub 返回空;超时;apiKey 缺省走 env | 8+ |
| `test/pi-llm-runner-fake.test.ts`(可选) | FakeLLMRunner 保留测试 | 3 |
| `test/tools-definitions.test.ts`(重写) | 17 tool 全部 happy + 关键 error path(workspace-bound, schema validation) | 36+ |
| `test/extension-register.test.ts`(重写) | `before_agent_start` 单 TdaiCore recall;`agent_end` 单 TdaiCore capture;`session_shutdown` 单 destroy | 10+ |
| `test/cli-commands.test.ts`(重写) | 17 subcommand 全部 happy path | 20+ |
| `test/session-mapper.test.ts` | Windows 跨盘 fallback 回归测试 | 5+ |

**总计 ≥ 100 测试** vs baseline 73。

### 6.2 集成测试

`test/tdai-core-runtime.test.ts` 覆盖:
- L0 capture → L1 抽取(用 `FakeLLMRunner` 注入固定 atom 字符串)
- L0 capture → L2 scene block 聚合
- L0 capture → L3 persona 同步
- recall(向量召回 mock → keyword embedding fallback)
- session end → pipeline flush
- `importFile` workspace-bound + 1 MiB 上限回归测试

### 6.3 不做的测试

- 真 LLM `completeSimple` 调用(测试用 `vi.mock` 替换)
- 真腾讯云 VDB 上传
- Pi extension 真实环境(只测 hook handler 单元)

## 7. 风险与回滚

| 风险 | 影响 | 缓解 |
|------|------|------|
| **TdaiCore 公共 API 实际签名与 spec 假设不一致** | Phase 0-1 红绿循环拉长 | Phase 0 先写探针测试,先 RED 暴露真实签名 |
| **PiLLMRunner 切到 packages/ai 后 `Context.messages` 形态不匹配** | Phase 2 红绿循环 | 沿用 `coding-agent/test/compaction-summary-reasoning.test.ts` 的 `vi.hoisted` 模式 mock 验证 |
| **17 tool 命名 / schema drift 让 chat-ui 同步成本大** | 下游用户被硬切 | CHANGELOG 显式列 §3 Breaking Changes;README 加 migration 表;`docs/handoff/2026-06-17-memory-runtime.md` 列出对照 |
| **单 PR 太大,review 漏问题** | bug 流入 main | Phase 9 强制 Round 5 subagent review;修 HIGH/MEDIUM |
| **删 v1 文件顺序错** | 编译失败 | Phase 6 在 Phase 0-5 全 GREEN 之后;`git rm` + `npm run check` 双重验证 |
| **push 仍阻塞(凭据)** | 与本 PR 无关 | 显式声明:D11 |

### 回滚策略

如果 Phase 1-5 出现不可修复的 TdaiCore 集成问题,**回滚点**为 Phase 0(基线 commit),最坏情况保留 Phase 1-8 状态。本 spec 不开 escape hatch —— D1 锁定破坏性 cutover。

## 8. 显式假设清单

- **A1**:`enableTools: true` 仍 stub 返回空字符串(spec A1 follow-up,本 spec 不实现)
- **A2**:PiLLMRunner 用 `packages/ai` 的 `getModel()` + `completeSimple()`(消除 spec A2 偏差)
- **A3**:17 tool 命名 / schema 完全对齐 spec §4.4(无中间名)
- **A4**:dataDir 默认 `~/.pi/agent/memory`(保留 round-2 默认)
- **A5**:`storeBackend: "sqlite"`(推迟 VDB 上传)
- **A6**:本 spec 完成后,`wt/memory-runtime` 领先 main 的 26 commit **不重做**,新 commit 在其上叠加
- **A7**:push 阻塞(凭据问题)**不阻塞**本 spec 完成判定;Phase 9 d-report 显式说明
- **A8**:`session-extract` skill **不重写**(2026-06-15 spec §3.3.D,本 spec 不在范围)
- **A9**:`packages/coding-agent` **不修改**(out-of-scope,下游用户自己同步)
- **A10**:`runLLM` placeholder 由 `PiLLMRunner.run()` 替换(spec §4.2 A8)
- **A11**:CHANGELOG ## [Unreleased] 显式列 `### Breaking Changes` 章节,列出 §3 表;README 加 migration 表

## 9. 决策记录完整(参考 D1-D10 + A1-A11)

- D1-D10:本 spec 顶部 §0
- A1-A11:本 spec §8

## 10. 后续(follow-up,不在本 spec)

- 真 `PiLLMRunner.enableTools=true` 实现(2026-06-16 spec A1)
- 真腾讯云 VDB 上传(2026-06-16 spec A5,`storeBackend: "tencent-vdb"`)
- `session-extract` skill 重写(2026-06-15 spec §3.3.D)
- packages/chat-ui / desktop / coding-agent IPC 适配
- 上游 0.3.6 → 0.3.7+ rebase 流程文档化(已存在 `src/tencent/README.md`,但要补 changelog 抓取脚本)
- 真 OpenClaw adapter 引入评估(如未来需要复用 OpenClaw 路径)
- L3 Persona 与 USER/SOUL.md 双向同步(spec 2026-06-15 §3.3 未做)
- `runLLM` 替换为 Pi model registry(本 spec 切到 `packages/ai` `getModel` 已部分覆盖)
