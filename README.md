# 轨迹博弈研究代码

本分支保存 CARLA 轨迹博弈研究的源码、测试和技术文档。自车基线使用开源 SimLingo，行人等参与者通过独立观察、决策、调度和运动执行形成闭环。

`src/trajectory_game/` 是共享运行器与角色模块；`batches/` 保存按实验批次组织的脚本；`tools/` 保存研究管理工具。早期批次代码保留其原有接口，运行前需要准备对应配置和开源资源。随代码提供的合成配置用于 CPU 测试。

历史脚本中的服务器地址、设备标识、路径和运行约束记录的是旧实验环境；相应配置和实验材料不随代码快照提供。复跑历史实验前须核对本地资源、授权和对应研究记录，当前实验资源以研究目录的 `AGENTS.md` 和中心调度为准。

本分支不保存实验结果、录像、模型权重、原始数据、服务器凭据或内部数据。文件来源及哈希见 `SOURCE_MANIFEST.json`。研究过程和本机运行状态保存在独立研究目录；会话开始前按 `AGENTS.md` 读取交接入口。

代码分支的CI运行CPU回归，并按目标分支基线检查改动和疑似重复。可用 `python -m pip install -r tools/engineering_quality_requirements.txt` 安装检测器，再运行 `python tools/engineering_quality.py check --base <提交> --require-duplicate-scan`。提交前检查模板位于 `tools/hooks/pre-commit`。

提交钩子默认调用 PATH 中的 `python3`；需要使用其他解释器时，设置 `ENGINEERING_PYTHON` 指向该解释器。所选解释器不可用时提交检查会失败。

在项目根目录可运行以下 CPU 检查：

```powershell
python -m unittest discover -s batches/B095_pedestrian_decision_20261110/tests -v
python batches/B045_modular_mvp_20261102/tools/check_cpu_behavior.py
python -m unittest discover -s batches/B098_action_memory_20261110/tests -p test_action_memory.py -v
python -m unittest discover -s batches/B098_action_memory_20261110/tests -p test_runner_clock.py -v
python -m unittest discover -s batches/B098_action_memory_20261110/tests -p test_policy_executed.py -v
python -m unittest discover -s batches/B100_game_scenarios_20261110/tests -p test_phase2.py -v
python -m unittest discover -s batches/B104_response_methods_20261117/tests -v
```

B100 检查需要 `ripgrep`（`rg`）枚举历史文件，并始终运行合成场景测试。验证研究场景配置的单独测试需要完整研究检出中的 `batches/B100_game_scenarios_20261110/configs/scenario_cards.json`；代码快照不包含该配置，缺少时该项会显示为跳过。GitHub Actions 在 Ubuntu 运行环境中安装 `ripgrep` 后执行测试。

`batches/B104_response_methods_20261117/tools/paired_evaluation.py` 检查预注册配对、分组、评价窗口和外部核验结论，调用者须独立验证实际证据；模块本身不认证原始记录。`response_methods.py` 用合成快照比较响应与风险，仅供 CPU 原型检查，不表示已接入视觉、控制器、仿真或开源模型。新增文件的中心研究来源及哈希见 `SOURCE_ORIGINS.json`。

CARLA 和模型实验需要按 [ARCHITECTURE.md](ARCHITECTURE.md) 准备环境与配置。

运行器组件及其边界见 `docs/shared_runtime_primitives.md`。旧启动器继续调用更新后的 `gpu_evidence.py`，但未传入新增的可选启动标记参数；新增的 `client_results.py` 和 `process_lifecycle.py` 尚未接入启动器。本次没有更新启动器或资源策略。CPU 测试使用合成值，源码与测试来源见 `SOURCE_SHARED_RUNTIME.json`。

渲染器身份记录缺少核心字段或包含格式错误的标记摘要时，登记和清理均会拒绝该记录；旧启动器使用的完整无标记记录仍受支持。
