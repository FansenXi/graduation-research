# PR #112 项目缓存与恢复独立验收

被测提交为 `3aca59c0bf650714946f006053b1bf4a03102d91`，基于 `fcbf6119`。测试前查询远端 PR #112 的 head 与该提交一致。核心 TypeScript 构建通过；候选自带的 `project-create-controls.cjs`、`project-file-controls.cjs` 两组 Edge 浏览器测试通过，项目容器、会话、CLI 和写回契约测试为 4/4。

独立 Edge 浏览器测试使用独立端口、全新上下文和合成 `.mlproj` 文件，最终运行记录在 `run-3/`。六项通过，一项只读状态检查失败；结论限于独立项目控件、测试宿主和缓存适配器。**含未验证命名快照的项目刷新后只读状态丢失是主界面接线前的 P1 阻断条件，详见 `SNAPSHOT_READONLY_BLOCKER.md`。**

| 检查 | 实测结果 |
| --- | --- |
| 打开缓存隔离 | 原工作区 `workspace:project-copy-test` 先保存到 IndexedDB；打开项目后生成新的缓存 key，原缓存完整内容逐项相等，新缓存保存项目工作区及原包摘要。 |
| 缓存键碰撞 | 强制新工作区 key 与已有记录相同，打开被拒，原缓存和占位数据不变；分别碰撞元数据键、来源键时，事务回滚，没有残留新工作区或其他半成品记录。 |
| 准备期间变化与卸载 | 在新缓存准备完成、接纳项目之前暂停，修改当前工作区或卸载控件；继续后均未切换工作区，旧缓存不被新项目覆盖。修改仍在测试页内存中；宿主需按自己的持久化流程保存它。准备成功但未接纳的独立缓存可能保留。 |
| 刷新后恢复 | 修改项目工作区并缓存，刷新后未绑定原文件。重选附件不同的有效项目时摘要不匹配且无下载；重选原项目后下载恢复副本，已有记录扩展、关系、来源版本、引文、视图、清单未知字段、附件和未知二进制资源均逐项保留。 |
| 来源声明缺失 | 在隔离缓存中删除来源摘要记录并刷新；控件拒绝创建项目副本，不发生下载，工作区内修改仍可读取。 |
| 未验证命名快照 | 打开含可选命名快照的项目时宿主编辑按钮禁用；刷新后同一测试宿主按钮变为可用，实际点击使节点数从 4 增至 6。恢复导出仍因快照未验证而拒绝。该只读保护在刷新后不足。 |

普通原项目 `run-3/source.mlproj` 在全部独立操作前后 SHA-256 均为 `3bb8adad7d81433b76333a55883ea42c75ea7a226161557fb2d0ba3c945e7fa6`。恢复副本的附件 `attachments/a.bin` SHA-256 为 `648296e6ac8d8038f868b977459c3dc3adec00ae5dbcd0037e1998c212cae319`，未知资源 `vendor/a.bin` 为 `8be80a5c9cc42442f0782c405bcad7404408468c86d4542a21d2852debee3ff2`。`original/input` 与原始合成工作区输入逐字节一致；测试直接从磁盘文件选择原项目，并再次读取源文件检查哈希。

`run-3/results.json`、`recovery-observed.json`、`snapshot-readonly-observed.json`、项目文件和截图保留操作结果。`run-2/` 是加入只读场景前的独立对照，根目录下同名结果是第一轮数据。

本轮文件选择通过 Playwright 设置文件输入，未操作系统原生文件选择器；控件尚未接入真实 App。当前候选的这些入口只支持 V2，V3 项目及跨重开撤销不在此切片结论内。

## 复现

在被测提交的 `mailuo/sw` 编译 `node node_modules/typescript/bin/tsc -p tsconfig.build.json`。从 QA 工作树 `mailuo/sw` 运行：

```powershell
$env:TEMP='D:/Grad/mailuo-v1-g1-independent-qa/_tmp_pr112'
$env:TMP='D:/Grad/mailuo-v1-g1-independent-qa/_tmp_pr112'
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_PRODUCT_SW='D:/Grad/mailuo-v1-g1-independent-qa/_qa_pr112_3aca/mailuo/sw'
$env:MAILUO_TEST_PORT='19285'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-pr112-3aca59c/reproduction'
node tests/browser/independent-pr112-cache-recovery.cjs
```

该提交的 `snapshot-readonly-after-reload` 预期失败并返回退出码 1。候选自带浏览器测试分别设置独立端口 `MAILUO_PROJECT_CREATE_TEST_PORT=19283`、`MAILUO_PROJECT_UI_TEST_PORT=19284`，执行 `node tests/browser/project-create-controls.cjs` 和 `node tests/browser/project-file-controls.cjs`。契约测试命令为：

```powershell
node --test tests/runtime/project-container.test.mjs tests/runtime/project-session.test.mjs tests/runtime/project-file-cli.test.mjs tests/runtime/project-writeback.test.mjs
```
