# 行人响应与轨迹博弈代码

`CORE_MODEL.md` 给出行人响应、类型概率更新、自车约束求解和策略学习的数学定义。`wayformer/research/pedestrian_interaction/` 保存行人行为评测、数据适配、响应模型、四类场景和闭环评价代码。`batches/` 中的少量程序和配置是当前四类闭环及评价器登记使用的共享依赖，路径和文件哈希保持原值。

行人研究源码与服务器个人分支的提交 `8f897bf88c7a5a1edbdf6ed6f2e9bda01d74863b` 对齐。另有三份原先未提交的训练草稿：`configs/pedestrian_train_v1.json`、`training/prepare_training.py` 和 `training/train_pedestrian.py`。它们保留在原位置，供后续审查；当前并未启动训练。

本目录只同步研究代码和必要配置。数据、模型权重、逐帧结果及上游 Peanut／Wayformer 工程不在此快照中。依赖上游模型、特征生成器或真实数据的入口，需要在有相应权限的环境中准备这些资源，并按实际位置提供路径。复现正式结果还需要原批次保存的输入、冻结版本和运行协议。
