# 轨迹博弈研究代码

本分支保存 CARLA 轨迹博弈研究的源码、测试和技术文档。自车基线使用开源 SimLingo，行人等参与者通过独立观察、决策、调度和运动执行形成闭环。

`src/trajectory_game/` 是共享运行器与角色模块；`batches/` 保存按实验批次组织的脚本；`tools/` 保存研究管理工具。早期批次代码保留其原有接口，运行前需要准备对应配置和开源资源。两份合成场景配置专供 CPU 测试。

本分支不保存实验结果、录像、模型权重、原始数据、服务器凭据或内部数据。文件来源及哈希见 `SOURCE_MANIFEST.json`。研究过程和本机运行状态保存在独立研究目录；会话开始前按 `AGENTS.md` 读取交接入口。

在项目根目录可运行以下 CPU 检查：

```powershell
python -m unittest discover -s batches/B095_pedestrian_decision_20261110/tests -v
python batches/B045_modular_mvp_20261102/tools/check_cpu_behavior.py
python -m unittest discover -s batches/B098_action_memory_20261110/tests -p test_action_memory.py -v
python -m unittest discover -s batches/B098_action_memory_20261110/tests -p test_runner_clock.py -v
python -m unittest discover -s batches/B098_action_memory_20261110/tests -p test_policy_executed.py -v
```

CARLA 和模型实验需要按 [ARCHITECTURE.md](ARCHITECTURE.md) 准备环境与配置。
