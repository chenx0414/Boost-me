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
2026-06-16: 当前APP的聊天窗口可以正常和AGENT聊天，但不是正常多轮对话形式呈现，AGENT的回复始终在一个聊天气泡内，每次回复会覆盖之前的聊天，而不是一轮一轮聊天下来，如图所示 ，解决这个问题
⬇️
2026-06-16: 将 Boost-me APP 的排版和样式完全参考照搬 Hermes desktop 的排版和样式，然后将界面中不必要英文都翻译为中文
⬇️
2026-06-16: 优化改进当前APP界面样式
⬇️
2026-06-16: 修复APP bug：在会话管理页面点击“NEW”会添加两个会话
⬇️
2026-06-17: 优化改进APP的会话管理页面，目前每次重新打开APP时，会话管理都会重置清空，我想要会话管理能够始终管理所有历史会话，包括删除、resume等功能，每次重新打开APP时，会话管理状态都是持续的
⬇️
2026-06-17: 探索 @/Users/xzc/Downloads/boost-me/ 项目中关于自动加载 USER.md 与 SOUL.md 到系统提示词的相关代码实现，然后在当前app-shell分支中，将该功能照搬到本项目
⬇️
2026-06-17: 在APP中加入新TAB页面，来修改USER.md,SOUL.md，并实现热重载功能
⬇️
2026-06-17: req-8 编辑器 + 热重载交付（侧边栏加"用户"tab 读 / 写 `~/.pi/agent/{USER,SOUL}.md`，"保存并热重载"按钮重启 Pi 子进程让下一轮提示词生效；新增 UserSoulService / UserSoulView / 三条 IPC，shared/user-soul.ts 扩 read+write，185 测试全绿，coverage 90.12% / 82.06%）。详见 `docs/handoff/2026-06-18-app-shell-handoff-req8.md` 与 `docs/implementation-notes.html` § Part II § 8。
⬇️
2026-06-17: req-9 LLM 配置面板交付（"设置"页加"模型"子 tab：列出 Pi 当前可见的 provider/model，可逐 provider 真请求 ping、可 activate、可添加/删除自定义 provider 走 auth.json + models.json 写路径，保存后通过新增的 PiRpcClient.reloadModelsJson() 重启 Pi 子进程让新值立即生效；OAuth 提示"去终端跑 pi /login"；新建 4 个 shared/llm-config 模块 + LlmConfigService + 5 条 IPC + 3 个 React 组件，PiRpcClient +4 公共方法（listAvailableModels / setActiveModel / getActiveModelInfo / reloadModelsJson）+ 修复 getStatus() provider=null bug，265 测试全绿，coverage 90.41% / 81.36%）。详见 `docs/superpowers/specs/2026-06-17-req-9-llm-config-design.md` 与 `docs/implementation-notes.html` § Part II § 9。
⬇️
2026-06-17: req-9 backlog #1（真 API key 透传给 ping）关闭：`LlmConfigService.ping` 改成在 main 进程自取 key（auth.json api_key → models.json apiKey fallback → missing_auth），新增 shared/llm-config/key-resolver.ts + 5 测试，OAuth entry 显式不走（OAuth hint UI 兜底）；renderer / preload / IPC 全部砍 apiKey 字段，"<from-status>" sentinel 整条路径清掉；273 测试全绿（+8），coverage 90.47% / 81.94%。详见 `docs/implementation-notes.html` § 9.8。


打包为macOS和Windows APP