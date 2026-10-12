# Research Log — 具身策略自主改进与回归验证：思路探索记录

> 用途：保存“我们为什么走到当前问题”的完整推理轨迹。后续 Agent 不应只读取最终结论；本文件用于理解被排除的方向、撞题风险、尚未证实的假设，以及研究问题如何逐步收缩。
>
> 状态日期：2026-09-30

## 0. 背景与约束

研究者为清华 SIGS 硕士生，已有机器人模仿学习、ACT、sim2real、仿真和真实工程机械部署经验。硕士论文希望：
- 工作量明显高于普通单篇 conference/journal paper；
- 最好包含一个完整系统，但必须有独立的 scientific contribution；
- 不依赖昂贵真实机器人作为唯一实验条件；
- 不再依赖 AGX 等限制较强的商业软件；
- 优先使用 MuJoCo / ManiSkill / LIBERO 等可复现环境；
- 可以使用真实工业机器人做 external validation，但公开论文必须有独立可复现主干。

2026-10-09 起新增实验机会：进入拥有真实工厂环境的中型汽车电子企业，参与合作机器人研发项目，直属部门 leader，负责 VLA、VLN、Harness 等前沿研究探索；机器人控制工作流较成熟，GPU 算力充足。企业项目只能在合规、脱敏、IP/数据边界明确后用于论文验证。合作方名称、产线、设备、任务等默认不得进入公开论文，除非得到明确授权。

## 1. 起点：Simulation-based Embodied Policy Evaluation Harness

最初想法是构建一个仿真驱动的具身策略 robustness evaluation harness，对以下 mismatch 做系统测试：
- visual mismatch
- timing / latency mismatch
- control mismatch
- actuator mismatch
- dynamics mismatch
- observation corruption

早期吸引力：
1. 与过去 sim2real 部署经验直接相关；
2. 可构建系统；
3. 不依赖真实机器人；
4. 能形成 benchmark/harness。

### 1.1 为什么没有停在这里

文献检索发现 generic robustness evaluation 已经很拥挤：
- SIMPLER：simulation 作为 policy evaluation proxy，包含 sim-real paired validation、视觉/控制 disparity、SysID。
- LIBERO-Plus（CVPR 2026）：VLA robustness benchmark，覆盖 object layout、camera viewpoint、robot initial state、language、lighting、texture、sensor noise 等。
- RoboTwin 2.0-Plus：VLA robustness benchmarking。
- 真实 VLA benchmark 已经出现 failure taxonomy、semantic/execution failure decomposition、recovery-aware metrics。

结论：
> “做一个更全面的 robustness benchmark”不足以成为硕士论文核心 scientific novelty。

## 2. Harness 从 Evaluation 扩展到 Lifecycle Infrastructure

关键转向：为什么 Harness 必须只是 evaluation？

把 Harness 重新理解为贯穿：
- training
- runtime
- evaluation
- data generation
- failure discovery
- recovery
- adaptation
- regression testing

形成四类候选方向：

### A. Failure-driven Learning Harness
Policy → rollout → failure → attribution → targeted scenario/data generation → fine-tune/adapt → regression test → next policy

核心问题：
> simulator 能否主动教 pretrained policy “它还不会什么”？

### B. Runtime Middleware
Policy → runtime layer → controller/robot

中间层承担：
- monitoring
- stale-observation compensation
- adaptive chunking
- smoothing
- recovery/fallback
- controller adaptation

### C. Adaptation Harness
根据 target performance / real data 调整：
- simulator
- policy
- controller
- actuator interface

### D. Embodied Policy CI/CD
New checkpoint → nominal/stress/regression tests → failure mining → replay → pass/fail → deploy/retrain/adapt

核心问题：
> policy 更新后，如何知道修好了 A 而没有破坏 B？

这一阶段开始出现“policy update verification”作为潜在核心。

## 3. RSI 进入，但不能成为空泛标题

进一步讨论 Recursive Self-Improvement (RSI)。

长期 vision 可以是：
> closed-loop embodied improvement system / failure-driven recursive improvement harness

但不应声称解决通用 RSI。更合理的两层循环：

### Fast Loop（ms–minutes）
runtime intervention / action correction / adaptive chunking / controller adjustment / replanning / recovery

### Slow Loop（hours–days）
failure collection → clustering/analysis → targeted data → fine-tuning → regression test → candidate replacement/rejection

LLM 如果参与，最适合作为 Improvement Planner，而非低层 controller：
输入 task spec、failure trajectory/video、policy actions、similar failures、available interventions、prior outcomes；
输出结构化 failure type、intervention、scenario parameters、training strategy、validation suite。

## 4. 关键撞题：Broad RSI / Harness 已经不够新

2026-09 最新文献直接进入 Embodied RSI：

### RegenHarness
“A Robot Agent Harness with Evidence-Gated Recursive Self-Improvement”
- model loop + agent loop
- execution verification
- versioned memory
- bounded recovery
- regression checks
- release authorization
- versioned rollout / rollback
- 主要修改 harness configuration，而非 online model-weight updates

含义：
> “RSI + robot harness + regression gate”本身已经不能作为标题级创新。

### What Stops Recursive Self-Improvement in Robotics? Lessons from 123 Rounds...
123 轮 observe failure → identify missing capability → install/write skill/model → simulation test → repeat。
但最终 end-to-end task 仍失败。

三个非常关键的负结果：
1. local modifications repeatedly pass tests，但没有累积成 end-to-end improvement；
2. long-horizon task 的 failure evidence 集中在 early skills，后续技能得不到学习机会；
3. 系统最终学到什么高度取决于 harness/evaluator。

这成为本研究最重要的 motivation 之一：
> local verified improvement ≠ cumulative capability improvement.

### 其他危险近邻
- F4R：real failure → recognition → simulation reconstruction → targeted RL/co-training → redeploy。
- RoboFoundry：context、persistent memory、hierarchical skills、failure-conditioned recovery 的 system-level self-evolution。
- SILVR：self-generated successful trajectories → iterative fine-tuning，后期收益饱和。
- SIME：强调 experience quality/diversity，避免重复 mastered behavior。
- RISE：world-model imagined rollouts + progress/value model。
- HERO：autonomous capability acquisition / bootstrap / reuse / consolidation。
- Fail2Progress：real failure → similar simulation data → fine-tune skill effect model。
- GenSim2 / Eurekaverse：自动任务、环境、curriculum 生成。

结论：
> failure → simulation/data → retrain → redeploy 也已经不是足够的新颖主线。

## 5. 第一次真正收缩：Cumulative / Verified Improvement

开始区分：
- local gain
- retention
- generalization
- regression
- cumulative improvement

形成三个 RQ：
1. 如何判断一次 policy update 是否是真正的 embodied capability improvement？
2. 如何发现 regression 和 failure redistribution？
3. 如何让局部改进跨轮次累积，而不是 repair/forget 循环？

初步系统：
Policy P_t
→ rollout/runtime
→ Experience Memory
→ Failure Analyzer
→ Improvement Planner
→ Scenario/Data/Runtime adaptation
→ candidate P'
→ Regression Harness
→ Accept / Reject / Rollback
→ next iteration

但这里仍然太大。

## 6. Continual Learning 提供“能力变化”的理论祖先

Continual World 强调：
- catastrophic forgetting 不是唯一目标；
- forward transfer 同样重要；
- continual agent 应在 performance、retention、transfer 等维度评价。

Memory Anchors（2026）进一步指出：
- 历史经验并非等价；
- 某些 representation overlap + action conflict 区域对 retention 极其关键；
- 去掉少量关键 anchors 可显著放大 forgetting；
- 强化 anchors 可显著降低高冲突任务 forgetting。

重要约束：
2026 的 VLA continual learning 文献表明 pretrained VLA 的 forgetting dynamics 可能和小型 BC policy 不同；简单 Experience Replay 有时就很有效。
因此不能预设：
> “每次 VLA update 都会严重遗忘。”

正确问题应是：
> “什么时候 update 是安全的，什么时候存在 regression 风险？”

## 7. 第二次收缩：Budgeted Regression Verification

现实问题：
对 candidate policy P'，不能把全部历史 capability space 全量重新 rollout。

形式化雏形：

给定：
- current accepted policy π_t
- candidate π'
- historical capability/experience memory M_t
- evaluation budget B

选择 test set S*：

Cost(S*) ≤ B

以尽可能准确估计 capability change：

ΔC = {target gain, retention, regression, generalization}

并决定：
Accept / Reject / Further Evaluation / Rollback

### 7.1 新撞题：Regression Test Selection

发现 2026 工作：
“Regression Test Selection for Updated Capability Modules in Compositional ML Systems via Atomic-Quality Probes”

它已经研究：
- capability module update
- limited-budget regression test selection
- compositional ML / manipulation
- 用 probes 选择需要重新验证的 compositions

因此不能声称：
> “首次做 robot regression test selection”。

关键区别必须放在：
- 对方：known modular composition / independently retrained capability module；
- 我们：end-to-end learned embodied/VLA policy update；
- 没有 clean Skill B boundary；
- policy update 会改变 closed-loop trajectory/state distribution；
- verification 是 self-improvement acceptance 的一部分。

## 8. 第三次收缩：Behavioral Drift → Closed-loop Regression Risk

新的核心问题：

> Can cheap offline behavioral drift predict expensive closed-loop capability regression?

中文：
> 能否利用低成本的离线行为变化指标，预测昂贵闭环测试中的能力回归？

研究不同 update distance：

### Parameter Drift
D_theta = ||theta' - theta||
优点：极便宜。
问题：parameter-space distance 通常不等价于 behavior distance。

### Representation Drift
D_R(c) = D(z_t, z'_t)

### Action Drift
D_A(c) = E_{s~c}[D(pi_t(s), pi'(s))]

### Occupancy / Trajectory Drift
D_O(c) = D(mu_{pi_t}^c, mu_{pi'}^c)

更接近真实 closed-loop behavior，但更昂贵。

于是形成实验链：

D_theta → D_R → D_A → critical drift → short rollout/occupancy drift → actual regression

研究问题变成：
> 最低成本需要走到哪一级，才能可靠预测 full rollout regression？

## 9. A-OPS：Behavioral Similarity 的直接祖先

A-OPS / Active Offline Policy Selection：
- candidate policies 多；
- real rollout 贵；
- 在 fixed offline states 上比较 policy outputs；
- behavioral similarity 用于 GP kernel / active selection；
- behavioral distance 可以比 parameter distance 更有意义。

但 A-OPS 问：
> Which candidate policy is better?

我们问：
> Given ancestor π_t and updated descendant π', which previously verified capability is now at risk?

Update genealogy 是额外结构信息。

## 10. CI-MSE：Criticality 的直接祖先

Critical Interval MSE (2026)：
- ordinary validation MSE 与 rollout performance 相关性不足；
- 聚焦 grasp/contact/insertion/fine alignment 等 task-critical intervals；
- 配合 action alignment 后与 rollout performance 的 rank correlation 显著提高。

它支持：
> behavioral difference 的位置比平均 behavioral difference 更重要。

但 CI-MSE 比较：
pi(o_t) vs expert action

我们比较：
pi_t(o_t) vs pi'(o_t)

并预测：
update → closed-loop regression.

因此“Critical Behavioral Drift”不能直接当作创新名；如果只是把 expert action 换成 old-policy action，创新不足。

## 11. Closed-loop Amplification：理论链闭合

### DAgger / covariate shift
Sequential policy 的 action 改变 future state，future state 又改变 future policy input。
因此 supervised/offline error 不等价于 execution error。

### The Pitfalls of Imitation Learning when Actions are Continuous (COLT 2025)
重要理论结果：
即使 dynamics stable/contracting、expert smooth deterministic，也可存在 training-distribution error 很小但 execution error 随 horizon 指数放大的构造。

这为以下命题提供理论基础：
D_A(pi_t, pi') small
不推出
D_T(tau_pi_t, tau_pi') small.

### Performance Difference Lemma
Performance change 与新 policy 自己诱导出的 state visitation distribution d^{pi'} 有关。
因此 performance change 不是只看 pointwise action change。

### Occupancy Measure
rho_pi(s,a) 描述 closed-loop policy 真正访问的 state-action distribution。
可用 occupancy/trajectory divergence 描述 policy update 的行为后果。

### Trust Region 的关系
TRPO/PPO：update-time constraint，限制 policy divergence。
我们的方向：post-update verification，update 已经发生，评估它对已有 capability 的影响。

## 12. Criticality 与 Sensitivity 必须分开

### Criticality C(s)
“这个 state/phase 对 task success 有多重要？”
例如 pre-grasp/contact/insertion 往往高 criticality。

### Closed-loop Sensitivity S(s)
“在这个 state 上，小 action perturbation 是否会造成大的 future trajectory divergence？”

概念上：
s_{t+1}=f(s_t,a_t)

delta s_{t+1} ≈ (∂f/∂s) delta s_t + (∂f/∂a) delta a_t

而下一步：
delta a_{t+1} ≈ (∂pi/∂s) delta s_{t+1}

形成 feedback amplification：
delta a_t → delta s_{t+1} → delta a_{t+1} → ...

同样大小的 action drift：
- free-space 可能 harmless；
- contact boundary 可能改变 contact mode，最终 success → failure。

因此：
C(s) != S(s)

暂定 hypothesis：
RegressionRisk = f(PolicyDrift, Criticality, ClosedLoopSensitivity, History)

注意：这是 Hypothesis，不是已证实结论，也不是最终公式。

## 13. Simulator 的角色重新定义

Simulation 不再只是“便宜替代真实机器人”。

更准确定位：
> Simulation as a behavioral counterfactual laboratory / counterfactual substrate.

用途：

1. Historical replay
   - old policy vs candidate
   - identical initial conditions

2. Sensitivity probing
   - action + epsilon
   - short-horizon rollout
   - trajectory divergence

3. Ground-truth regression generation
   - 大量 policy updates
   - full rollout
   - regression labels

Empirical local sensitivity 可定义为候选形式：

S_t = D(tau_{t:t+k}, tau'_{t:t+k}) / ||epsilon||

但不要提前锁死算法或公式。

## 14. Failure Prediction 与 Regression Prediction 的区别

普通 failure predictor：
P(Failure | trajectory/history)

Regression 必须有 reference policy：
Success(pi_t,c)=1
且
Success(pi',c)=0

所以：
Regression != Failure.

我们的目标更接近：
P(Regression_c | pi_t, pi', H_c)

其中 H_c 是 capability c 的 historical evidence。

这个“ancestor-reference”结构可能是方法优势。

## 15. Capability Memory

不能只存：
task → success rate

候选结构：
Capability c
├ historical trajectories
├ success distribution
├ critical intervals
├ sensitive states
├ representative anchors
├ previous regressions
├ neighboring conditions
└ confidence

update 后：
pi_t → pi'
→ query Capability Memory
→ estimate risk per capability
→ rank regression tests
→ budgeted validation

## 16. 当前最大未闭环：Capability 的定义

太粗：
- PickCan
- PickCup
- OpenDrawer

会退化为 task-level regression testing。

太抽象：
- spatial reasoning
- dexterity
- temporal coordination

又难以 ground truth。

当前候选粒度：

Capability = Task × Operating Condition × Behavioral Phase

例如：
(connector insertion, partial occlusion, contact/alignment phase)

或：
PickCup × shifted pose × pre-grasp

后续必须主动检索：
- robot capability representation
- skill coverage
- behavioral repertoire
- competency assessment
- task/condition taxonomy
- capability graphs
- test coverage for robot learning

原则：能借现成 formalism 就借，不主动扩大论文贡献面。

## 17. 当前建议的 Thesis Scientific Structure

### Vision
Embodied self-improvement / continually improving robot policies

### Scientific Question
What policy changes predict closed-loop regression?

### Core Method Direction
Behavioral Impact / Update Risk Estimation

### Application
Budgeted Regression Verification

### System
Self-Improvement Harness / Improvement Governor

### Candidate RQs

RQ1:
How predictive are different policy-change metrics of closed-loop capability regression?

RQ2:
Where along a trajectory does policy drift matter most?

RQ3:
Does closed-loop sensitivity improve regression prediction beyond policy drift alone?

RQ4:
Can regression-risk prediction reduce the cost of validating autonomous policy updates?

### Candidate experimental comparison

Random selection
vs
Average action drift
vs
Criticality-weighted drift
vs
Sensitivity-weighted drift
vs
Combined risk predictor

指标候选：
- Regression Recall @ Evaluation Budget
- AUROC / AUPRC for regression prediction
- Spearman rank correlation
- false-negative rate
- evaluation cost
- target-task gain
- retained-capability performance
- cumulative capability over update rounds

## 18. 实验风险控制

不要一开始训练复杂 predictor。

Phase 1:
correlation / ranking study:
D ↔ regression
D×C ↔ regression
D×S ↔ regression
D×C×S ↔ regression

如果简单 metric 已经有效，论文仍成立。

Phase 2:
必要时训练 g_phi(D,C,S,H) 做 regression-risk prediction。

这样即使复杂模型无收益，也有科学结论：
> predicting robot-policy regression 到底需要多复杂的信息？

## 19. 2026-10-09 工业实习如何接入

采用“双轨实验”。

### Public Reproducible Track
Open-source VLA/policy
+ MuJoCo / ManiSkill / LIBERO 等
+ public tasks/checkpoints
+ regression verification method

负责：
- reproducibility
- ablation
- large-scale candidate updates
- sensitivity probing
- ground-truth regression matrix
- baseline comparison

### Industrial External Validation Track
Company VLA / robot stack
+ real factory task
+ real policy updates
+ anonymized Capability Memory
+ regression risk prediction
+ selected real-robot tests

负责：
> 仿真/公开 benchmark 上发现的规律，在真实 industrial deployment 中是否仍成立？

建议证据层级：
Simulation → Public Robot Benchmark → Industrial Deployment

### 入职后前两周优先观察
不要急着部署自己方法，先回答：
- 他们实际怎么训练 VLA？
- checkpoint 如何产生？
- evaluation pipeline 是什么？
- failure 如何记录？
- update 后怎么决定 deploy？
- 是否存在历史 regression？
- 哪一类 evaluation 最贵？
- task/condition/phase 在企业里是否已有 taxonomy？
- 是否已有 replay/test-case library？
- 是否有 policy versioning / rollback / release gate？
- VLN/VLA/Harness 在实际架构里如何分工？

真实 workflow 可能反向修改最终 formulation。

### IP / 数据边界
必须尽早和企业 leader + 学校导师确认：
- 哪些代码可以重新实现/公开；
- 哪些实验结果可匿名统计进入论文；
- 机器人型号、任务、合作方、产线信息可披露粒度；
- authorship / patent / IP ownership；
- 是否允许保存 checkpoint-derived metrics；
- 是否允许公开经过脱敏的 capability taxonomy。

默认公开论文不出现合作方名称。

## 20. 当前明确的“不要做”

不要退回：
1. generic robustness benchmark；
2. generic RSI harness；
3. generic failure-driven retraining；
4. generic robot regression testing；
5. 单纯 critical interval metric；
6. 单纯 failure predictor；
7. 单纯 dynamics Jacobian/sensitivity；
8. 单纯 continual-learning forgetting benchmark。

这些都可以是组件/related work，但不应成为当前主创新。

## 21. 当前核心观点（一句话）

> 面向持续更新的端到端具身策略，研究一次 policy update 的低成本 behavioral signals 是否能够预测已有 capability 的 closed-loop regression，并据此在有限评测预算下优先选择最有风险的回归测试，最终为 autonomous self-improvement 提供 evidence-gated update acceptance。

## 22. 下一步探索

优先补齐：
1. capability representation / competency assessment；
2. state/trajectory criticality estimation；
3. empirical/differentiable closed-loop sensitivity；
4. trajectory divergence / occupancy shift 与 performance degradation；
5. update-aware regression test prioritization；
6. VLA continual fine-tuning regression；
7. industrial robot policy release/evaluation workflow；
8. 能否发现直接使用 representation/action drift 预测 fine-tuning regression 的 2025–2026 工作。

每次新文献必须记录：
- Fact：论文实际做了什么；
- Interpretation：它对我们的论证意味着什么；
- Limitation：它不能证明什么；
- Collision：是否压缩我们的 novelty；
- Decision：是否需要改变当前研究问题。
