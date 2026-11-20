# PR #102 项目容器与剪切独立验收

被测提交 `90c20825699b198dd94074c3642c60170bf28a2e`，复验结束时查询 `refs/pull/102/head` 与该提交一致。旧项目读取器取自 `82b892a8a38cf9efebddf2ba671a544a517521d1`。独立 worktree 编译通过，开发者容器、会话、保存和剪切相关运行时测试为 **23/23**（`developer-runtime.log`）。

独立脚本的最终结果在 `run-l5Ph5g/`；源数据是三层、四个记录、两条关系及一条引文的合成数据，并非用户真实项目。先显式迁到 V3，删除 `qa:b`，得到保留 `qa:relation:letters` 且缺 recipient 的工作区，再将真实 V3 ZIP 导入 `.mlproj`。独立期望逐项写在测试脚本中。

| 项目 | 实测结果 |
| --- | --- |
| V3 容器及新进程 | CLI 导入后，在项目中另加普通附件及可选的未知 `vendor-data` 二进制资源和未知清单字段；CLI 预览、写出新项目，一般视图编辑只改变预定节点显示。全新 Node 进程重新读取后，完整工作区、清单和资源哈希均与预期一致，未补全关系、角色、来源、来源版本、引文和未知字段保留。 |
| 原件及保存 | 恢复 `original/input` 与导入的 V3 ZIP 逐字节一致；源 `.mlproj` 和 ZIP 操作前后哈希不变。过期 SHA 保存被拒且文件不变；使用当前 SHA 保存后，备份与保存前文件逐字节一致。 |
| 旧读取器与降级 | 旧项目 codec 和旧 CLI 均拒绝 V3 `.mlproj`。未补全 V3 的降级 API 拒绝并且 CLI 失败不产生 V2 文件；补全 recipient 后降级 API 可接受。 |
| V2 剪切回归 | V2 工作区中，真实剪切控制器把 `node:a:letters` 和 `node:b:letters` 一起移至 `layer:archive`，关系预览识别 `qa:relation:letters`；一次撤销、重做恢复预期的视图。生成的命令通过 CLI 写入 V2 `.mlproj`，关系、来源、引文及原件保留。 |
| V3 剪切 | **被拒绝。** 对未补全和已完整的实际 V3 工作区调用剪切，均返回 `unsupported workspace version for cut: 0.5.3`。没有生成剪切选区，原视图未改变；问题和影响单列于 `V3_CUT_BLOCKER.md`。V3 一般视图编辑成功不代表 V3 剪切成功。 |

原始 V3 ZIP SHA-256：`078cdcf7a4274ffb0d8835d230c48e63706b691f309575e8584bd75177838619`；源项目 SHA-256：`12b04bafe71cd14decdc8b235efe839d6ccc6591e38ed4818b05a7e8ff3fb1d7`。`run-l5Ph5g/commands.json` 保留实际 CLI 状态和输出，`fresh-process.json` 为独立进程读取结果；原项目、修改项目、保存备份和 V2 剪切项目均随记录保存。`run-ut9jxx/` 是增加完整 V3 对照之前的成功运行。

本轮为包、CLI、控制器及进程级验收。**App 接线和重开后的撤销历史仍待验。**

复现时分别在两个提交的隔离工作树执行 `node node_modules/typescript/bin/tsc -p tsconfig.build.json`，再从 QA 工作树 `mailuo/sw` 运行：

```powershell
$env:MAILUO_PRODUCT_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr102_90c/mailuo/sw'
$env:MAILUO_OLD_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr94/mailuo/sw'
$env:MAILUO_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-pr102-90c2082'
node tests/browser/independent-pr102-project-cut-90c2082.cjs
```

脚本创建新的唯一子目录，不覆盖原有证据。开发者测试将 `TEMP`、`TMP` 指向独立目录，并以 `MAILUO_V2_PROJECT_CODEC` 指定旧 codec。
