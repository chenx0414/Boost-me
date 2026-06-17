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
2026-06-17: 照搬USER.md,SOUL.md功能
⬇️
2026-06-17: APP中加入新TAB页面来修改USER.md,SOUL.md
⬇️
2026-06-18: req-6 会话持久化交付（重启 app 不再清空 session 列表；冷启扫描 ~/.pi/agent/sessions 还原 metadata + history，openSession 改用 switch_session 恢复，deleteSession 调 trash 删文件并记录 tombstone 防止误复活），123 测试全绿，coverage 89.17%。详见 `docs/handoff/2026-06-18-app-shell-handoff.md`（req-6）与 `docs/implementation-notes.html` § Part II § 6。




打包为macOS和Windows APP