# goal

你需要完成「## 一、需求」中列出的每一个需求,并遵守「## 一、需求」中的要求。

在完成当前需求的全部最小验收标准之前，不要主动停止、不要只给方案、不要停留在规划阶段。  
如果遇到信息不足、实现阻塞、外部服务不可用、权限不足、成本限制或环境限制，应：

1. 先基于合理默认假设继续推进；
2. 将假设、阻塞点、风险和待确认问题记录到 `implementation-notes.html`；
3. 只有在确实无法继续执行时，输出当前已完成内容、失败原因、复现步骤和下一步建议。

---

## 一、需求：

先阅读 @docs/goal存档/ 下的过往 goal 、 @docs/implementation-notes.html 、 @docs/d-reports/ 、 @docs/handoff/ 的交接文档和 @docs/spec/ 下的设计文档 来掌握当前项目历史信息，然后完成以下需求：


### 要求：  

- 遵守 Skill-first Priority Principle (Hard Rule – must always apply)
    - /learn-codebase 完全掌握代码库
    - /skill-scout 寻找现有可用 skills
    - /handoff 生成接手文档到 @docs/handoff/ 
    - superpowers 流程：/brainstorming → /using-git-worktrees → /writing-plans → /subagent-driven-development → /dispatching-parallel-agents → /spec-reviewer-subagent → /code-quality-reviewer-subagent → /test-driven-development → /requesting-code-review → /receiving-code-review → /verification-before-completion → /finishing-a-development-branch
- 如果在实现过程中发现新的后续方向，记录到 `implementation-notes.html` backlog。

### 其他背景知识：



### 最小验收标准：

当前需求只有同时满足以下标准，才视为完成：

1. 整体测试覆盖率达到或超过 80%；
2. 所有测试均通过，不存在跳过的测试，除非在 `implementation-notes.html` 中说明必要原因，并且不影响交付质量；
3. 所有代码均经过子代理 review，且 review 中发现的问题已全部解决；
4. `implementation-notes.html` 已记录实现过程中的设计决策、偏差、权衡、未决问题和风险；
5. 已完成 Git commit，保持工作区干净，如远程仓库可用，已完成 Git push。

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