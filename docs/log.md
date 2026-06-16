🚩
2026-06-15: 在当前app-shell分支，构建桌面 app、聊天窗口、session 管理。参考 Hermes desktop，嵌 Pi SDK/runtime。
⬇️
2026-06-16: 跑真 Electron 窗口，构建APP测试
```
cd /Users/xzc/Downloads/pi-main/.worktrees/wt-app-shell/packages/app/electron-app

# 1. 改源码
# 2. 重新 build
npm run build

# 3. 重启窗口
pkill -9 -f "out/main/index.js" 2>/dev/null  # 或 Cmd+Q 关掉
node_modules/.bin/electron .
```
⬇️
2026-06-16: 当前APP的聊天窗口可以正常和AGENT聊天，但不是正常多轮对话形式呈现，AGENT的回复始终在一个聊天气泡内，每次回复会覆盖之前的聊天，而不是一轮一轮聊天下来，如图所示 ，解决这个问题
⬇️
2026-06-16: 将 Boost-me APP 的排版和样式完全参考照搬 Hermes desktop 的排版和样式，然后将界面中不必要英文都翻译为中文
⬇️
2026-06-16: 优化改进当前APP界面样式
⬇️
2026-06-17: req-4 视觉风格升级交付（Editorial Lab：Fraunces + Geist + JetBrains Mono + 编辑橙红 + 等宽编号），97 测试 0 改动全绿，coverage 89.25%。详见 `docs/handoff/2026-06-17-app-shell-handoff.md` 与 `docs/implementation-notes.html` § Part II § 4
⬇️
2026-06-18: 修复APP bug：在会话管理页面点击“NEW”会添加两个会话
