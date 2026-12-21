# 基于执行反馈的具身策略适应方法研究与实现

> [脉络 Mailuo](https://github.com/FansenXi/mailuo) 已独立维护，开发、[下载](https://github.com/FansenXi/mailuo/releases)和问题反馈请前往新仓库。

当前工作题目。研究预训练 VLA 如何利用已执行请求与实际响应，适应执行条件变化。主实验计划采用 OpenVLA-OFT／LIBERO-10；截至 2026-10-12 尚未运行本方向的新实验。

核心问题是：已执行历史是否提供当前图像和本体状态之外的信息，策略是否正确利用反馈，以及这种利用是否优于同信息 raw history、常规微调和简单识参与控制补偿。先用被动反馈，必要训练离线进行，部署时更新上下文。实验依次核验原生 baseline、单因素执行条件、参数重置与请求—响应日志，再开展最小机制检查和适配训练。

## SSH 连接与开发环境

连接信息按 2026-10-12 实测记录。计算节点需从可访问其内网地址的网络连接。

| 项目 | 配置 |
|---|---|
| SSH 地址 | `10.128.131.13`，端口 `22` |
| 用户／主机名 | `desay`／`DGX-03` |
| 当前认证方式 | 密码认证；已尝试的公钥未通过 |
| 本地仓库 | `D:\Grad\graduation-research` |
| 独立容器 | `xfs-grad-dev` |
| 宿主持久化目录 | `/home/desay/xfs-grad-dev` |
| 宿主源码目录 | `/home/desay/xfs-grad-dev/graduation-research` |
| 容器源码目录 | `/workspace/graduation-research` |
| GPU | 8 × A100-SXM4-80GB，所有卡的 PyTorch 运算检查通过 |
| 当前软件 | Python 3.10.12、PyTorch 2.6.0+cu126、CUDA toolkit 12.6.85 |
| 宿主驱动 | NVIDIA 575.51.03 |

交互连接后按提示输入密码：

```powershell
ssh -o PreferredAuthentications=password -o PubkeyAuthentication=no desay@10.128.131.13
```

本机 `C:\Users\UID06604\.ssh\config` 已将该地址的默认用户设为 `desay`，因此也可直接运行 `ssh 10.128.131.13`。密码不写入 README、脚本或 Git。当前本机另有 `desay-askpass.cmd`／`desay-askpass.ps1` 及 Windows 加密凭据文件用于非交互连接；这些是本机私有配置，不随仓库分发，在其他电脑上需独立配置认证。

登录宿主后进入容器：

```sh
docker ps -a --filter name=xfs-grad-dev
# 仅当容器已停止时执行：
docker start xfs-grad-dev
docker exec -it -w /workspace/graduation-research xfs-grad-dev bash
```

`xfs-grad-dev` 使用独立可写层和工作目录，复用现有基础镜像，未复制或改动另一项目的 `xfs-vla-ad` 容器。配置为非特权、8 卡可见、16 GB 共享内存。软件版本是当前开发起点，正式实验前按新任务需求核验并锁定，不沿用历史项目的版本约束。重建方式见[启动脚本](执行反馈适应/启动开发容器.sh)；已有容器不会被覆盖。

## 常用检查与源码同步

在容器的仓库目录运行：

```sh
python3 scripts/verify_repository.py
python3 scripts/check_compute.py
```

历史基线测试需从归档工作树运行：

```sh
cd /workspace/graduation-research/归档/2026-10-11_机器人学习策略更新验证/project
python3 -m unittest discover -s tests -q
```

2026-10-12 容器内 80 项历史测试全部通过，366 个快照文件与 380 个迁移文件校验通过。检查时 GPU 空闲不代表后续独占，启动实验前应再次检查占用。

远程源码当前由本地 Git 内容打包同步，未在节点配置 GitHub 登录。Windows 向 Linux 同步时使用 Git 提交中的原始内容，避免 CRLF 改变历史证据文件的字节校验值。在本地 PowerShell 中可按以下方式生成并上传源码包：

```powershell
git -C D:\Grad\graduation-research archive --format=tar.gz --output=D:\Grad\graduation-research\work\repository-sync.tar.gz HEAD
scp -o PreferredAuthentications=password -o PubkeyAuthentication=no D:\Grad\graduation-research\work\repository-sync.tar.gz desay@10.128.131.13:/home/desay/xfs-grad-dev/repository-sync.tar.gz
```

`work/` 需先创建；`git archive HEAD` 仅包含已提交内容。登录宿主后将包解压到专用源码目录：

```sh
tar -xzf /home/desay/xfs-grad-dev/repository-sync.tar.gz -C /home/desay/xfs-grad-dev/graduation-research
```

解压会更新同名文件，不会自动清理已删除路径。发生目录迁移时需另行对照提交处理遗留文件。模型、数据与 checkpoint 保留在计算节点的持久化目录中，与源码同步包分开管理。

## 当前材料

- [材料入口](执行反馈适应/README.md)
- [研究计划](执行反馈适应/研究计划.md)
- [开题报告](执行反馈适应/开题报告.md)
- [文献综述](执行反馈适应/文献综述.md)
- [计算环境核验](执行反馈适应/计算环境核验_2026-10-12.md)

## 目录结构

```text
执行反馈适应/                  当前研究材料与核验记录
归档/2026-10-11_机器人学习策略更新验证/
  README.md                    原始归档说明
  snapshot.tar.gz              归档前不可变快照
  manifest.json                原始快照逐文件清单
  project/                     旧工作树源码、实验、文献及报告
  整理说明_2026-10-12.md        本次目录整理与复用方法
  整理清单_2026-10-12.json      380 个迁移文件的路径及校验值
.github/workflows/             归档基线与当前材料检查
```

旧更新验证、surprise、前缀、双目标与有限目录路线均属于历史材料。旧源码、实验、研究设计与报告已集中到 `归档/.../project/`；历史结果保留原有结论边界，不作为当前反馈适应方法的证据。

新反馈 adapter 尚未实现。计算节点先核验上游原生 baseline、执行条件注入、参数重置及请求—响应日志，再进入研究计划规定的机制检查。模型、训练数据与 checkpoint 放计算节点；凭据不纳入仓库。

复用历史基线见[整理说明](归档/2026-10-11_机器人学习策略更新验证/整理说明_2026-10-12.md)。旧框架从归档后的 `project/` 目录运行。
