2026-06-15: @docs/goal存档/gateway-feishu/0.md : 在当前gateway-feishu分支，构建网关服务 + 飞书最小可用通道。参考 OpenClaw gateway 和老 boost-me 飞书配置。
⬇️
2026-06-16: 进行真飞书测试，App ID=cli_aaa25e0eee385cbd，App Secret=fGj8Nk1lXipqYlnfMxvnwgqrte5qxC7d
⬇️
2026-06-17: neat-freak 同步（commit cf3647d）— 错误路径测试 + ws@8.21.0 dep 补齐 + doc 整理（详见 implementation-notes.html §5.8）
⬇️
2026-06-17: 移除 Cron daemon backlog（用户不再需要 cron 定时任务）；用户确认 app cli_aaa25e0eee385cbd 在飞书开放平台「事件订阅」面板里勾选了「使用长连接接收事件」— implementation-notes.html §4.1 标 [已废弃] / §5.7 卡点消除 / §5.9 + §6 待做报告
