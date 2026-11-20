# 首次画布建点撤销修复独立复验

被测提交为 `3d406a9f798468e07f9ca54c2fb2f55a079a90f6`。隔离 worktree 的核心 TypeScript 构建通过；候选自带的 `layer-workspace-session.test.mjs` 为 4/4 通过。浏览器检查使用 Edge 157.0.4341.42、1440×900 和独立上下文，三维使用 SwiftShader。

此前在 `ed317f6` 失败的同一独立脚本重新运行：二维、三维首次建点后撤销、重做以及撤销后刷新检查均通过，结果见 `previous-script-undo-redo/` 和 `previous-script-undo-reload/`。

新增独立对照的 `results.json` 有四项通过：

| 原始状态 | 二维与三维实测 |
| --- | --- |
| 隐式空视图，`views: []` | 首次画布建点后一次撤销，记录、关系、来源、Schema 和 views 与建点前逐项相等；刷新后仍相等，随后重做恢复与创建时完全相同的导出。 |
| 原本已有显式空视图 | 输入包含 `qa:explicit-view`、未知扩展 `vendor` 和既有来源。一次撤销及刷新后完整保留该视图和来源；重做恢复创建时的数据。 |

每组 `*-snapshots.json` 保存初始、创建、撤销、刷新和重做后的五份导出，以及由测试操作生成的记录、显示和图层 ID。此处重做发生在撤销后的刷新之后。

## 旧内部会话边界

另以旧提交 `ed317f61c33575f18397022197bcf8a6c3fe26f0` 实际运行主界面，创建合成空工作区和首个节点，读取该版本保存的 IndexedDB 会话，再将原始会话对象复制到新提交的隔离浏览器源中。旧会话历史条目没有记录视图原先是否隐式存在，且当前 `implicitView` 为 false。

新版本可以打开该会话，撤销后保留 `[{"id":"default","positions":{}}]`，刷新后保持该状态；记录、关系、来源和 Schema 回到初始值，重做恢复创建后的完整导出。结果在 `legacy-session-snapshots.json` 和 `legacy-repeat/` 中，原始合成会话在 `legacy-session-data.json`。

旧内部会话缺少判定原始视图状态的信息；该复验保留它现有的显式状态，不推断或伪造历史。用户已明确无需为未发布的内部开发快照追加长期兼容。本测试没有接触真实旧项目数据，也不替代冻结前的真实案例验收。

## 复现

将新提交和旧提交分别放在隔离工作树，编译新提交的 `tsconfig.build.json`，并分别在 19281、19282 端口启动其 Vite。然后在 QA 工作树 `mailuo/sw` 运行：

```powershell
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_BASE_URL='http://127.0.0.1:19281/'
$env:MAILUO_OLD_URL='http://127.0.0.1:19282/'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-canvas-3d406a9/reproduction'
node tests/browser/independent-canvas-undo-3d406a9.cjs
```

需要单独重跑旧会话时设置 `$env:MAILUO_CASE='legacy-session'`；使用新证据目录保留原始结果。
