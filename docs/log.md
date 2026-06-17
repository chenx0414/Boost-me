2026-06-16: 在当前 memory-runtime 分支，把 TencentDB-Agent-Memory 包成 Boost-me 原生记忆层，嵌入 Pi runtime
⬇️
2026-06-16: 将TencentDB真实作为Boost-me的原生记忆系统，而不是外部依赖
⬇️
2026-06-17:
1. 完整 22→17 tool cutover —— 当前 v1 22 tool 还在用,5 个 memory_tdai_* 是 additive 演示;完整破坏性 rename 留单独 release
2. v1 deletion —— 完整 Phase 8 cleanup(LocalMemoryRuntime / LocalMemoryStore / DefaultPiHostAdapter / v1 CLI)
3. PiLLMRunner raw fetch → packages/ai provider facade(spec A2 偏差)
✅ 2026-06-17 完成: 15 commits 落地(plan + spec + 8 phase + 5 docs + coverage),114/114 测试 pass,coverage 85.23%/80.07%/89.15%/85.23%(均 ≥ 80%),push 凭据阻塞(spec D11)
⬇️
2026-06-17 backlog 调整(用户决策):
- ❌ 删:"真腾讯云 VDB 上传"——产品定位本地单机,不做多设备共享
- ❌ 删:session-extract skill 重写——不需要此 skill
- ❌ 删:L3 Persona ↔ USER/SOUL.md 双向同步——不需要
- ✅ 保留:PiLLMRunner.enableTools=true tool-call 循环(spec A1)
- ✅ 保留:packages/chat-ui / desktop / coding-agent IPC 适配(merge 硬阻塞)
- ✅ 保留:上游 0.3.6 → 0.3.7+ rebase 流程文档化(长期维护)
⬇️
