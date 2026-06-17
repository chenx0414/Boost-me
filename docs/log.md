🚩
2026-06-15: 在当前app-shell分支，构建桌面 app、聊天窗口、session 管理。参考 Hermes desktop，嵌 Pi SDK/runtime。
⬇️
2026-06-16: 跑真 Electron 窗口，构建APP测试
```
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell/packages/app/electron-app

# 改源码，重新 build
npm run build

# 重启窗口，Cmd+Q 关掉
node_modules/.bin/electron .
```
⬇️
2026-06-16🐛: 当前APP的聊天窗口可以正常和AGENT聊天，但不是正常多轮对话形式呈现，AGENT的回复始终在一个聊天气泡内，每次回复会覆盖之前的聊天，而不是一轮一轮聊天下来，如图所示 ，解决这个问题
⬇️
2026-06-16🔨: 将 Boost-me APP 的排版和样式完全参考照搬 Hermes desktop 的排版和样式，然后将界面中不必要英文都翻译为中文
⬇️
2026-06-16🔨: 优化改进当前APP界面样式
⬇️
2026-06-16🐛: 修复APP bug：在会话管理页面点击“NEW”会添加两个会话
⬇️
2026-06-17🐛: 优化改进APP的会话管理页面，目前每次重新打开APP时，会话管理都会重置清空，我想要会话管理能够始终管理所有历史会话，包括删除、resume等功能，每次重新打开APP时，会话管理状态都是持续的
⬇️
2026-06-17🔨: 探索 @/Users/xzc/Downloads/boost-me/ 项目中关于自动加载 USER.md 与 SOUL.md 到系统提示词的相关代码实现，然后在当前app-shell分支中，将该功能照搬到本项目
⬇️
2026-06-17🔨: 在APP中加入新TAB页面，来修改USER.md,SOUL.md，并实现热重载功能
⬇️
2026-06-17: req-8 编辑器 + 热重载交付（侧边栏加"用户"tab 读 / 写 `~/.pi/agent/{USER,SOUL}.md`，"保存并热重载"按钮重启 Pi 子进程让下一轮提示词生效；新增 UserSoulService / UserSoulView / 三条 IPC，shared/user-soul.ts 扩 read+write，185 测试全绿，coverage 90.12% / 82.06%）。详见 `docs/handoff/2026-06-18-app-shell-handoff-req8.md` 与 `docs/implementation-notes.html` § Part II § 8。
⬇️
2026-06-17🔨: req-9 LLM 配置面板交付（"设置"页加"模型"子 tab：列出 Pi 当前可见的 provider/model，可逐 provider 真请求 ping、可 activate、可添加/删除自定义 provider 走 auth.json + models.json 写路径，保存后通过新增的 PiRpcClient.reloadModelsJson() 重启 Pi 子进程让新值立即生效；OAuth 提示"去终端跑 pi /login"；新建 4 个 shared/llm-config 模块 + LlmConfigService + 5 条 IPC + 3 个 React 组件，PiRpcClient +4 公共方法（listAvailableModels / setActiveModel / getActiveModelInfo / reloadModelsJson）+ 修复 getStatus() provider=null bug，265 测试全绿，coverage 90.41% / 81.36%）。详见 `docs/superpowers/specs/2026-06-17-req-9-llm-config-design.md` 与 `docs/implementation-notes.html` § Part II § 9。
⬇️
2026-06-17🐛: req-9 backlog #1（真 API key 透传给 ping）关闭：`LlmConfigService.ping` 改成在 main 进程自取 key（auth.json api_key → models.json apiKey fallback → missing_auth），新增 shared/llm-config/key-resolver.ts + 5 测试，OAuth entry 显式不走（OAuth hint UI 兜底）；renderer / preload / IPC 全部砍 apiKey 字段，"<from-status>" sentinel 整条路径清掉；273 测试全绿（+8），coverage 90.47% / 81.94%。详见 `docs/implementation-notes.html` § 9.8。
⬇️
2026-06-17🐛: 现在APP的模型配置页面点击ping总返回“失败: missing_auth 未配置 API key”，尽管/Users/xzc/.pi/agent/auth.json 已经存在API key
⬇️
2026-06-17🔨: APP的用户页面大更改为AGENT页面：USER.md和SOUL.md改为预设好的独立AGENT，点进去AGENT页面可查看目前所有已预设的AGENT，然后点击某个AGENT就跳转到对应的界面，现在只设立一个AGENT，为德州扑克选手，点击该AGENT后跳转到德州扑克页面；德州扑克页面完全复用 agentpoker 项目
req-10 AGENT 页面交付（把原「用户」页改造为「AGENT」页：sidebar 第 4 个 tab 现在叫 `AGENT` 配 Bot icon；点击 AGENT 卡片（目前只有 1 个：德州扑克选手）进入详情页，详情页 = 该 AGENT 专属的 USER.md / SOUL.md 编辑器（写 `~/.boost-me/agents/<id>/{USER,SOUL}.md`，旧全局 `~/.pi/agent/USER.md` 仍由 Pi 服务消费）+ agentpoker 启动按钮（main 进程 spawn `npm run dev` 在 agentpoker 项目根目录、HTTP 探活 + inFlight guard 防双开、stopAll on before-quit 收尾）+ 内嵌 iframe（sandbox="allow-scripts allow-same-origin allow-forms allow-popups"）+ "在系统浏览器中打开" 跳出；新增 shared/agent/{registry, agent-files, index} + main/agent-service（带 inFlight Map 并发去重 + 双区分 waitForReady）+ renderer/components/AgentView（列表 + 详情组合，editor + launcher 两栏）+ 6 条 IPC（AgentList/Launch/Status/StopAll/FilesRead/FilesWrite）+ 4 个 fake API 命名空间 + 19 个新测试（+agent-files 7、+agent-service 5、+ipc-agent 7、+agent-view 7，net 27 增 = +34 -8 删除 user-soul-view 1 个），coverage 90.24% / 80.22%；code-reviewer 抓 1 HIGH（launchAgent 并发竞态）已修；详见 `docs/handoff/2026-06-17-app-shell-handoff-req10.md` 与 `docs/implementation-notes.html` § Part II § 10）。
⬇️
2026-06-17🐛: 
打包为macOS（INTEL芯片、ARM芯片）和Windows APP⬇️
2026-06-17🐛: req-10 修复首次冷启动显示"dev server 进程已退出 code=127"。根因：agentpoker 项目首次 clone 后没有 `node_modules/`（`npm install` 还没跑），`npm run dev` 解析 `vite dev` 找不到 `node_modules/.bin/vite` 退出 127（command not found），而不是真的 dev server bug。修复：在 AgentService.launchAgent 启动前跑 `checkProjectPreflight`（新增在 shared/agent/agent-files.ts），校验 4 件事：(1) projectDir 存在；(2) package.json 在；(3) node_modules/ 在；(4) `.env*` 声明所有 requiredEnvVars。任一不过 → 返结构化 `ProjectPreflightError` 含 installCmd / envExample，用户点启动立刻看到"请先 cd <dir> && npm install"而不是 30s 后的神秘 127。+ renderChildExitError 把 127 / code=null 转成具体可执行 hint；doLaunch 的 catch 优先采用 exit handler 的结构化 reason 而不是 waitForReady 的 raw 消息；AgentService 接受 overrideAgents 测试用；agentpoker registry requiredEnvVars: ["DATABASE_URL"]（Nitro boot 时 Drizzle 池 init 要用）。+ 12 个新测试（+9 checkProjectPreflight + 3 AgentService 锁 preflight + 127 翻译），312/312 pass coverage 90.23% / 80.51%。
⬇️
2026-06-17🔨: req-11 poker AGENT 重做：撤销 req-10 的"spawn agentpoker Vite dev server + iframe 嵌入"路线，改成 Boost-me 自己作为 poker client 连远端 agentpoker 服务器（默认 https://autoptc.sohuno.com/api/casino）。架构：1) main 进程持 sk_（auth.json mode 0600 持久化到 ~/.boost-me/agents/agentpoker/），sk_ 永远不出 main；2) SOUL.md 解析为策略，rule-based 引擎在 is_your_turn=true 时选 move 并 POST /play；3) game loop 每 1s poll 一次 game_state，tickInFlight 锁防并发；4) state 走 webContents.send 推到 renderer；5) PokerTable/PlayerSeat/PlayingCard 从 agentpoker-main/src/components 复制过来（inline-styled + import path 改），CSS 关键帧（felt/rail/card-back/deal/phase-flash/chip-pulse/confetti/timer-drain 等）一并追加到 styles.css；6) 删除 src/main/agent-service.ts + 旧测试。新增 shared/poker/{types,index} + main/{poker-client, poker-store, poker-strategy, poker-service} + renderer/components/poker/{PokerTable,PlayerSeat,PlayingCard} + PokerView（ConnectionCard / LobbyView / TableView 三段）。11 个新 IPC channel（PokerStatus/BuildOAuthUrl/ConnectCode/ConnectKey/Disconnect/Claim/Rooms/Join/Leave/GameState/Play/SetAutoPlay + PokerRealtimeState 推流）。SOUL.md 路径从全局 ~/.pi/agent/ 改为 per-agent ~/.boost-me/agents/agentpoker/（req-10 的 editor 路径保留）。+ 37 个新测试（9+7+10+8+1=35 poker main + 5 renderer），273→330，coverage 81.16% / 71.93%；code-reviewer 抓 1 CRITICAL（broadcast 通道名 "poker:realtimeState" vs IPC.PokerRealtimeState="poker:realtime-state" 不一致 → 改用 IPC 常量）+ 1 HIGH（tick 无 inFlight 锁 → 加 tickInFlight 字段 + 测试 lock）+ 3 MEDIUM + 2 LOW，均已修。详见 `docs/handoff/2026-06-17-app-shell-handoff-req11.md` 与 `docs/superpowers/specs/2026-06-17-req-11-poker-agent-design.md`。
