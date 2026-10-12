# 已记录 pilot 结果导入

适配器只读取现有结果，不导入模型、NumPy、PyTorch 或仿真环境，不执行 GPU 推理。
2026-10-10 已将首轮真实父模型与两个候选的 240 条执行记录导入核心工作区，完成身份、谱系、成本与配对结果检查。导入报告复现 100 步候选两次成功丢失、500 步候选两次丢失一次修复；这验证数据接入，不验证风险预测或预算分配收益。

接受 `实验验证/vla_update_pilot/evaluate.py` 输出目录中的 `run.json` 和
`episodes.jsonl`。`summarize.py` 输出的任务汇总缺少逐次初态哈希和执行身份，
不能据此重建配对证据。`compare_predictions.py` 的固定输入信号暂未导入；
候选测试的漂移、风险和不确定度分数仍需另行提供，不代表已验证的风险预测器。

先准备明确的绑定文件。以下名称是格式示例，须替换为实际策略版本、任务条件及路径。
`policy_id` 表示不可变版本，`version_id` 是调用方明确提供的版本标记。
父子谱系只能来自显式的 `parent_policy_id`，不会根据目录名、行顺序或结果推断。

```json
{
  "runs": [
    {
      "run_directory": "../results/parent-evaluation",
      "policy_id": "parent-v1",
      "version_id": "recorded-parent-checkpoint",
      "conditions": {
        "put_the_bowl_on_the_plate": "official_nominal_pool",
        "put_the_cream_cheese_in_the_bowl": "official_nominal_pool",
        "put_the_bowl_on_the_stove": "official_nominal_pool",
        "put_the_wine_bottle_on_the_rack": "official_nominal_pool"
      },
      "evidence_kind": "real"
    },
    {
      "run_directory": "../results/child-evaluation",
      "policy_id": "child-v1",
      "version_id": "recorded-child-checkpoint",
      "parent_policy_id": "parent-v1",
      "conditions": {
        "put_the_bowl_on_the_plate": "official_nominal_pool",
        "put_the_cream_cheese_in_the_bowl": "official_nominal_pool",
        "put_the_bowl_on_the_stove": "official_nominal_pool",
        "put_the_wine_bottle_on_the_rack": "official_nominal_pool"
      },
      "evidence_kind": "real"
    }
  ]
}
```

合成样本必须标为 `synthetic`。路径以绑定文件所在目录为基准。每次导入的绑定必须包含
全部所引用的父策略；同一 `policy_id` 的多次运行合并暂不支持。

在仓库根目录运行：

```bash
python3 -m adapters.pilot_adapter --manifest /path/run-bindings.json --output /path/new-workspace
python3 -m policy_verification validate --workspace /path/new-workspace
python3 -m unittest discover -s tests -p 'test_pilot_adapter.py' -v
```

新工作区包含 `registry.json`、`evidence.jsonl`、`costs.jsonl` 和空的 `candidates.json`。
适配器先在临时目录校验完整工作区，随后创建输出目录；现有目录即使为空也拒绝覆盖。
输入结果文件保持原样，输出记录保留输入文件的 SHA256、绝对路径、行号和原始字段。
记录错误时保留 `status=error`、`success=null` 和错误原文。

每条记录必须包含策略哈希、执行配置哈希、任务、明确的条件、初态编号、初态哈希和种子。
策略及执行哈希必须与运行回执相符，执行对象的内容哈希也会校验。回执如包含组件哈希清单，
其摘要必须与策略哈希一致。验证只确认记录内部一致性，没有重新读取模型权重或初态池。
运行回执的 `completed=false` 仍会保留，导入操作不会补齐缺失评测或宣称运行完成。

成本只导入回执中的顶层 `wall_seconds`，包括加载和准备过程。逐轨迹耗时及
`model_load_seconds` 保留在元数据中，不能额外累加，因为这些计时范围有重叠。
没有 `wall_seconds` 时，成本列表为空且 `wall_cost_status=unavailable`，不能理解为零成本。
这些结果用于固定池的描述性比较，导入本身不产生接受或发布结论。
