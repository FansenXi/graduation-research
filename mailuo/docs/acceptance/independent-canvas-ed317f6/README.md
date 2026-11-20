# 主界面画布建点独立验收：ed317f6

被测提交为 `ed317f61c33575f18397022197bcf8a6c3fe26f0`。在独立 detached worktree、独立 Vite 端口 19280 和 Edge 157.0.4341.42 中使用全新浏览器上下文；窗口 1440×900，三维使用 SwiftShader。测试为合成工作区，未使用用户保留的真实案例。

开发者主界面脚本在二维、三维均报告通过。独立脚本的 `results.json` 中，空工作区与已有证据数据两项在两种画布均通过；补充的首次建点撤销检查在两种画布均发现导出差异，详见 `FIRST_UNDO_DEFAULT_VIEW.md`。

| 检查 | 结果 |
| --- | --- |
| 空工作区首次建点 | 点击画布空白并原位输入名称，实际生成一条记录、一个对应显示、一个“默认空类型”和“图层0”。命名输入自动获得焦点；工具显示“点击图层空白处建点 · Esc 退出”。 |
| 第二层与落点 | 新建并选中“第二层”后画布建点，新显示属于该层，继续使用已有默认类型。两种画布中第一、第二个节点重投影至各自点击位置的误差均小于 10 CSS 像素；测试中的点击位置及已有节点命中元素均为画布。截图记录命名位置。 |
| 已有节点与取消 | 点击已有节点不会打开新命名框或增加数据；输入草稿后 Escape 取消，导出数据保持不变。命名草稿存在时撤销按钮不可用。 |
| 第二个节点撤销重做、刷新 | 一次撤销恢复建点前的完整导出，保留第二层；一次重做恢复同一记录与显示 ID。刷新后的完整导出与重做后相同。 |
| 首次节点撤销 | 记录、关系、来源及默认类型回到空，重做恢复首次创建的完整导出。但撤销后 `views` 从初始 `[]` 变为 `[{"id":"default","positions":{}}]`，刷新后仍如此；与初始数据逐项比较失败。 |
| 已有来源与关系 | 在含 `qa:a`–`qa:d`、两条关系、来源版本、引文和显式层间映射的工作区，在人物层画布建点后，原记录、关系及角色、来源、来源版本、引文、显示 ID 和映射均保持不变。 |
| 隐藏图层反馈 | 当前目标层隐藏时启动“画布建点”被拒绝，工具保持关闭并提示“目标图层已隐藏，请先显示图层。”未生成记录。 |

`2d-blank-state.json`、`3d-blank-state.json` 和 `*-existing-state.json` 保存操作前后数据；`first-creation-undo-repeated/` 保存首次建点、撤销和重做的四份数据，`first-undo-reload/` 保存撤销与刷新对照。这里检查了所选落点的遮挡，未覆盖所有视口和布局；此前 `593c299` 的搜索框遮挡记录仍保留。

当前实现的建点平面固定为 world Z=0；本轮没有验证独立图层深度或深度持久化。首次建点撤销仍留下空视图，因此不能把该项标为完整通过。

## 复现

在候选工作树 `mailuo/sw` 编译 `node node_modules/typescript/bin/tsc -p tsconfig.build.json`，并从候选 `apps/web-react` 在独立端口启动 Vite。随后从 QA 工作树 `mailuo/sw` 运行：

```powershell
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_BASE_URL='http://127.0.0.1:19280/'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-canvas-ed317f6/reproduction'
node tests/browser/independent-canvas-create-ed317f6.cjs
```

脚本全部运行时，首次建点撤销的严格数据对账预期在该候选上失败并返回退出码 1。设置 `$env:MAILUO_CASE='first-create-undo'` 或 `first-undo-reload` 可分别复现；请使用新的证据目录，避免覆盖原结果。
