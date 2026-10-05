# 公开仿真接口核验

2026-09-30。核验内容为 ALOHA 仿真载入、同种子重放和物理状态恢复。

脚本使用固定控制序列，尚未载入训练策略、估计任务成功率或研究回归预测。该接口探测与综述/实验中的算法结果分别保存。

## 运行与结果

实际环境：Windows 11，Python 3.12.11；gym-aloha 0.1.4、gymnasium 1.3.0、MuJoCo 3.8.1、dm-control 1.0.41、NumPy 2.5.3。完整依赖见 [requirements.lock.txt](C:/Users/VanSun/Desktop/毕业设计/实验验证/requirements.lock.txt)。Python 环境位于实验目录内，没有安装进全局环境。

| 环境 | 每次重放步数 | 循环步速 | 同种子轨迹最大差异 | 恢复物理状态后 20 步分支最大差异 |
|---|---:|---:|---:|---:|
| AlohaTransferCube-v0 | 60 | 196.5 步/秒 | 0 | 0 |
| AlohaInsertion-v0 | 60 | 188.6 步/秒 | 0 | 0 |

初态种子为 1701，动作维度 14，保存图像为 480 × 640 × 3。表中差异比较的是模拟器物理状态数组，步速包括环境内部相机渲染，没有策略推理，也不是重复测量得到的稳定性能指标。

## 重建命令

在项目根目录使用 PowerShell。已有 `.venv` 时直接运行最后一条；下列前两条用于建立和同步独立环境。

```powershell
uv venv --python 3.12 '实验验证/.venv'
uv pip sync --python '实验验证/.venv/Scripts/python.exe' '实验验证/requirements.lock.txt'
& '实验验证/.venv/Scripts/python.exe' -X utf8 '实验验证/probe_aloha.py'
```

脚本和原始结果：

- [probe_aloha.py](C:/Users/VanSun/Desktop/毕业设计/实验验证/probe_aloha.py)
- [aloha_probe.json](C:/Users/VanSun/Desktop/毕业设计/实验验证/results/aloha_probe.json)
- [TransferCube 初态图像](C:/Users/VanSun/Desktop/毕业设计/实验验证/results/transfer_cube.png)
- [Insertion 初态图像](C:/Users/VanSun/Desktop/毕业设计/实验验证/results/insertion.png)

## 恢复状态的范围

脚本恢复 `mjSTATE_INTEGRATION` 并调用 `mj_forward`。尚未恢复策略观测历史、随机生成状态、动作块缓存和 Gym/任务封装器的全部内部状态。因此，它只支持本次物理分支重放的结论；学习策略的阶段级探测需要另作完整系统状态核验。

当前 Windows XML loader 无法从中文实验目录载入包内资源，脚本复制资源到 `C:/Users/VanSun/AppData/Local/Temp/codex_embodied_policy_probe/gym_aloha_assets_0_1_4` 后运行。包内原始资源保留，临时资源仅用于本次仿真载入。

## 公开元信息读取

[resource_audit.py](C:/Users/VanSun/Desktop/毕业设计/实验验证/resource_audit.py) 使用 Python 标准库读取 ACT 模型与 ALOHA 数据的公开元信息，包括版本、文件大小和数据格式；没有下载权重、演示或媒体。输出为 [public_resource_audit.json](C:/Users/VanSun/Desktop/毕业设计/实验验证/results/public_resource_audit.json)。

```powershell
& '实验验证/.venv/Scripts/python.exe' -X utf8 '实验验证/resource_audit.py'
```

OFT、openpi、LIBERO 和 VLN 执行尚未在这里核验。各路线的研究角色见 [公开资源方案](C:/Users/VanSun/Desktop/毕业设计/研究设计/公开实验资源与更新数据方案.md)。
