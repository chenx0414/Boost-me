# goal

你需要完成「## 一、需求」中的需求,并遵守「## 一、需求」中的要求。

在完成当前需求的全部最小验收标准之前，不要主动停止、不要只给方案、不要停留在规划阶段。  
如果遇到信息不足、实现阻塞、外部服务不可用、权限不足、成本限制或环境限制，应：

1. 先基于合理默认假设继续推进；
2. 将假设、阻塞点、风险和待确认问题记录到 `implementation-notes.html`；
3. 只有在确实无法继续执行时，输出当前已完成内容、失败原因、复现步骤和下一步建议。

---

## 一、需求：

先阅读：
- @docs/goal存档/ 下的过往 goal
- @docs/implementation-notes.html
- @docs/d-reports/
- @docs/handoff/ 的交接文档
- @docs/spec/ 下的设计文档
- 下面的 `### 其他背景知识` 
来获取充足的相关上下文，再完成以下需求：

优化改进APP的会话管理页面，目前每次重新打开APP时，会话管理都会重置清空，我想要会话管理能够始终管理所有历史会话，包括删除、resume等功能，每次重新打开APP时，会话管理状态都是持续的

### 要求：  

- 遵守 Skill-first Priority Principle (Hard Rule – must always apply)
- 如果在实现过程中发现新的后续方向，记录到 `implementation-notes.html` backlog。
- 不要运行 test.sh
- git push 时加上 --no-verify

### 其他背景知识：

1. Hermes desktop 源码位于 `/Users/xzc/Downloads/Boost-me依赖/hermes-desktop-main` 
2. Pi 相关文档：
	- 主文档：packages/coding-agent/README.md
	- 附加文档：/packages/coding-agent/docs/
	- 示例：/packages/coding-agent/examples/（扩展、自定义工具、SDK）
	- 读取 pi 文档或示例时，请在「附加文档」下解析 docs/...、在「示例」下解析 examples/...，而不是相对当前工作目录
	- 询问以下主题时，对应路径为：
		- 扩展（docs/extensions.md，examples/extensions/）
		- 主题（docs/themes.md）
		- 技能（docs/skills.md）
		- 提示词模板（docs/prompt-templates.md）
		- TUI 组件（docs/tui.md）
		- 键位绑定（docs/keybindings.md）
		- SDK 集成（docs/sdk.md）
		- 自定义 provider（docs/custom-provider.md）
		- 添加模型（docs/models.md）
		- pi 包（docs/packages.md）
	- 处理 pi 相关主题时，请先阅读文档和示例，并在动手实现前按 .md 文件中的交叉引用跳转阅读
	- 始终完整阅读 pi 的 .md 文件，并跟随其中的链接查看相关文档（例如 TUI API 细节请看 tui.md）


### 当前需求（req-4：界面视觉风格升级）：

在 req-3 已完成「照搬 Hermes 桌面排版 + 中文化」的基础上，再做一次有方向感的视觉升级，跳出「通用深色 SaaS 模板」观感。约束：

- **只动 UI 渲染层**，不改 IPC / state / reducer / 测试语义；
- **保留所有现有 class 名与 testid**，不要破坏现有 97 个测试；
- **保留中英对照键值**：测试断言里 hardcode 的中文字符串（如「今天我能帮你什么？」「让我帮你写代码」「输入消息」「+ 新对话」「删除/重命名」「会话（1）」「还没有会话」等）不能改；
- 字体走 Google Fonts（不引新 npm 依赖，与现有 `--no-save` 策略一致）；
- 验收标准同最小验收标准（80% coverage + 全部测试绿 + subagent review + commit + push）。

### 最小验收标准：

当前需求只有同时满足以下标准，才视为完成：

1. 整体测试覆盖率达到或超过 80%；
2. 所有代码均经过 subagent review，且 review 中发现的问题已全部解决；
3. `implementation-notes.html` 已记录实现过程中的设计决策、偏差、权衡、未决问题和风险；
4. 已完成 Git commit，保持工作区干净，如远程仓库可用，已完成 Git push。

---

## 二、Implement <SPEC>

在工作过程中，参考 @docs/templates/implementation-notes-template.html 来维护一个持续更新的 **中文版** implementation-notes.html 文件放在 docs/路径下，记录实现与规范的差异或解释中我需要了解的任何内容，包括：

1. 设计决策
    - 在规范模糊或存在多种实现方式时，你做出的选择；
    - 为什么该选择更适合当前应用场景和演示效果。
2. 实现偏差
    - 与 Spec 不完全一致的地方；
    - 偏离原因；
    - 是否影响最终交付。
3. 权衡取舍
    - 考虑过哪些备选方案；
    - 为什么没有选择它们；
    - 当前方案的优势和代价。
4. 未决问题
    - 需要用户确认的问题；
    - 当前采用的默认假设；
    - 后续可优化方向backlog。
5. 交付记录
    - 主要修改文件；
    - Git commit 信息；
    - Git push 状态。

---

## 三、最终输出要求

完成所有需求后，输出交付报告，包括：

1. 使用 /neat-freak 更新 CLAUDE.md 、 AGENTS.md 以及其他相关文档
2. 完成的需求，以及对应的 Spec 文档路径；
3. 主要实现内容；
4. 主要修改文件；
5. `implementation-notes.html` 更新摘要；
6. 未决问题和后续 backlog。