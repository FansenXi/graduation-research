# 第三方来源与许可

本文件登记代码快照中已识别的适配和外部依赖。项目自身代码尚未单独声明许可。各项目的模型权重、数据和仿真资源需要分别获取，并按各自许可使用。

## Bench2Drive leaderboard：传感器属性

`src/trajectory_game/model_sensors.py` 将固定版本 [Bench2Drive leaderboard 传感器包装器](https://github.com/Thinklab-SJTU/Bench2Drive/blob/2645714eb1f3a100217928dd113093cae0779f36/leaderboard/leaderboard/autoagents/agent_wrapper.py) 中的 RGB、GNSS 和 IMU 属性改写为返回属性字典的函数；相应的独立检查在运行时读取外部上游文件。该子目录采用 [MIT 许可](licenses/bench2drive-leaderboard-MIT.txt)，原版权声明随许可保留。上游 `scenario_runner` 子目录另有 [MIT 许可](licenses/bench2drive-scenario-runner-MIT.txt)。

Bench2Drive 此固定版本的[仓库根许可](https://github.com/Thinklab-SJTU/Bench2Drive/blob/2645714eb1f3a100217928dd113093cae0779f36/LICENSE)为 CC BY-NC-ND 4.0；不得将根许可直接套用于带独立许可的子目录。使用或分发其余上游材料前应核对具体文件和适用条款。此代码快照不附带上游路线、基准数据或模型资源。

## SimLingo：速度计算适配

下列文件包含从固定版本 [SimLingo 的驾驶代理](https://github.com/RenzKa/simlingo/blob/743b243afd6cf5ff51b9fa1f8cac86f22d569684/team_code/agent_simlingo.py) 提取并改写的轨迹点目标速度计算，其余适配器代码用于本项目的输入、控制和记录。该上游版本采用 [Apache License 2.0](licenses/simlingo-APACHE-2.0.txt)，原文及其版权声明随快照保留：

- `batches/B002_methods_20261030/model_adapter.py`
- `batches/B024_control_game_20261031/model_adapter.py`
- `batches/B027_readiness_20261031/model_adapter.py`
- `batches/B028_learned_game_20261031/model_adapter.py`
- `batches/B029_contingency_20261031/model_adapter.py`
- `batches/B031_independent_game_20261031/model_adapter.py`
- `batches/B032_prediction_fallback_20261031/model_adapter.py`
- `batches/B034_independent_response_20261031/model_adapter.py`
- `batches/B034_independent_response_20261031/trajectory_game/model_adapter.py`
- `batches/B036_prior_fallback_20261031/model_adapter.py`
- `batches/B037_independent_transfer_20261031/model_adapter.py`
- `batches/B038_action_value_20261101/model_adapter.py`
- `batches/B039_stochastic_vru_20261102/trajectory_game/model_adapter.py`
- `batches/B067_n08_simlingo_auxiliary_20261103/release/model_adapter.py`
- `batches/B067_n08_simlingo_auxiliary_20261103/release/trajectory_game/model_adapter.py`
- `src/trajectory_game/model_adapter.py`

## 其他依赖

CARLA 的代码和资源分别适用其上游许可；Argoverse 2 的代码与数据适用不同条款。这里的来源登记不替代对新增复制文件、模型或数据的逐项核查。
