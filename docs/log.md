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
