# Linux GPU 上的首轮执行顺序

2026-09-30。以下为执行命令模板；具体完成状态与结果以每次运行的 JSON 回执为准。示例绝对路径须按实际机器替换。先按 README 固定仓库和依赖，再下载 source_lock.json 中指定 revision 的模型与数据。原模型留存，加载使用可写副本；所有输出目录必须是新的目录。

## 1. 环境与数据

2026-10-10 实机发现：默认 1,024 个文件描述符不足以完成多轮 LIBERO 评测，会先出现网格资源读取失败，再出现 `Too many open files`。启动评测和训练前，在同一个 shell 中将进程软上限提高到现有硬上限（本次为 65,535）；这不会修改系统全局设置。项目运行层现已对 LIBERO 重置设置最多 32 次 `RandomizationError` 重试，并透出其他技术异常，避免上游无限循环隐藏错误。失败运行应保留，修复后完整重跑，不能把技术错误算作策略失败。

```bash
ulimit -Sn "$(ulimit -Hn)"
```

```bash
export PILOT_ROOT=/workspace/vla_update_pilot
export OFT_ROOT=/workspace/openvla-oft
export PYTHONPATH="$PILOT_ROOT:$OFT_ROOT:$PYTHONPATH"
export WANDB_MODE=disabled
export MUJOCO_GL=egl
cd "$OFT_ROOT"
python "$PILOT_ROOT/prepare.py"
python "$PILOT_ROOT/export_episodes.py" \
  --dataset-dir /workspace/data/libero_goal_no_noops/1.0.0 \
  --output /workspace/data/pilot_episodes
```

导出器只读现有 TFDS，不下载数据；按完整轨迹内容哈希划分验证集，每个任务保留约 20%。失败会留下未完成导出目录，应查看错误并用新目录重试。先检查输出中各任务的演示数、图像朝向、动作符号和状态维度。公开父模型可能训练过这些演示，此划分只隔离本次更新。

## 2. 父策略执行与历史输入

```bash
python "$PILOT_ROOT/evaluate.py" \
  --repo "$OFT_ROOT" --checkpoint /workspace/models/parent-goal \
  --partition history --capture-inputs --output /workspace/results/parent-history
```

执行四项任务的初态 [0,10)，保存 episodes.jsonl、run.json 和 bank.json。逐条检查技术错误，检查父策略表现是否合理。历史 bank 同时保留正常成功和失败的轨迹；技术错误轨迹不会用于零更新检查。推理时传入独立观测副本，避免官方函数原地修改状态。

## 3. 保存零步子版本

finetune_pilot.py 已由固定源码生成；若改变生成器，先用新文件名重新生成并检查差异。零步与真实训练必须使用同一生成文件及相同初始化设置。

```bash
torchrun --standalone --nnodes 1 --nproc-per-node 1 "$PILOT_ROOT/finetune_pilot.py" \
  --vla_path /workspace/models/parent-goal \
  --dataset_name libero_goal_no_noops \
  --pilot_manifest /workspace/data/pilot_episodes/manifest.json \
  --run_root_dir /workspace/runs --run_id_override zero-init \
  --pilot_prepare_only True --pilot_component_step 50000 --pilot_seed 1701 \
  --use_l1_regression True --use_diffusion False --use_film False \
  --num_images_in_input 2 --use_proprio True --use_lora True \
  --lora_rank 32 --lora_dropout 0 --image_aug False --use_val_set False \
  --batch_size 1 --grad_accumulation_steps 8 --learning_rate 5e-5 \
  --max_steps 500 --pilot_save_steps 100,500 --pilot_replay_fraction 0.25 \
  --save_latest_checkpoint_only False --merge_lora_during_training True
```

保存到 `/workspace/runs/zero-init--0_chkpt`，包含合并权重、父动作头、本体投影器、固定归一化和 pilot_receipt.json。代码检查新 LoRA 的 B 矩阵全零，随后还需下面的实际行为检查。

## 4. 零更新行为检查

父策略在同一 bank 上独立运行两次，再运行零步子版本。默认在每条历史轨迹中均匀取最多两处输入；需要覆盖四项任务，每项至少两处。此检查不使用探索或预留确认初态。

```bash
python "$PILOT_ROOT/predict_bank.py" --repo "$OFT_ROOT" \
  --checkpoint /workspace/models/parent-goal \
  --bank /workspace/results/parent-history/bank.json --output /workspace/results/parent-pred.npz
python "$PILOT_ROOT/predict_bank.py" --repo "$OFT_ROOT" \
  --checkpoint /workspace/models/parent-goal \
  --bank /workspace/results/parent-history/bank.json --output /workspace/results/parent-repeat.npz
python "$PILOT_ROOT/predict_bank.py" --repo "$OFT_ROOT" \
  --checkpoint /workspace/runs/zero-init--0_chkpt \
  --bank /workspace/results/parent-history/bank.json --output /workspace/results/zero-pred.npz
```

先查看同版本误差，记录选择数值容差的依据，在查看子版本误差前固定容差。下面 `0.0001` 仅为命令示例，不是已经验证的 BF16 容差；不得为了使子版本通过而放宽它。

```bash
python "$PILOT_ROOT/compare_predictions.py" \
  --parent /workspace/results/parent-pred.npz \
  --child /workspace/results/parent-repeat.npz --output /workspace/results/parent-noise.json
python "$PILOT_ROOT/compare_predictions.py" \
  --parent /workspace/results/parent-pred.npz \
  --parent-repeat /workspace/results/parent-repeat.npz \
  --child /workspace/results/zero-pred.npz \
  --zero-gate --atol 0.0001 --output /workspace/results/zero-gate.json
```

原始动作与实际控制命令均需通过，同版本重复也需满足容差。失败返回非零退出码。报告绑定父模型、数据清单、训练代码、辅助代码、pilot.json 与初始化设置；这些发生变化后需重新检查。真实 GPU 尚未运行，因此当前没有可供训练使用的通过报告。

## 5. 真正更新与配对评测

第 3 步命令将 `--run_id_override` 改为 `update-r25`，将 `--pilot_prepare_only` 改为 `False`，增加 `--pilot_gate_report /workspace/results/zero-gate.json`。其余初始化参数保持一致。此时从原父模型重新构建同一零增量初始化，并在第 100、500 个完整优化步后保存。

每个保存点记录实际任务和轨迹采样次数，检查总曝光是否等于优化步数×有效 batch。这里的 25% 是随机采样概率，实际比例看记录；优化器使用新状态，不声称恢复了原训练过程。

```bash
python "$PILOT_ROOT/evaluate.py" --repo "$OFT_ROOT" \
  --checkpoint /workspace/models/parent-goal \
  --partition exploratory_evaluation --output /workspace/results/parent-explore
python "$PILOT_ROOT/evaluate.py" --repo "$OFT_ROOT" \
  --checkpoint /workspace/runs/update-r25--100_chkpt \
  --partition exploratory_evaluation --output /workspace/results/child100-explore
python "$PILOT_ROOT/summarize.py" \
  --parent /workspace/results/parent-explore/episodes.jsonl \
  --child /workspace/results/child100-explore/episodes.jsonl \
  --output /workspace/results/child100-summary.json
```

500 步版本同样执行。父结果可复用。不同初态哈希、执行配置、漏项或重复项会拒绝比较。技术错误单列，汇总标记 complete=false；先修复并保留重跑记录，再作完整池内比较。计时列有包含关系，不应相加；run.json 提供实际墙钟总时间和模型加载时间。

## 6. 离线信号

对父和两个子版本，使用同一历史 bank 运行 predict_bank.py，再使用 compare_predictions.py（不加 --zero-gate）。结果包括归一化与原始机械臂动作差异，以及执行夹爪命令分歧。默认只取每轨迹两处，正式信号比较需预先约定采样数量；`--max-per-trace 0` 读取全部记录的决策点。

将 `--bank ...` 替换为 `--manifest /workspace/data/pilot_episodes/manifest.json`，可对相同验证演示的完整 8 步窗口计算专家参照误差前后变化。该接口尚未实施 CI-MSE 的关键区间标注或局部时间规整，不应将输出命名为 CI-MSE。

零步检查、训练运行、完整任务结果与离线信号各自留存。第一轮只用于查看变化和具体误判案例；跨谱系预测、短程探测和预算选择仍需后续实验。
