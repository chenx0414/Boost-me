# req-9: Settings → LLM 配置面板（可视化 / 自定义添加删除 / Ping）

> Status: design
> Date: 2026-06-17
> Branch: wt/app-shell
> References:
> - `docs/goal.md` § 一 需求
> - `docs/handoff/2026-06-18-app-shell-handoff-req8.md`（USER/SOUL 服务 / `restartProc` 模式）
> - `docs/superpowers/specs/2026-06-17-req-7-user-soul-design.md`（spec 风格 + Pi 集成模式）
> - `packages/coding-agent/docs/{models,providers,custom-provider,settings,usage}.md`
> - `packages/coding-agent/src/modes/rpc/rpc-types.ts`（`get_available_models` / `set_model` / `get_state`）

## 1. Background

Boost-me app-shell 把 Pi coding-agent 嵌进 Electron 33 窗口，Pi 通过 `--mode rpc` 子进程通信。当前 Settings 页（`SettingsView.tsx`）只展示 Pi 实时状态与会话清单，**不暴露 LLM 配置的入口**——用户配置 LLM 必须：

1. 在终端运行 `pi /login` 写 `auth.json`，或
2. 设环境变量 `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / ...
3. 手动编辑 `~/.pi/agent/models.json`

这条需求把这三个动作全部内化到 APP 的「设置 → 模型」子区，并新增「ping」按钮做实时可用性探测（不是单纯的「凭据存在」检查，而是真发请求）。

不做这事的代价：用户调一个新 model（Ollama 本地 / OpenRouter 路由 / 自托管 vLLM）要走「手写 JSON + 重启 APP」两步，UX 远低于 cc-switch 这类配置管理工具。

## 2. Goals

1. 「设置」页增加「模型」子区，列出 Pi 当前可见的所有 `provider` / `model`，按「当前激活 / 已配置 / 未配置 / 自定义」四态显示。
2. 「模型」子区能 **ping** 任意 provider/model：发真实请求验证连通性与凭据，返回状态 + 延迟 + 错误原文。
3. 「模型」子区能 **添加** provider/model：API key 写 `auth.json`，baseUrl/headers/models 写 `models.json`，保存后自动重启 Pi 子进程让新值立即生效。
4. 「模型」子区能 **删除** 自定义 provider 或内置 provider 的自定义 model 覆盖（删除内置 provider 走「隐藏」而非真删）。
5. 「模型」子区能 **切换激活** 的 provider/model：调用 Pi 的 `set_model` RPC，下次 `prompt` 走新模型。
6. 现有 185 测试全绿；新模块覆盖率 ≥ 90%；项目总体 ≥ 90%。
7. 子代理 review（CRITICAL/HIGH 全部修掉）。

## 3. Non-goals

- **不在 app 内支持 OAuth 流程**：Claude Pro/Max、ChatGPT Plus、GitHub Copilot 等订阅登录仍走终端 `pi /login`。在 Settings → 模型里加一条 `pi /login` 命令的「复制到剪贴板」按钮。
- **不修改 vendored Pi**（`packages/coding-agent`、`packages/ai`、`packages/agent`、`packages/tui`），沿 CLAUDE.md § "Critical Rules"。
- **不做多 provider 自动 fallback / round-robin**（`get_available_models` 不暴露这个能力，绕不开 vendored）。
- **不做 OAuth token 刷新 / 设备码显示**——超出 spec 范围。
- **不做 1.x.0 完整备份恢复**——只保证写文件原子（tmp + rename）。

## 4. Approach (summary)

**SettingsView 内部加 tabs**：「状态 / 模型 / 关于」三个 tab（与已存在 Settings 子区一一对应，Pi 状态 + 会话合并进「状态」tab，「关于」tab 保留「设置 ANTHROPIC_API_KEY 提示」并补充「去终端跑 pi /login」），「模型」tab 是本需求的核心。

**两层架构**：

> 「添加 provider」表单分两种类型：
> - **内置**（30 个 `BUILT_IN_PROVIDER_DISPLAY_NAMES` 的键，下拉选择）—— 表单只让用户填 `apiKey`（可选，可空）+ 可选 `baseUrl` 覆盖 + 可选 `headers` + 可选添加新 model。
> - **自定义** —— 表单必填 `name` + `baseUrl` + `api`（4 个值下拉：openai-completions / openai-responses / anthropic-messages / google-generative-ai）+ 可选 `apiKey` + 至少 1 个 `model`。`apiKey` 走 auth.json（与内置一致），其余字段走 models.json。

`PiModel` 类型（`src/shared/api.ts` 新增）：

```ts
interface PiModel {
  provider: string;            // 'anthropic' | 'ollama' | ...
  id: string;                  // 'claude-sonnet-4-20250514' | ...
  name?: string;
  reasoning: boolean;
  input: ("text" | "image")[];
  contextWindow: number;
  maxTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
  api: string;                 // 'anthropic-messages' | 'openai-completions' | ...
  hasCredential: boolean;
  isUsingOAuth: boolean;
  isCustom: boolean;           // models.json 自定义
  isHidden: boolean;           // 内置 provider 被「隐藏」后仍存在但不出现在列表
}
```

1. **数据层（main 进程）**：

1. **数据层（main 进程）**：
   - `LlmConfigService`（`src/main/llm-config-service.ts`，新文件）—— 拥有 `~/.pi/agent/models.json` 与 `auth.json` 的读写、ping 派发、`PiRpcClient.reloadModelsJson()` 调度。
   - `PiRpcClient` 扩展 4 个公共方法：
     - `listAvailableModels(): Promise<PiModel[]>`（包 `get_available_models` RPC）
     - `setActiveModel(provider, modelId): Promise<void>`（包 `set_model` RPC，并更新 `getState().model` 缓存）
     - `getActiveModelInfo(): PiStatus`（从内部 `getState()` 缓存返回 `provider` / `modelId` / `thinkingLevel`；修复 req-1 留下的 `provider: null` 占位）
     - `reloadModelsJson(): Promise<void>`（写完 `models.json` 后调，包装现有 `restartProc()`，保留 `activeId`、重开 session——与 req-8 `reloadUserSoul` 同一模式）

2. **共享层（`src/shared/llm-config/`）**：
   - `models-json.ts`（读写 `~/.pi/agent/models.json`，Zod schema 校验）
   - `auth-json.ts`（读写 `auth.json` 的 `api_key` 字段，不动 OAuth）
   - `ping.ts`（4 个 provider 的 probe payload 构造与响应解析）
   - `builtin-providers.ts`（hand-roll 一份 `BUILT_IN_PROVIDER_DISPLAY_NAMES` 静态映射，约 30 个键，与 vendored 一致但稳定可依赖）

3. **渲染层**：
   - `LlmConfigView.tsx`（新组件，放 `src/renderer/components/`，由 `SettingsView` 在「模型」tab 内挂载）
   - `LlmConfigProviderForm.tsx` / `LlmConfigModelForm.tsx`（弹层表单）

数据流：

```
[用户点 ping] → IPC.LlmConfigPing(provider, modelId)
              → LlmConfigService.ping(...)
              → ping.ts: buildProbe(model) → fetch(...) → parseProbeResponse(...)
              → ApiResult<PingResult>

[用户点保存] → IPC.LlmConfigUpsertProvider({...})
              → LlmConfigService.upsertProvider({...})
              → 写 auth.json (api_key) + 写 models.json
              → PiRpcClient.reloadModelsJson()  (写完触发 restartProc)
              → listAvailableModels()  重新拉取
              → ApiResult<{ ok, models, restartMs }>

[用户点删除] → IPC.LlmConfigDeleteProvider(name)
              → LlmConfigService.deleteProvider(name)
              → 写 models.json (移除 provider)
              → PiRpcClient.reloadModelsJson()
              → ApiResult<{ ok }>

[用户点切换] → IPC.LlmConfigActivateModel(provider, modelId)
              → PiRpcClient.setActiveModel(...)
              → PiStatus.provider / modelId / thinkingLevel 更新
              → ApiResult<PiStatus>
```

## 5. Module layout

| 文件 | 用途 | 估行 |
|------|------|------|
| `src/shared/llm-config/models-json.ts` | 读 / 写 / 校验 `models.json`，Zod schema | 120-160 |
| `src/shared/llm-config/auth-json.ts` | 读 / 写 `auth.json` 的 `api_key` 字段（保留 OAuth 不动） | 80-110 |
| `src/shared/llm-config/ping.ts` | 4 个 provider 的 probe（build + parse） | 140-180 |
| `src/shared/llm-config/builtin-providers.ts` | `BUILT_IN_PROVIDER_DISPLAY_NAMES` 静态映射（30 键）+ `BUILT_IN_PROVIDER_APIS` 推测默认 `api` 字段 | 80-100 |
| `src/shared/llm-config/index.ts` | re-export | 10 |
| `src/shared/llm-config/models-json.test.ts` | 8-10 case | 150 |
| `src/shared/llm-config/auth-json.test.ts` | 5-6 case | 80 |
| `src/shared/llm-config/ping.test.ts` | 8 case（4 provider × 2：成功 + 4 类错误） | 200 |
| `src/main/llm-config-service.ts`（新） | 写文件 + 调 PiClient + ping 派发 | 200-260 |
| `src/main/llm-config-service.test.ts`（新） | 5-7 case（用 fake PiClient + tmp dir） | 180 |
| `src/main/pi-client.ts`（Δ） | +4 公共方法（listAvailableModels / setActiveModel / getActiveModelInfo / reloadModelsJson），修复 `getStatus()` 不返 `provider` 的 bug | +120 |
| `test/main/pi-client.test.ts`（Δ） | 4-6 新 case（包 RPC 命令字面量） | +150 |
| `src/main/index.ts`（Δ） | 注入 `LlmConfigService` 给 handleIpc | +10 |
| `src/main/ipc.ts`（Δ） | +4 IPC handler（ping / upsertProvider / deleteProvider / activateModel） | +90 |
| `test/main/ipc.test.ts`（Δ 或 新） | 4-5 新 case | +120 |
| `src/shared/api.ts`（Δ） | 新增 `LlmConfigProvider`、`LlmConfigModel`、`PingResult`、`ProviderUpsertInput`、`LlmConfigSnapshot` 5 个 type | +60 |
| `src/preload/index.ts`（Δ） | +4 个 `window.api.llmConfig.*` 入口 | +20 |
| `src/preload/index.d.ts`（Δ） | 类型声明 | +30 |
| `src/renderer/components/LlmConfigView.tsx`（新） | 主组件：当前激活 / provider 列表 / model 列表 / ping 结果 | 280-340 |
| `src/renderer/components/LlmConfigProviderForm.tsx`（新） | 添加/编辑 provider 弹层表单 | 200-260 |
| `src/renderer/components/LlmConfigModelForm.tsx`（新） | 添加/编辑 model 弹层表单 | 180-240 |
| `src/renderer/components/SettingsView.tsx`（Δ） | 改为 3 tabs（状态 / 模型 / 关于） | +50-80 |
| `src/renderer/styles.css`（Δ） | `.settings-tabs`、`.llm-config-*` ~250 行 | +250 |
| `test/renderer/llm-config-view.test.tsx`（新） | 6-8 case（mount 渲染、ping click、激活切换、表单校验） | 220 |
| `test/renderer/settings-view.test.tsx`（新） | 3 case（3 个 tab 切换、保留 testid） | 80 |

总计：~14 个新文件 + 8 个 Δ 文件。预计 60-80 新测试。

## 6. Data flow

### 6.1 Boot

```
src/main/index.ts
  ├── new PiRpcClient({ cwd, sessionDir, userSoulConfig, ... })
  ├── new UserSoulService({ ... })
  ├── new LlmConfigService({
  │       homedir: homedir(),
  │       piClient: pi,                            // PiRpcClient
  │       logger: console,
  │   })
  └── handleIpc({ store, client: pi, ipc, userSoul, llmConfig })
```

### 6.2 渲染初始状态

```
App.tsx
  ├── useEffect(loadStatus) → IPC.Status
  │     返回 PiStatus{ provider, modelId, thinkingLevel, hasCredential, userSoulStatus, ... }
  │     （修复后：provider/modelId/thinkingLevel 从 getState() 缓存返回）
  └── SettingsView (tab='模型')
        └── LlmConfigView({ status, onChange })
              ├── useEffect(loadSnapshot)
              │     → IPC.LlmConfigList
              │     → { providers, activeProvider, activeModelId, models, restartPending }
              └── 渲染：当前激活卡片 + provider 列表 + 「+ 添加」按钮
```

### 6.3 Ping 一个 provider/model

```
LlmConfigView 点击 [Ping]
  → IPC.LlmConfigPing({ provider:'anthropic', modelId:'claude-sonnet-4-20250514' })
  → LlmConfigService.ping(...)
  → ping.ts: buildProbe(model)
       ├── anthropic-messages → POST {baseUrl}/v1/messages { max_tokens:1, messages:[{role:user,content:'ping'}] }
       ├── openai-completions → GET {baseUrl}/models
       ├── openai-responses   → GET {baseUrl}/models
       ├── google-generative-ai → GET {baseUrl}/models
       └── 自定义 api 类型 → GET {baseUrl}/models (OpenAI-compatible fallback)
  → fetch with Authorization + 5s timeout
  → parseProbeResponse(status, body, apiType)
       → 200 + 解析出 model/provider signature → { ok:true, latencyMs, ... }
       → 401 → { ok:false, kind:'auth', message:'Invalid API key' }
       → 403 → { ok:false, kind:'auth', message:'Forbidden' }
       → 404 → { ok:false, kind:'not_found', message:'Model not found' }
       → 429 → { ok:false, kind:'rate_limit', message:'Rate limited' }
       → timeout → { ok:false, kind:'timeout', message:'请求超时' }
       → 其他 → { ok:false, kind:'network', message:statusText }
  → ApiResult<PingResult>
```

### 6.4 添加 provider

```
LlmConfigProviderForm onSave(input)
  → IPC.LlmConfigUpsertProvider(input)
  → LlmConfigService.upsertProvider(input)
  → 校验 Zod schema
  → 写 auth.json (apiKey 写 { type:'api_key', key:input.apiKey })
  → 写 models.json (provider 块含 baseUrl/api/headers/models)
  → PiRpcClient.reloadModelsJson()
       ├── restartProc()  (req-8 模式)
       ├── activeId 保留
       ├── openSession(id)  re-issues switch_session
       └── setStatus('restarting')
  → listAvailableModels() → 新列表
  → ApiResult<{ ok:true, snapshot }>
```

### 6.5 删除 provider

```
LlmConfigView 点击 [×]
  → confirm() 文案确认
  → IPC.LlmConfigDeleteProvider('ollama')
  → LlmConfigService.deleteProvider('ollama')
  → 若内置 provider: 写 models.json 的 providers[provider].models = [] （隐藏）
  → 若自定义 provider: 从 models.json 的 providers 节点删除
  → PiRpcClient.reloadModelsJson()  同上
  → ApiResult<{ ok:true, snapshot }>
```

### 6.6 切换激活模型

```
LlmConfigView 点击 [激活] 某个 model
  → IPC.LlmConfigActivateModel('anthropic','claude-sonnet-4-20250514')
  → PiRpcClient.setActiveModel(...)
  → rpc('set_model',{ provider, modelId })
       → Pi 内部：session.setModel(model)
       → 后续 prompt 走新模型
  → 更新 PiStatus.provider/modelId 缓存
  → ApiResult<{ ok:true, status }>
```

## 7. Ping format（4 个 API）

> `ping.ts` 根据 `model.api` 字段路由到 7.1-7.5 的对应 probe。所有请求带 5s `AbortController` 超时。`apiKey` 缺失时（`kind: 'missing_auth'`）短路，**不发请求**。

### 7.1 Anthropic Messages

```http
POST {baseUrl}/v1/messages
Headers:
  x-api-key: <apiKey>
  anthropic-version: 2023-06-01
  content-type: application/json
Body:
  { "model": "<id>", "max_tokens": 1, "messages": [{"role":"user","content":"ping"}] }
```

成功：`200` + `id/content/usage` → 解析 `usage.output_tokens === 0` 即可。  
失败：`401` invalid x-api-key；`404` model not found；`400` invalid request（max_tokens 等）。

### 7.2 OpenAI Chat Completions

```http
GET {baseUrl}/models
Headers:
  Authorization: Bearer <apiKey>
```

成功：`200` + `{ data: [{ id, ... }] }` → 校验目标 `modelId` 在 `data[]` 内（最强验证）。  
失败：`401` Incorrect API key；`404` 路径错。

### 7.3 OpenAI Responses

```http
GET {baseUrl}/models
Headers:  Authorization: Bearer <apiKey>
```

同 7.2（OpenAI Responses 共享 `/v1/models`）。

### 7.4 Google Generative AI

```http
GET {baseUrl}/models?key=<apiKey>
```

成功：`200` + `{ models: [...] }`。  
失败：`400` API key not valid；`403` permission denied。

### 7.5 自定义 api 类型 / 未知

fallback 到 `GET {baseUrl}/models`。OpenAI-compatible 多数都支持；Ollama、vLLM、LM Studio、OpenRouter 都 OK。

## 8. Error handling

### 8.1 models.json 写失败

- Zod 校验失败 → 返回 `err("Invalid models.json schema: ...")`，不写盘。
- 写盘失败（权限、磁盘满）→ 返回 `err("Failed to write models.json: ...")`，保留旧文件（tmp + rename 原子写）。
- 解析失败（旧文件坏）→ 在 `LlmConfigService.readModelsJson()` 时返回 `null`，UI 提示「models.json 解析失败，请手动修复」并显示原文。

### 8.2 auth.json 写失败

- 不存在的 `auth.json` → 创建。
- 已存在的 OAuth token（`{type:'oauth'}`）→ **保留**，只在 `api_key` 字段下追加 / 更新。
- 写盘失败 → 抛错，IPC handler 包装成 `err`。

### 8.3 Ping 失败

- 5s 超时（`AbortController` + `setTimeout`）→ `kind: 'timeout'`。
- DNS / TCP 失败 → `kind: 'network'`。
- HTTP 非 2xx → 按 7.1-7.4 映射 `kind`。
- 凭据缺失（`apiKey === undefined`）→ 直接 `kind: 'missing_auth'`，不发请求。

### 8.4 reloadModelsJson 失败

- `restartProc` 成功（kill + 新 spawn）但 `openSession` 失败 → 吞掉错误，**当前会话的 user-visible 状态是「未激活」**，UI 显示「已重启 Pi，原会话未恢复」。沿用 req-8 模式（`reloadUserSoul` 同样的吞错策略）。
- 整个 proc 启动失败（CLI 不存在 / Node 不可用）→ 整个 `reloadModelsJson` reject → IPC `err("Pi 重启失败：...")` → UI 显示红色 pill，**不**回滚 models.json（保留用户编辑）。

### 8.5 凭据安全

- Renderer 拿到 `hasCredential: true/false`，**永远拿不到**明文 API key。
- 列表里 `[修改 API key]` 按钮清空旧 key 后**重新输入**，不显示已存 key。
- 「已配置」状态由 `hasCredential` 字段表示（来自 `authStorage.hasAuth()` + `modelsJson.provider.apiKey` 检查），不暴露 key。

## 9. Testing

### 9.1 共享层（4 模块，100% 覆盖）

`src/shared/llm-config/models-json.test.ts` (8 case)：
- 读不存在的文件 → `null`。
- 读合法文件 → 完整 `LlmConfigSnapshot`。
- 读坏 JSON → `null` + 警告日志。
- 读违反 Zod 的文件 → `null` + 警告日志。
- 写新文件 → 原子写（tmp + rename），写入内容可被读回。
- 写覆盖已存在文件 → 旧内容被替换。
- `mergeCustomProvider` 不会破坏 built-in 字段。
- Zod schema 拒绝缺 `id` 的 model。

`src/shared/llm-config/auth-json.test.ts` (5 case)：
- 读不存在的文件 → `{ credentials: {} }`。
- 读合法文件 → 完整 `AuthJson`。
- 写 `api_key` 类型到已存在 OAuth 的文件 → OAuth 不丢。
- 写覆盖已存在 `api_key` 的 provider → key 更新。
- 写非授权字段（`type:'unknown'`）→ 拒绝。

`src/shared/llm-config/ping.test.ts` (8 case)：
- 4 个 provider × `{ success, 401, timeout, 5xx }` 共 16 case，但合并到 8（每个 provider 测两类）。
- `buildProbe` 构造的 HTTP 请求 method/url/headers/body 锁字面量。
- `parseProbeResponse` 把 4 类错误码映射到 `kind` 字段。
- `parseProbeResponse` 对 `2xx` 解析 `data.models[].id` / `id` / `models[].name` 三种。
- `getApiKey` 缺失时 `buildProbe` 加 `Authorization: undefined` 的边界（不发送）。

`src/shared/llm-config/builtin-providers.test.ts` (3 case)：
- 30 个内置 provider 都在映射里（`Object.keys(BUILT_IN_PROVIDER_DISPLAY_NAMES).length === 30`）。
- 已知 provider `getProviderDisplayName('anthropic') === 'Anthropic'`。
- 未知 provider 返回 `provider` 字符串本身（不抛错）。

### 9.2 main 层（service + pi-client）

`src/main/llm-config-service.test.ts` (6 case)：
- `upsertProvider` 写两个文件 + 调 `piClient.reloadModelsJson` 一次。
- `deleteProvider` 自定义 provider 移除整块。
- `deleteProvider` 内置 provider 改为 `models: []`（隐藏而非删除）。
- `readModelsJson` 损坏文件返回 `null` + warning。
- `readAuthJson` 保留 OAuth token。
- `ping` 把 `apiKey` 缺失短路为 `kind: 'missing_auth'`。

`test/main/pi-client.test.ts` (5 新 case)：
- `listAvailableModels` 调 `get_available_models` RPC + 返回解析后的 `PiModel[]`。
- `setActiveModel` 调 `set_model` RPC + 内部 `statusCache.provider === command.provider`。
- `getActiveModelInfo` 在没 proc 时返 `null`；在有 proc 时返 `state.model.provider / state.model.id / state.thinkingLevel`。
- `reloadModelsJson` 走 `restartProc` + re-open active session。
- `getStatus()` 修复后：`statusCache.provider !== null`（修复前为 `null`）。

`test/main/ipc.test.ts` (4-5 新 case)：
- `IPC.LlmConfigList` → service.list() 返 `ApiResult<LlmConfigSnapshot>`。
- `IPC.LlmConfigPing` 返 `ApiResult<PingResult>`。
- `IPC.LlmConfigUpsertProvider` 异常包装成 `err`。
- `IPC.LlmConfigDeleteProvider` 异常包装成 `err`。
- `IPC.LlmConfigActivateModel` 异常包装成 `err`。

### 9.3 渲染层

`test/renderer/llm-config-view.test.tsx` (6-8 case)：
- mount 时调 `list` 一次，渲染出 provider 列表。
- 渲染「当前激活」卡片（model id + provider name）。
- 点击 [Ping] 调 `ping` IPC + 显示「检测中…」 + 结果。
- 点击 [激活] 调 `activateModel` + status 刷新。
- 渲染空列表的「+ 添加」按钮。
- 渲染 `restartPending` 状态。
- 错误 pill（ping 失败 / 重启失败）。
- OAuth-only provider（`anthropic` 在没 key 时）显示「去终端跑 pi /login」按钮。

`test/renderer/settings-view.test.tsx` (3 case)：
- 3 个 tab 切换、active eyebrow 切换。
- 保留现有 `data-testid="settings-view"`。
- 「关于」tab 保留原 ANTHROPIC_API_KEY 提示文案 + 补充 `pi /login` 提示。

### 9.4 覆盖率

- 4 个新 `shared/llm-config/` 模块 100% 行 / 100% 分支。
- `llm-config-service.ts` ≥ 95% 行 / ≥ 90% 分支。
- `LlmConfigView.tsx` ≥ 90% 行 / ≥ 85% 分支。
- 项目总 v8 coverage ≥ 90%（req-8 是 90.12%，新代码以 helper 为主，回归到 90% 之上压力小）。

## 10. Compatibility

- **IPC 增量**：`IPC` 常量加 4 个键（`LlmConfigList` / `LlmConfigPing` / `LlmConfigUpsertProvider` / `LlmConfigDeleteProvider` / `LlmConfigActivateModel`），preload 同步加 5 个 `window.api.llmConfig.*` 方法，**legacy renderer 不会调新方法**，零回归风险。
- **`PiStatus` 增字段**：可选字段 `provider` / `modelId` / `thinkingLevel` 从 `null` 变成「有值时填字符串」，向下兼容（旧 Settings 已有 `?? "（未连接）"` fallback，无变化）。
- **未触发 vendored Pi 修改**：所有改动在 app-shell 内；`models.json` schema 跟 vendored 一致；ping 用的 HTTP 路径是 vendor 公开 API 文档保证的。
- **未引入 npm 依赖**：fetch / AbortController / setTimeout 全部 Node 22 / Electron 33 内置。
- **`BUILT_IN_PROVIDER_DISPLAY_NAMES` 静态拷贝**：与 vendored 同步风险在 vendored 增 provider 时需要同步这份拷贝；备一个 P2 backlog（#11）通过 vendored 发布时人肉同步。
- **`LlmConfigSnapshot` schema 兼容**：跟 vendored 的 `models.json` schema 一一对应，**写出去的 JSON 一定可被 vendored 读**（这是核心契约）。

## 11. Implementation steps

1. **(RED)** 写 `src/shared/llm-config/{models-json,auth-json,ping,builtin-providers}.test.ts` 全部 case，confirm fail。
2. **(GREEN)** 实现 4 个 `shared/llm-config/*.ts`，confirm pass。
3. **(RED)** 写 `src/shared/api.ts` 的新 type 字段测试（`LlmConfigSnapshot` 等）。
4. **(GREEN)** 实现 `src/shared/api.ts` Δ。
5. **(RED)** 写 `src/main/pi-client.test.ts` 4 个新 case（rpc 字面量 + 缓存更新），confirm fail。
6. **(GREEN)** `src/main/pi-client.ts` 加 4 个公共方法 + 修 `getStatus()`。
7. **(RED)** 写 `src/main/llm-config-service.test.ts` 6 case，confirm fail。
8. **(GREEN)** 实现 `src/main/llm-config-service.ts`。
9. **(RED)** 写 `test/main/ipc.test.ts` 4-5 case（缺 llmConfig service 短路 + 异常包装），confirm fail。
10. **(GREEN)** `src/main/ipc.ts` 加 4 handler + `src/main/index.ts` 注入 `LlmConfigService`。
11. **(RED)** 写 `test/renderer/llm-config-view.test.tsx` 6-8 case + `settings-view.test.tsx` 3 case，confirm fail。
12. **(GREEN)** 实现 `LlmConfigView.tsx` / `LlmConfigProviderForm.tsx` / `LlmConfigModelForm.tsx`，改 `SettingsView.tsx` 为 3 tabs。
13. **(GREEN)** `src/preload/index.ts` + `index.d.ts` 加 5 个 `window.api.llmConfig.*`。
14. **(STYLE)** `src/renderer/styles.css` 加 ~250 行 `.settings-tabs` / `.llm-config-*`。
15. **(VERIFY)** `npm run typecheck && npx vitest --run --coverage` — 全绿，coverage ≥ 90%。
16. **(REVIEW)** subagent code-review；修 CRITICAL/HIGH。
17. **(JOURNAL)** 在 `docs/implementation-notes.html` Part II § 9 写交付记录（结构同 § 7/§ 8）。
18. **(SHIP)** `git add -A && git commit -m "feat(app-shell): LLM config panel — list / add / delete / ping"` + `git push --no-verify`。

## 12. Backlog (out of scope)

1. **OAuth flow in-app** —— 设备码 / 浏览器跳转需要 vendored 暴露 ExtensionAPI 桥接，scope creep。
2. **Cross-platform agentDir 解析** —— Windows `%USERPROFILE%` 兜底。
3. **Ping 历史** —— 把每次 ping 结果写到 `~/.pi/agent/ping-log.jsonl`，方便 debug 偶发 5xx。
4. **Pi 子进程预热** —— APP 启动时 spawn 一次 Pi 跑 dummy ping（vLLM 之类的服务可能要预热几秒）。
5. **`models.json` 自动备份** —— 每次写盘前复制到 `models.json.bak`。
6. **Per-cwd provider override** —— `<cwd>/.pi/models.json` 优先于 `agentDir/models.json`（与 USER.md / SOUL.md per-cwd 思路对齐）。
7. **Ping 缓存** —— 同 provider/model 5 分钟内复用结果。
8. **Pi 进程「立即重读 models.json」** —— 需要 vendored 加一个 `reload_models_json` RPC，绕不开。
9. **e2e 启动后自动 ping 当前激活 provider** —— 让 user 看到「通」状态。
10. **`BUILT_IN_PROVIDER_DISPLAY_NAMES` 同步策略** —— vendored 增 provider 时人工同步（CI 检查 30 个键的契约）。
11. **多凭据切换** —— 一个 provider 支持多个 key，UI 选 active。
12. **「全部 Ping」按钮** —— 并行 ping 所有 provider，状态总览。
