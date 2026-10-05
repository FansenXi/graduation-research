# OpenVLA-OFT 首轮更新实验准备包

状态：implemented_cpu_tested_gpu_unverified，2026-09-30。训练继承、任务/初态评测、固定输入比较和结果汇总已有实现，通过本地合成测试。尚未下载模型张量或演示、安装 VLA 环境、运行真实推理或微调。GPU 执行按用户意愿未来安排。

- `pilot.json`：任务、初态划分、固定执行参数和拟议训练配置。
- `source_lock.json`：OFT/LIBERO 提交、模型 revision、源文件 URL 与 SHA256。
- `upstream/`：只读原始源码及小型模型配置缓存，不是完整可运行仓库。
- `prepare.py`：仅用 Python 标准库检查准备包，生成未来的官方父策略烟雾测试命令。
- [实验协议](C:/Users/VanSun/Desktop/毕业设计/研究设计/首轮真实策略更新实验协议_v0.1.md)：数据权限、指标、对照与成本。
- [接口核验记录](C:/Users/VanSun/Desktop/毕业设计/研究记录/07_首轮实验接口核验与准备.md)：训练及评测改造边界。
- [Linux 执行顺序](C:/Users/VanSun/Desktop/毕业设计/实验验证/vla_update_pilot/RUNBOOK.md)：从导出数据到零步检查、微调、配对评测的命令。
- `export_episodes.py`、`pilot_data.py`：真实 RLDS 到逐轨迹清单、固定父归一化和采样计数。
- `build_training_entry.py`、`finetune_pilot.py`：从固定源码生成的训练入口，独立加载父组件，正确按优化步保存。
- `evaluate.py`、`pilot_core.py`：指定任务与初态，分别记录正常成功、正常失败、技术错误；可采集历史输入。
- `predict_bank.py`、`compare_predictions.py`：固定输入上的版本比较、专家误差和零更新检查报告。
- `summarize.py`：配对成功丢失/修复、净变化及耗时汇总。
- `verify_local.py`：运行本地检查并保存结果；所有合成样本均为临时测试数据。

## 现在可执行的检查

在本目录运行 `python prepare.py`。检查源文件哈希、任务名、官方命令行字段、模型组件元信息、归一化键以及计划分组是否重叠。通过不代表 GPU、库兼容性或模型行为已经验证。

## 未来的父策略烟雾测试

在 Linux 中准备完整 OFT 与 LIBERO 仓库，检出 source_lock.json 记录的提交。按所缓存的官方 SETUP.md 与 pyproject.toml 建立独立 Python 3.10 环境。PyTorch、CUDA 和 Flash Attention 的安装需按届时 GPU 驱动核验；transformers 与 dlimp 是作者 fork，其提交也记录在 source_lock.json 的 dependencies 中。

通过 Hugging Face `snapshot_download` 下载 parent.repo_id 对应的固定 revision，写入独立工作副本。保存下载记录及组件哈希；官方加载代码可能同步模型 Python 文件和 config，原始模型文件与执行副本需分别记录。合并权重已经包含原适配器效果，不要再次将仓库中附带的旧 LoRA 合并到该权重上。

用实际 Linux 目录替换以下三个参数（此命令只打印，不执行）：

```bash
python prepare.py \
  --repo-dir /workspace/openvla-oft \
  --parent-dir /workspace/models/parent-goal \
  --output-dir /workspace/results/parent-smoke
```

生成的命令在 OFT 仓库根目录执行，并设置 `WANDB_MODE=disabled`、`MUJOCO_GL=egl`。它使用官方评测器，对全套 10 项任务各运行 1 个初态，用于确认模型和环境链路。官方程序还保存视频并可能把执行异常留作失败，必须检查日志里的 `Episode error`；此结果不可作为研究中的正式父子比较。

## 训练入口的当前边界

适配入口把父动作头与 proprio projector 的加载从 resume 分离出来，主干使用已经合并的父模型，创建初始增量为零的新 LoRA 和新优化器。`--pilot_prepare_only True` 只保存零步版本；正常训练需要通过绑定父模型、数据清单、实现代码和初始化设置的零更新检查报告。

首轮数据入口采用固定评测式图像缩放/中心裁剪，关闭随机增强；只采样完整的 8 动作窗口，暂不补齐轨迹末尾不足 8 步的窗口。它是可控的小规模更新实现，尚未声称复现原论文完整训练配方。原始 RGB、动作及本体状态必须在 GPU 首轮前核验方向和尺度。

运行包限制为单 GPU、L1 动作头、双图像、本体输入、无 FiLM。当前把四任务训练数据载入主机内存，实际规模和吞吐量需测量。阶段恢复、短程闭环探测、关键区间标注/时间对齐、跨谱系泛化和序贯接受规则仍未实现。

`training_design.ready_to_execute=false` 表示 GPU 和真实数据端到端验证尚未通过。已有脚本可在配置好的环境运行，不代表已验证模型输出。固定初态结果按池内描述汇总，不给发布通过结论；存在技术错误时明确标记不完整，不能只比较有效子集后宣称保持。
