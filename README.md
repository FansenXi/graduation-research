# 脉络 Mailuo

脉络已迁至 **[FansenXi/mailuo](https://github.com/FansenXi/mailuo)**。源码、示例、[版本下载](https://github.com/FansenXi/mailuo/releases)和[问题反馈](https://github.com/FansenXi/mailuo/issues)都在新仓库维护。

```sh
git clone https://github.com/FansenXi/mailuo.git
cd mailuo
npm ci
npm start
```

本分支的 `mailuo` 子模块指向迁移时验证过的版本。需要复现该版本时，在此仓库运行 `git submodule update --init mailuo`。日常开发请直接使用新仓库的 `main` 分支。

[迁移前的源码与研究记录](https://github.com/FansenXi/graduation-research/tree/43f8266be1c079abf1c80b6ba5c5633e1f02d5e0/mailuo)保留在提交历史中。脉络软件及其文档采用 [MITNC 许可](https://github.com/FansenXi/mailuo/blob/main/LICENSE)。
