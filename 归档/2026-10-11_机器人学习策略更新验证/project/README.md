# 基于执行反馈的具身策略适应方法研究与实现

工作题目，2026-10-11。当前研究利用已执行请求与实际响应，检验预训练具身策略对执行条件变化的适应。主实验采用独立公开路径，尚未形成新机制结果。

当前入口：[材料目录](执行反馈适应/README.md)、[文献综述](执行反馈适应/文献综述.md)、[开题报告](执行反馈适应/开题报告.md)、[研究计划](执行反馈适应/研究计划.md)、[文献证据表](执行反馈适应/文献证据表.md)、[参考文献](执行反馈适应/参考文献.bib)。

旧项目及既有方法路线见[历史归档与快照](归档/2026-10-11_机器人学习策略更新验证/README.md)。以下旧正文保留历史语境，不作为当前研究计划或已有新结果。

---

## 历史正文：机器人学习策略更新验证

> **历史归档状态（2026-10-11）**：原课题与既有路线已归档，正文保留历史语境，源码和实验记录可作为复用基线。见[归档说明与可恢复快照](归档/2026-10-11_机器人学习策略更新验证/README.md)。当前仅讨论机器人策略适应／跨载体迁移及 Alpamayo1.5 小验证，新题目未定、假设未证实。

# 面向机器人学习策略的更新验证系统研究与实现

题目暂定，2026-10-11。开题前限定为最小协议、已有证据复现和材料同步，不新增GPU实验或扩大系统。

最新研究定义见[研究规格与30项决策](研究设计/研究规格与决策总表_v0.2.md)：有限目录上净回归与原成功丢失双主目标，中等档自然前缀为主。旧v1协议及证据包保持历史身份，新设计尚未进入运行代码。

开题机制材料：[问题与假设](开题准备/问题与假设.md)、[方法机制](开题准备/方法机制.md)、[主张—对照—反证](开题准备/主张—对照—反证.md)，已同步[整合开题稿](开题准备/开题报告_整合稿.md)。主阈值下两目标存在包含关系，前缀价值取决于能否节省后续取证成本；已有记录、数学推演和待验证假设分别标明。

本仓库研究实际策略更新对旧任务的影响，并构建按证据分配验证资源的系统。公开模型、数据、仿真和可租用 GPU 支撑独立主线；企业数据与机器人用于可选外部验证。

已完成首轮 OpenVLA-OFT/LIBERO 真实更新实验：零步核验通过，父模型、100/500 步候选成功数分别为 79/80、77/80、78/80，未更新父模型重复结果逐例一致。见[结果记录](experiments/pilot-20261010/summary.json)。当前仅有单父谱系探索证据，未验证方法的预测或预算优势；所有版本决策保持 `UNDECIDED`，尚未实现统计接受或完整状态恢复。标准库原型提供谱系、配对证据、成本和启发式预算计划。

第二轮首批对照已完成：[结果与停止决定](experiments/next_round/OBSERVATIONS.md)。新增两条训练分支和 480 次完整执行，发现一个固定池任务净下降 15 个百分点的探索候选；后续复核如下，尚未验证短程探测或预算方法。

[2026-10-11 局部复核](experiments/confirmation-20261011/RESULTS.md)完成 120 次正式执行与 24 次校准。两轮旧池逐例重现父模型19/20、候选16/20；新池为16/20与18/20，未重现净下降。证据支持特定初态上的可重复成功丢失，尚不支持任务整体的稳定退化。保持原执行语义的4进程校准约快2.6倍，仍未验证研究方法的预算优势。

[任务压力筛选](experiments/task-screen-20261011/RESULTS.md)新增132次父模型执行，冻结“开抽屉并放碗”：初筛7/10，两轮另一开发池均17/20且逐例稳定。[冻结任务父子比较](experiments/task-comparison-20261011/RESULTS.md)新增144次执行，两轮开发池父17/20、子19/20；确认池父18/20、子19/20，但仍观察到1次成功丢失和2次失败修复。子模型串行校准重复存在轨迹数值差异，因此正式比较使用串行。技术错误0，未新增训练。

[同一更新的多任务与条件变化](experiments/task-effects-20261011/RESULTS.md)统一展示保持、收益、损害及初态池差异。较难任务补齐覆盖，研究主线仍为多任务下的能力变化与有限预算验证。现有结果支持开题的问题与实验可行性；方法优势、多谱系泛化与部署接受仍未证明。开题前停止扩大实验网格，优先固定直接近邻差异、可检验假设与公平对照方案。

## 开题前收束与本地复现

[当前研究规格v0.2](研究设计/研究规格与决策总表_v0.2.md)、[历史v1协议](开题准备/最小研究协议_冻结版.md)、[本地无权重证据包](experiments/opening-20261011/README.md)、[复算覆盖报告](experiments/opening-20261011/reproduced/RESULTS.md)及[剩余缺口](开题准备/开题前收束与剩余缺口.md)为当前入口。复算保留107个来源、48个执行单元中的1316条记录，复现7个已观察单元并标出3个未测单元；重复、校准及历史错误单列，不作独立样本累计。

```sh
python3 scripts/reproduce_opening_evidence.py --output work/opening-reproduction
```

全部已访问材料含历史确认池只用于新方法开发；新最终测试族尚未预留。

## 开题准备入口

[开题准备材料](开题准备/README.md)包含综合文献综述、整合开题稿、原文核验、实验可行性计划和答辩要点。预计2026年11月1—15日开题，目标为2027年11月左右中期时核心研究基本完成；详细安排见[至中期进度计划](开题准备/进度计划_至中期.md)。学校格式后续适配。原有Astra稿件作为历史版本保留。

## 快速运行

在仓库根目录使用 Python 3.10 或更新版本，无需为核心包安装第三方依赖。`init`、`demo` 的工作区目录必须不存在；`--output` 也只写入新文件，避免覆盖已有证据或报告。

```sh
python -m policy_verification demo --workspace work/demo
python -m policy_verification validate --workspace work/demo
python -m policy_verification plan --workspace work/demo --parent demo-parent --child demo-child --strategy uniform --budget 10 --cost-unit seconds --output work/demo/plan_uniform.json
python -m policy_verification plan --workspace work/demo --parent demo-parent --child demo-child --strategy drift --budget 10 --cost-unit seconds --output work/demo/plan_drift.json
python -m policy_verification plan --workspace work/demo --parent demo-parent --child demo-child --strategy risk-uncertainty --budget 10 --cost-unit seconds --output work/demo/plan_risk.json
python -m policy_verification report --workspace work/demo --parent demo-parent --child demo-child --output work/demo/report.json
```

空工作区入口：

```sh
python -m policy_verification init --workspace work/new-study
```

工作区包含 `registry.json`、`evidence.jsonl`、`costs.jsonl`、`candidates.json`。计划只选择待测配对场景，不执行策略；预计成本覆盖父子两次执行。三种策略是可审计的启发式基线，输入分数尚未从真实模型计算，也没有证明预测或预算收益。详见 [数据契约](docs/data_contracts.md)。

## 导入已有 pilot 记录

准备显式绑定策略版本、父子关系及任务条件的 manifest，然后写入新的工作区：

```sh
python -m adapters.pilot_adapter --manifest work/run-bindings.json --output work/imported-pilot
python -m policy_verification validate --workspace work/imported-pilot
```

manifest 格式、来源要求与成本限制见 [适配器说明](adapters/README.md)。适配器导入 `run.json` 与 `episodes.jsonl`，只有汇总文件不足以形成证据；不自动推断策略版本、条件或配对关系。导入后的 `candidates.json` 为空，真实漂移与风险分数仍需按冻结协议另行生成。

## 研究与系统入口

| 文档 | 用途 |
|---|---|
| [研究框架](docs/research_framework.md) | 三项拟贡献、研究问题与创新边界 |
| [五模块架构](docs/architecture.md) | lineage、evidence、analyzer、scheduler、decision 的职责与边界 |
| [数据契约](docs/data_contracts.md) | 当前字段、配对规则、技术错误与成本口径 |
| [第二轮开发协议](experiments/next_round/PROTOCOL.md) | 回放与学习率矩阵、首批对照、短程探测门槛及全成本比较 |
| [实验矩阵](docs/experiment_matrix.md) | 正常更新、谱系留出、信号与预算基线、数据隔离 |
| [里程碑与当前状态](docs/milestones.md) | 实现、合成检查、真实核验和研究结论的区别 |
| [研究工作台](研究工作台.md) | 既有研究脉络与最新日期记录 |
| [首轮真实更新协议](研究设计/首轮真实策略更新实验协议_v0.1.md) | 已固定的 OpenVLA-OFT/LIBERO 首轮配置 |
| [G0—G4 与转向规则](研究设计/研究结果判定与转向规则_v0.1.md) | 正式结果门槛与允许表述 |

## 目录判断与版本接受

主线同时判断成功保持与净变化，分别报告违规发现、联合状态完成、阴性确认成本和未决。主阈值下净回归蕴含保持受损，不能将两事件当独立目标相加。目录判断限于规定参考表；版本接受需另行满足适用范围及统计协议。当前代码只提供描述和静态计划。

论文拟贡献分别为实际更新影响刻画、离线信号边界与有限闭环增量、预算验证系统。可证实的预测和成本收益需通过独立更新谱系上的 G2—G4；合成演示不打开这些门槛。

## 既有实验与验证

[实验验证目录](实验验证/README.md)保存 ALOHA 仿真接口探测。它使用固定控制序列，只支持已记录的物理状态重放结论。[VLA pilot](实验验证/vla_update_pilot/README.md)保留源码锁定、训练继承、固定输入比较和配对汇总入口；真实数据预处理、GPU 加载、零更新一致性及 500 步实际优化已于 2026-10-10 完成首轮验证。

两个入口与核心原型分别管理。核心包不下载大型权重、不安装 GPU 环境，也没有自动执行这些真实实验。已有 pilot 文件导入适配器负责将现有格式转入核心工作区，首轮 GPU 链路已核验；短程探测和预算分配效果仍待验证。适配器必须明确来源、策略内容、初态、执行配置及成本，禁止合成与真实记录混用。

## 软件检查

核心包和根目录测试使用标准库；既有 pilot 测试另需 NumPy 等运行依赖，安装入口见 [运行依赖](REQUIREMENTS.md)。

```sh
python -m unittest discover -s tests -v
python -m unittest discover -s 实验验证/vla_update_pilot/tests -v
```

[CI 配置](.github/workflows/verify.yml)覆盖 Python 3.10/3.12 的标准库测试与合成工作区检查。配置已写入不代表 GitHub Actions 已远程运行；软件检查也不能替代 G0 真实执行或 G1—G4 研究验收。软件检查结果与真实实验回执分别保存，不能用测试通过替代研究结论。
