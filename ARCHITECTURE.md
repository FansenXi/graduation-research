# 软件结构

`src/trajectory_game/contracts.py` 定义角色状态、意图、计划和控制消息。`runtime.py` 按同步时钟读取反馈、调用角色策略、调度意图、生成运动、执行控制并记录结果。`configuration.py` 负责校验与装配；`carla_adapter.py` 连接仿真和相机。

行人纯视觉路径由 `role_vision.py`、`role_vision_adapter.py` 和 `PureVisualRolePolicy` 组成；行人只获得自身画面与自身信息。`motion.py` 和 `execution.py` 将已生效动作转换为控制，`evaluation.py` 以独立记录评价任务与接触。自车使用 SimLingo 模型适配器和原生控制。

行人动作记忆的下一项设计是区分模型提出、调度生效和实际执行，并消除重复查询产生的虚假动作历史。该设计及其实现进度以本机研究目录的 `batches/B098_action_memory_20261110/architecture.md` 为准。

CARLA、SimLingo、视觉模型和动捕片段须分别取得并遵守上游许可；分支不携带这些资源。服务器地址、数据位置和设备选择由本地运行配置提供，研究环境以本机交接文件为准。
