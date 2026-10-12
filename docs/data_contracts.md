# 工作区数据契约与审计规则

2026-10-11同步覆盖入口；核心字段保持第一版。第一版使用 JSON/JSONL 和 Python 标准库。字段对应 `policy_verification` 当前接口；后文“后续扩展”不代表已实现。

## v0.2研究语义与当前接口

[研究规格v0.2](../研究设计/研究规格与决策总表_v0.2.md)新增原成功丢失率L=n10/(n11+n10)，保留当前q_loss=n10/n的无条件含义。有限目录补全界限及双目标状态尚未由核心实现；当前报告仍为UNDECIDED。核心字段与历史回执不因文档升级改变。

## 文件与用途

| 文件 | 顶层结构 | 用途 |
|---|---|---|
| `registry.json` | `schema_version: 1`、`policies` 列表 | 策略身份、版本内容哈希与父子关系 |
| `evidence.jsonl` | 每行一个执行证据对象 | 正常任务结果、技术错误与来源 |
| `costs.jsonl` | 每行一个成本事件对象 | 按单位分离的实际成本账本 |
| `candidates.json` | `schema_version: 1`、`candidates` 列表 | 待执行配对测试与启发式分数 |

`demo` 写入人工构造记录，其 `evidence_kind` 标明合成来源；父子比较混用真实与合成来源会被拒绝，计划只选择与该更新来源相符的候选。策略、初态及执行配置哈希使用 SHA-256。哈希检查与引用一致性不证明物理执行正确，G0 仍需真实运行核验。

## 策略登记

`policies` 的每项包含 `policy_id`、`policy_sha256`、`parent_policy_id`、`evidence_kind`、`metadata`。

`policy_id` 是工作区内唯一身份，`policy_sha256` 标识策略内容，`parent_policy_id` 连接更新来源；根策略该字段可为 `null` 或省略。`metadata` 可保存训练描述，但第一版不以自由文本自动验证训练真实性、曝光量或模型组件完整性。正式实验需要进一步记录模型各组件、归一化统计、训练分支、更新步数、训练数据与上游版本。

同一分支 checkpoint 和同一父版本后代不能当作独立谱系。登记关系为留出分析提供基础，但第一版 CLI 没有训练/测试划分器，也不自动证明跨谱系泛化。

## 执行证据

每条记录包含以下字段：

| 字段组 | 字段 | 语义 |
|---|---|---|
| 身份 | `evidence_id`、`policy_id`、`policy_sha256` | 唯一执行证据，明确实际策略内容 |
| 评测单元 | `task`、`condition` | 任务与工作条件定义 |
| 配对场景 | `initial_state_id`、`initial_state_sha256`、`seed` | 实际初态内容与随机性信息 |
| 执行协议 | `execution_config_sha256` | 动作、观测与执行配置身份 |
| 结果 | `status`、`success`、`error` | 分离正常成功/失败与技术错误 |
| 来源 | `evidence_kind`、`provenance` | `real` 或 `synthetic` 来源及追溯信息 |

父子配对要求任务、条件、初态身份与哈希、种子及执行配置匹配。仅使用相同随机种子不足以证明初态相同。无法匹配或含技术错误的记录单独报告，不进入正常成功转移比例。`status` 只允许 `success`、`failure`、`error`，其 `success` 对应为 `true`、`false`、`null`；`error` 状态需要非空错误文本。技术错误不能用 `success: false` 冒充策略任务失败。初态 ID 的整数与字符串类型保留区别，`0` 与 `"0"` 不视为同一身份。

对有效配对池记录 `n11` 成功保持、`n10` 旧成功丢失、`n01` 旧失败修复、`n00` 失败保持。令 `n` 为有效配对数，报告 `q_loss = n10/n`、`q_gain = n01/n`、`delta = (n01-n10)/n`。这些是有限池的描述值，不是部署总体概率、置信区间或正式回归标签。

正式回归、非劣和未决的语义见 [结果规则](../研究设计/研究结果判定与转向规则_v0.1.md)。第一版报告始终输出 `UNDECIDED`，未实现该规则中的区间计算及统计判断。

报告保留 `source_receipts` 和 `source_receipt_completeness`（`complete`、`incomplete`、`unknown`）。`observed_pair_complete` 只描述已出现记录的配对完整性；来源回执标记未完成时，`complete` 不能为真。核心CLI即使所有已观察配对完整，也没有核验完整协议规定的任务与初态池覆盖。[开题复算入口](../experiments/opening-20261011/README.md)按冻结研究清单检查预期案例并显示未测单元；此功能暂未接入通用核心CLI。

## 成本事件

`provenance` 为有限 JSON 对象，建议保存源文件哈希和运行凭据；代码不从其自由文本推断证据有效性。

每条成本记录包含 `cost_id`、`scope_id`、`category`、`amount`、`unit`、`evidence_kind`、`policy_id`、`provenance`。`category` 为非空字符串，没有固定枚举。同一 `scope_id`、同一 `unit` 只保留一个计入账本的事件，防止同一范围的总成本重复相加。

预算单位为 `seconds`、`env_steps` 或 `inference_queries`。三种单位分别汇总，不能直接相加。真实导入以一次执行的总墙钟成本计入；若记录分项与总项，必须先确定互斥记账口径，不能把总时间与其各分项再次相加。训练另设范围，不混入验证预算。

历史成本账本为空时，`totals_by_evidence_kind_and_unit` 是空对象，不写入数值零。当前 CLI 展示历史账本与增量计划成本；缺少实际成本时报告不完整，不能把缺失解释为零成本。它不证明历史证据免费，也不实现自动测量模型加载、复位、推理、写盘等全部分项。G4 实验仍要收集完整成本，并分别报告从零开始总成本与历史可复用时的增量成本。

## 待测候选

每项包含 `candidate_id`、`parent_policy_id`、`child_policy_id`、`task`、`condition`、`initial_state_id`、`initial_state_sha256`、`seed`、`execution_config_sha256`、`estimated_cost`、`cost_unit`、`drift_score`、`risk_score`、`uncertainty_score`、`evidence_kind`、`provenance`。

这里的 candidate 是一项待测场景，不是另一个策略版本。分数绑定明确的 `parent_policy_id` 与 `child_policy_id`，`plan` 的 `--parent`、`--child` 必须匹配该更新，登记校验要求子策略的直接父关系成立，规划只选该精确更新的候选，禁止跨无关更新复用分数。`estimated_cost` 覆盖该场景父子两次执行的增量总成本。计划不会执行模型或自动回传证据。第一版也不从真实策略计算三个分数；它读取输入分数执行启发式比较。

- `uniform`：优先平衡已选任务与条件的数量。
- `drift`：按漂移分数降序。
- `risk-uncertainty`：按风险与不确定性分数乘积降序。

省略的分数默认占位值 0，计划附来源警示；它不能解释为测量得到的零漂移或零风险。候选 `evidence_kind` 缺省为 `real`，合成示例显式标识 `synthetic`，规划要求与父子策略来源匹配。风险与不确定性乘积只是示例启发式：高风险但低不确定性的候选也可能被排到后面，需要在发现与接受目标下分别检验。分数是调度输入，不能称为经过校准的回归概率或统计置信度。预算计划与方法研究需分别检验。

## 后续扩展

真实研究还需要冻结并保存训练/历史/开发/探索/确认用途、谱系留出清单、初态池采样协议、专家标签权限、关键区间版本、模型组件哈希及零更新核验报告。短程探测另需状态恢复覆盖清单与恢复核验证据。

正式决策需要容忍幅度、采样与配对假设、统计分析、追加样本与停止规则、多单元整体判断及已消耗预算。以上均为后续协议与实现项，不能仅向 `metadata` 写入“通过”就视为 G0—G4 已满足。

## 既有 pilot 导入

核心 `init`、`demo` 拒绝任何已存在目录，输出报告和计划拒绝已存在文件。已有证据保持原样；重试记录需使用单独工作区或明确的新执行身份，不能覆盖同一策略/场景记录。

`python -m adapters.pilot_adapter --manifest MANIFEST --output NEW_WORKSPACE` 导入现有 `run.json` 和 `episodes.jsonl`；`summary.json` 等汇总不足以单独形成证据。manifest 显式绑定 `policy_id`、`version_id`、任务对应条件及子策略父关系；相对运行目录以 manifest 所在目录解析。示例与边界见 [适配器说明](../adapters/README.md)。

导入使用实际记录中的哈希与版本检查，技术错误保留 `success: null`，不凭汇总或种子编造配对。当前只记入可用的总墙钟秒数；时间缺失保持不可用，分项时间只作元信息。固定输入漂移及风险候选不自动导入，输出 `candidates.json` 为空。文件导入检查与真实模型、GPU 端到端核验分别报告。
