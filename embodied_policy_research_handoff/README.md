# 具身策略回归验证研究：三层交接包

建议后续 Agent 按顺序读取：

1. `01_research_log.md` — 完整探索轨迹；理解为什么当前问题经过多轮撞题后收缩到这里。
2. `02_research_state.md` — 当前共识与 research state；用于快速恢复。
3. `03_research_interface_roadmap.md` — 后续文献、实验、工业观察和开题工作的执行接口。
4. `04_proactive_literature_agent_prompt.md` — 可直接交给 research agent 的主动探索提示词，强调主动找撞题、反证和 negative results。

核心原则：
- Research Log 保存历史，不随新观点覆盖旧记录。
- Research State 随重要新证据持续更新。
- Roadmap 随实验资源、开题要求和工业 workflow 变化而更新。
- Agent Prompt 可反复使用，但每轮必须读取最新 Research State。
