# 运行依赖

可复现的 Python 包版本清单位于 [`实验验证/requirements.lock.txt`](实验验证/requirements.lock.txt)。建议使用 Python 3.12：

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r 实验验证/requirements.lock.txt
```

其中包含 ALOHA/MuJoCo 探测脚本所需的 Gymnasium、gym-aloha、MuJoCo、NumPy、Pillow 等包。虚拟环境目录 `.venv` 不纳入版本控制。

VLA 更新试验还需要按 `实验验证/vla_update_pilot/README.md` 和 `RUNBOOK.md` 准备上游 OpenVLA-OFT 源码、预训练模型与 LIBERO 数据。GPU 训练需要兼容的 NVIDIA 驱动、CUDA/PyTorch 组合；大型模型和数据集不属于 pip 依赖，也未存放在本仓库内。
