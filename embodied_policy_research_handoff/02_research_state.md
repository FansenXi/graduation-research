# Research State — 后续 Agent 快速恢复上下文

> 状态日期：2026-09-30
> 本文件是“当前共识”，不是完整探索历史。若要理解为什么形成这些决策，请同时读取 Research Log。

## 1. Research Vision

长期 vision：
**Verified / Cumulative Embodied Self-Improvement**

不是目标：
- 宣称解决通用 Recursive Self-Improvement；
- 做一个大而全的 robot agent harness；
- 只做 robustness benchmark。

## 2. Current Core Problem

当前最强候选：

**Predicting Closed-Loop Regression from Behavioral Drift in Continually Updated Embodied Policies**

中文可暂译：
**持续更新具身策略的闭环回归预测与预算约束验证**

核心问题：

> Can cheap offline behavioral changes caused by a policy update predict expensive closed-loop capability regression?

给定：
- accepted policy π_t
- updated candidate π'
- capability/history memory M_t
- evaluation budget B

目标：
1. 估计哪些已有 capability 最可能 regression；
2. 在 budget B 下优先选择 regression tests；
3. 输出 Accept / Reject / Further Evaluation / Rollback。

## 3. Core Conceptual Distinctions

### Failure vs Regression
Failure:
Success(π',c)=0

Regression:
Success(π_t,c)=1 且 Success(π',c)=0

Regression 天然拥有 reference/ancestor policy π_t。

### Policy Difference vs Behavioral Impact
Policy changed how much?
≠
How much did the update affect closed-loop behavior?

### Criticality vs Sensitivity
Criticality C(s):
state/phase 对 task success 的重要性。

Sensitivity S(s):
小 action perturbation 在该 state 上会造成多大的 future trajectory divergence。

C(s) != S(s).

### Offline Drift vs Closed-loop Drift
小的 offline action difference 不保证小的 execution/trajectory difference。

## 4. Current Hypothesis

暂定，不应当作已证实事实：

R(c | π_t→π') =
f(
  PolicyDrift,
  TaskCriticality,
  ClosedLoopSensitivity,
  HistoricalEvidence
)

候选 signals：
- parameter drift D_theta
- representation drift D_R
- action drift D_A
- critical action drift
- short-horizon trajectory/occupancy drift
- historical anchors/conflicts

核心实验：
研究这些 signals 对 actual closed-loop regression 的预测能力。

## 5. Candidate RQs

RQ1. How predictive are different policy-change metrics of closed-loop capability regression?

RQ2. Where along a trajectory does policy drift matter most?

RQ3. Does closed-loop sensitivity improve regression prediction beyond policy drift alone?

RQ4. Can regression-risk prediction reduce the cost of validating autonomous policy updates?

## 6. Method Skeleton

π_t → candidate π'
          |
          v
     Update Analyzer
          |
   +------+------+
   |      |      |
 Drift Criticality Sensitivity
   |      |      |
   +------+------+
          |
          v
 Regression Risk per Capability
          |
          v
 Budgeted Test Prioritization
          |
          v
 Capability Change Profile
(target gain / retention / regression / generalization)
          |
          v
 Improvement Governor
          |
 Accept / Reject / Further Test / Rollback

## 7. Capability Memory

候选结构：

Capability c
- historical trajectories
- success distribution
- critical intervals
- sensitive states
- representative anchors
- previous regressions
- neighboring conditions
- confidence

当前未解决：
Capability 粒度。

首选候选：
Capability = Task × Operating Condition × Behavioral Phase

需要主动检索已有 capability/competency formalism，尽量避免自己发明额外体系。

## 8. Simulation Role

Simulation = **behavioral counterfactual laboratory**

不是单纯“廉价真机替代”。

用途：
1. identical-condition replay: π_t vs π'
2. local perturbation sensitivity probing
3. short-horizon trajectory divergence
4. large-scale regression ground-truth generation
5. test-budget experiments

优先考虑开放/可复现平台：MuJoCo、ManiSkill、LIBERO 等。

## 9. Literature Map / Must-Read

### Continual learning / retention
- Continual World
- Memory Anchors for Continual Robot Learning
- 2026 continual VLA studies on forgetting/replay

作用：
定义 forgetting、transfer、retention；说明历史经验的重要性不均匀。

### Offline policy comparison
- A-OPS / Active Offline Policy Selection

作用：
支持 behavioral similarity/action difference 可用于昂贵 policy evaluation 的 proxy。

区别：
A-OPS 选“哪个 candidate 更好”；本研究预测“update 损害了哪个已有 capability”。

### Critical intervals
- Critical Interval MSE (2026)

作用：
支持 average error 会淹没 task-critical segment。

警告：
不能只把 expert action 换成 old-policy action 就称创新。

### Sequential closed-loop amplification
- Ross & Bagnell / DAgger
- The Pitfalls of Imitation Learning when Actions are Continuous (COLT 2025)
- Performance Difference Lemma / occupancy measure literature

作用：
支持 offline/local error 与 execution error 可以严重分离；新 policy 诱导自己的 state distribution。

### Self-improvement / harness danger papers
- RegenHarness (2026)
- What Stops Recursive Self-Improvement in Robotics? 123 Rounds...
- RoboFoundry
- F4R
- Fail2Progress
- SILVR / SIME / RISE / HERO
- GenSim2 / Eurekaverse

作用：
说明 generic RSI harness、failure→retrain、automatic skill/data generation 已经拥挤。

### Regression testing danger paper
- Regression Test Selection for Updated Capability Modules in Compositional ML Systems via Atomic-Quality Probes

作用：
说明“budgeted regression test selection”本身不是空白。

必须突出：
end-to-end embodied policy + closed-loop distribution shift + update genealogy + capability regression。

## 10. Strongest Motivation

最新 Embodied RSI 负结果显示：
local changes can repeatedly pass local tests without accumulating into end-to-end success；
harness/evaluator 会决定系统“学到什么”。

因此需要从：
“Did this patch pass?”
转向：
“Did this update produce persistent, generalizable, cumulative capability improvement?”

## 11. Experimental Strategy

不要一开始训练复杂 predictor。

### Phase 1 — Measurement / Correlation
比较：
D
D×C
D×S
D×C×S
以及 representation / occupancy 等 signals

ground truth：
full rollout regression labels

指标：
- Spearman correlation
- AUROC/AUPRC
- regression ranking
- false-negative rate

### Phase 2 — Budgeted Verification
相同 evaluation budget B：

Random
vs
Action-drift selection
vs
Criticality-weighted
vs
Sensitivity-weighted
vs
Combined risk

核心指标：
Regression Recall @ Budget

### Phase 3 — Multi-round Self-Improvement
可选：
连续多个 policy update round，比较：
- unconditional acceptance
- full validation
- budgeted risk-aware acceptance

观察 cumulative capability / regression accumulation。

## 12. Industrial Validation Opportunity

2026-10-09 起进入真实工业机器人项目环境：
- VLA / VLN / Harness 前沿探索；
- 控制流水线较成熟；
- 真实工厂；
- GPU 充足。

采用双轨：

Public reproducible core
+
Anonymized industrial external validation

进入企业后前两周重点观察真实：
- policy training/update cadence
- checkpoint generation
- evaluation/release pipeline
- failure logging
- regression history
- expensive tests
- task/condition taxonomy
- replay/test library
- versioning/rollback
- VLA/VLN/Harness architecture

不要在观察前锁死最终方法。

## 13. Thesis Scope Control

硕士论文核心贡献最好只有：
1. 一个 scientific method：update-level regression risk / behavioral impact estimation；
2. 一个 application：budgeted regression verification；
3. 一个 system：self-improvement harness / improvement governor；
4. public benchmark + optional industrial validation。

不要同时发明：
- capability ontology
- failure detector
- continual-learning algorithm
- VLA architecture
- world model
- runtime recovery
- simulator
- controller

这些应尽量借现有方法。

## 14. Current One-Sentence Thesis

> Study whether low-cost behavioral signals induced by an end-to-end embodied policy update can predict closed-loop regression of previously verified capabilities, and use this prediction to prioritize regression tests under a limited evaluation budget for evidence-gated autonomous policy improvement.

## 15. Open Questions

最高优先级：
1. Capability 如何表示？
2. 是否已有直接用 action/representation drift 预测 robot checkpoint regression 的论文？
3. Closed-loop sensitivity 最低成本的可靠估计是什么？
4. historical-only replay 是否会漏掉 candidate policy 新进入的 frontier states？
5. regression risk 是 task-level、condition-level 还是 phase-level 最合适？
6. VLA action chunk / temporal aggregation 下 drift 如何定义？
7. 工业环境中 evaluation budget 的真实瓶颈是什么？

## 16. Agent 行为要求

后续 Agent 不得：
- 因为 RSI 很热门就把题目重新扩成 generic RSI；
- 未检索就声称“首次”“没人做”；
- 把 hypothesis 写成 literature fact；
- 只找支持当前方向的论文。

必须主动寻找：
- direct competitors
- negative results
- counterexamples
- simple baselines
- papers that invalidate novelty
- industrial evaluation/release practices

每次研究更新输出：
Fact / Interpretation / Limitation / Collision / Decision。
