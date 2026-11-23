# 关系引用与参与者改接证据

本目录归档 #134 两批指定场景的独立验收资料。原报告和证据按字节复制，原工作树和证据未修改；`SHA256SUMS.txt` 列出归档文件的 SHA-256。原报告中的本机绝对路径和运行命令保留当时的环境，复现时需要调整路径。本目录的 Git 属性允许原始 Windows 换行，并保留三份失败记录中原有的空行空格。

- [第一批关系引用报告](reference/QA_REPORT.md)：验收代码 `0ac2ec19767f50f5eb0907268f8c37a170660731`。来源为 `D:/Grad/mailuo/_work/qa-relation-reference-0ac2ec1/mailuo/sw/evidence/independent-qa/`，复制到 `reference/`。目录包含原输入和输出、有效引文样本、操作脚本、截图、日志及失败重试记录。
- [第二批参与者改接报告](participants/QA_REPORT.md)：验收代码 `d0fe47893c1cb41dc66caf75bd8ee3da447d4880`。来源为 `D:/Grad/mailuo/_work/qa-relation-participants-d0fe478/mailuo/sw/evidence/independent-participants/`，复制到 `participants/`，排除 Vite 生成缓存。目录包含输入、下载副本、[原始哈希记录](participants/sha256.txt)、操作脚本、截图、命令日志和两次失败重试。增强浏览器脚本基于开发专项，命令层脚本独立编写。
- [开发报告](development/EXECUTION_REPORT.md)来自 `D:/Grad/mailuo/_work/editor-relation-participants-execution-report-20261123.md`。`development/baseline-fixed/`、`reference-01/` 和 `run-02/` 分别复制开发工作树 `mailuo/sw/evidence/relation-participants-20261123/` 下的基线红灯及两次重试；`baseline-reconnect.log` 来自该目录 `baseline-source/`。开发侧记录基线的旧项目直接编辑用例同样失败；第二批独立验收未复跑这一基线。

设计原件分别为 `D:/Grad/mailuo/_work/RELATION_REFERENCE_DESIGN_20261123.md` 和 `D:/Grad/mailuo/_work/RELATION_PARTICIPANTS_DESIGN_20261123.md`，原样复制至 [第一批设计](../../../design/RELATION_REFERENCE_20261123.md)和[第二批设计](../../../design/RELATION_PARTICIPANTS_20261123.md)。第一批设计中的参与者保护是当时的中间状态，第二批设计记录了后续改接方案。

两批均使用隔离的合成项目及浏览器自动操作；项目打开使用浏览器文件输入回退。系统原生文件选择器、所有浏览器和完整编辑器尚未验收。`relation-reconnect.test.mjs` 在第二批独立验收中为 19/20，未计为通过。
