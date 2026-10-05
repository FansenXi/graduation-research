# Research Interface & Roadmap — 从当前状态到开题、实验与论文

> 用途：给后续 Agent 一个“接下来具体怎么工作”的接口。它不是 Research State 的重复，而是把当前科学问题映射为文献、实验、工业观察和论文产出。

## A. 当前目标

近期（开题前）：
1. 把 literature evidence graph 做扎实；
2. 确认 novelty boundary；
3. 明确 capability representation；
4. 给出不依赖企业资源也成立的 public experimental design；
5. 形成开题可讲清楚的 scientific question + method skeleton。

中期（进入企业后）：
1. 观察真实 policy update / evaluation workflow；
2. 找到真实 regression / release bottleneck；
3. 判断当前 formulation 是否需要进一步收缩；
4. 只在 IP 允许范围内设计 industrial external validation。

长期：
完成：
- method
- benchmark/evaluation protocol
- harness prototype
- public experiments
- industrial validation（可选但强烈推荐）

## B. 文献综述建议章节

### 1. From Static Robot Learning to Continual Improvement
回答：
机器人为什么从 train-once/deploy 走向 deployment experience → update → redeployment？

覆盖：
continual RL/robot learning、self-generated experience、self-improvement。

### 2. Autonomous Experience, Task and Data Generation
覆盖：
GenSim/GenSim2、Eurekaverse、SIME、SILVR、RISE、HERO。

结论：
“机器人自己产生学习经验”正在成熟。

### 3. Failure-Driven Policy Improvement
覆盖：
Fail2Progress、F4R 等。

结论：
failure → targeted data/simulation → retraining → redeployment 已有明确先例。

### 4. Runtime Monitoring and Self-Improvement Harnesses
覆盖：
Sentinel、RegenHarness、RoboFoundry、123-round RSI。

重点：
local verification 不保证 cumulative improvement；
harness/evaluator 本身决定 improvement trajectory。

### 5. Continual Learning, Retention and Capability Memory
覆盖：
Continual World、Memory Anchors、continual VLA forgetting/replay。

重点：
真实 improvement 不能只看 target gain。

### 6. Offline Policy Evaluation and Policy Similarity
覆盖：
A-OPS、robot manipulation OPE、policy similarity / occupancy。

重点：
cheap behavioral proxies 可以帮助昂贵 policy evaluation。

### 7. Critical Intervals and Offline-to-Rollout Gap
覆盖：
CI-MSE、DAgger/covariate shift、continuous-action IL pitfalls。

重点：
average offline difference 可能不反映 execution impact。

### 8. Regression Testing Under Limited Budget
覆盖：
software/ML regression test prioritization、atomic-quality probes 等。

重点：
budgeted test selection 已有祖先，但 end-to-end embodied closed-loop update 是不同问题。

### 9. Gap: From Policy Drift to Verified Capability Change
最终收束：
当前研究分别解决了：
- 如何产生经验；
- 如何更新 policy；
- 如何测 forgetting；
- 如何做 offline policy ranking；
- 如何找 critical segments；
- 如何做 regression test selection。

但仍需系统研究：
> 一次 end-to-end embodied policy update 的 behavioral change 能否预测 previously verified capability 的 closed-loop regression，并用于有限预算下的 update verification？

## C. Evidence Graph 维护规范

每篇核心论文记录五栏：

### Fact
论文实际做了什么，必须可被原文支持。

### Interpretation
为什么它与我们的研究相关。

### Limitation
它没有解决什么；避免过度推断。

### Collision
它是否压缩我们的 novelty，压缩哪一层。

### Decision
我们是否因此修改：
- problem formulation
- method
- baseline
- terminology
- experiment

## D. 建议 Literature Matrix 字段

- Title
- Year / Venue
- Problem
- Robot setting
- Policy type
- Update type
- Uses ancestor/reference policy?
- Offline signal
- Closed-loop rollout?
- Criticality?
- Sensitivity?
- Occupancy/trajectory?
- Continual learning?
- Regression definition
- Evaluation budget?
- Test selection?
- Accept/reject/rollback?
- Real robot?
- Main result
- Limitation
- Collision with us
- Evidence role
- Must cite? Y/N

## E. Public Experimental Program

### E1. Policy Update Dataset
需要人为/自动制造大量 ancestor → candidate pairs：

π_t → π'_1, π'_2, ...

update 来源可包括：
- fine-tune on new task
- fine-tune on failure cases
- replay ratio changes
- different checkpoints
- LoRA / full fine-tune
- data distribution shift
- hyperparameter variants

不要只使用随机 parameter noise；它不代表真实 policy update。

### E2. Capability Grid
初始候选：

Task × Condition × Phase

Condition:
- object pose
- object instance
- clutter
- camera viewpoint
- lighting
- initial robot state
- occlusion
- disturbance

Phase:
- approach
- pre-grasp
- grasp/contact
- transport
- alignment
- insertion/release

最终应根据已有 capability/competency literature 修正。

### E3. Offline Signals
计算：
- parameter drift
- representation drift
- action drift
- action disagreement
- chunk-level drift
- temporal inconsistency
- criticality-weighted drift

### E4. Counterfactual Simulation Signals
- action perturbation
- short-horizon rollout
- local trajectory divergence
- state-distribution divergence
- contact-mode changes
- candidate-induced frontier states

### E5. Ground Truth
对 selected ancestor/candidate/capability triples 做 full rollout：

Y(π_t,c)
Y(π',c)

定义 regression label / magnitude。

### E6. Prediction Study
目标：
预测 regression probability / magnitude / ranking。

先 simple metric，再 learned predictor。

### E7. Budgeted Test Selection
给预算 B，选择 capabilities/tests。

比较：
- random
- uniform per task
- semantic similarity
- action drift
- criticality
- sensitivity
- combined risk
- oracle/full validation

核心：
Regression Recall @ B
以及 missed severe regressions。

## F. Industrial Study Interface

进入企业后，不要首先问“能不能做我的毕设”，而是观察真实系统：

### F1. Update
- policy 为什么更新？
- 更新频率？
- full fine-tune / LoRA / prompt/context/harness config？
- VLA/VLN 是否独立更新？

### F2. Evaluation
- 新 checkpoint 现在怎么验？
- 谁决定 deploy？
- 测多少 case？
- 是否有 regression suite？
- 是否按 task/scene/condition 分类？

### F3. Failure
- failure 是否结构化记录？
- 是否有 video/action/state log？
- 是否有 recovery / operator intervention log？
- 有没有“新版本修 A 坏 B”的历史案例？

### F4. Cost
- 真机时间
- 人工 supervision
- safety reset
- fixture change
- production interruption
- GPU inference/training
哪个才是真正 evaluation budget？

### F5. Versioning
- checkpoint lineage
- data lineage
- configuration version
- controller version
- rollback
- release gate

### F6. Thesis-safe Abstraction
把企业问题映射成公开术语：
- industrial manipulation task
- contact-rich assembly
- object transfer
- navigation/manipulation
- operating condition
- candidate policy update

不得默认公开合作方名称或敏感产线信息。

## G. Go / No-Go Gates

### Gate 1 — Novelty
如果找到论文已经完整实现：
end-to-end policy update
→ behavioral drift
→ capability-specific closed-loop regression prediction
→ budgeted test selection
则必须再次收缩问题，不得硬做。

### Gate 2 — Predictability
如果所有 cheap drift signals 与 regression 几乎无关：
不要强行训练复杂 predictor。
研究为什么失效，并测试 short-horizon rollout / occupancy signal 是否必要。

### Gate 3 — Sensitivity Value
如果 sensitivity 不比 criticality/action drift 提升：
删掉 sensitivity 作为主贡献，保留 negative result。

### Gate 4 — Capability Representation
如果 Task×Condition×Phase 无法稳定 ground truth：
退回更简单 task-condition unit，避免 ontology 项目化。

### Gate 5 — Industrial Access
如果企业数据不能用于论文：
public track 必须独立完成 thesis；工业案例只作为非公开内部验证或完全不写。

## H. 开题时建议避免的强 claim

不要说：
- “首次提出机器人自主改进”
- “首次提出回归测试”
- “首次研究 VLA forgetting”
- “首次使用 behavioral distance”
- “解决 RSI”
- “保证 policy 安全”
- “simulation 能替代 real robot”

更安全：
- investigate
- characterize
- predict
- prioritize
- evidence-gated
- budgeted verification
- closed-loop regression
- continually updated embodied policies

## I. 暂定论文标题候选

研究导向：
**Predicting Closed-Loop Regression from Behavioral Drift in Continually Updated Embodied Policies**

系统+方法：
**Budgeted Regression Verification for Continually Updated Embodied Policies**

中文：
**面向持续更新具身策略的闭环回归预测与预算约束验证方法研究**

不要现在锁死标题。

## J. 下一轮工作队列

Priority 1:
Capability / competency representation in robot learning.

Priority 2:
Direct competitors using action drift / representation drift / trajectory divergence to predict robot checkpoint performance or fine-tuning regression.

Priority 3:
State/trajectory criticality estimation methods.

Priority 4:
Closed-loop sensitivity estimation without explicit differentiable dynamics.

Priority 5:
Occupancy/state-distribution divergence as update risk signal.

Priority 6:
Regression-test prioritization in ML/software/safety validation.

Priority 7:
VLA/VLN continual adaptation and deployment/release pipelines, especially 2025–2026.

Priority 8:
Industrial robotics literature on validation cost, commissioning, regression, release/rollback.

## K. 每轮 Agent 输出模板

### New Evidence
新发现的关键论文/结果。

### Fact
原文明确支持的事实。

### Interpretation
对当前研究问题的意义。

### Collision Check
是否撞击当前 novelty。

### Counterevidence
有没有反例/negative result。

### Research State Change
当前 formulation 是否需要修改。

### Next Search
下一轮最值得检索的 3–5 个问题。

禁止只做“支持性检索”。
