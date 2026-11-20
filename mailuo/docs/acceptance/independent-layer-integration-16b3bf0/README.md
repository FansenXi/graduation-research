# 图层排序修复独立复验：16b3bf0

被测提交为 `16b3bf0655bf0e8e457bd1863e1d3a96d896b597`。使用独立 detached worktree、Vite 端口 19279 和上一轮同一份两层合成夹具，分别在 Edge 的二维和三维画布操作。

两种画布均从 `[layer:letters, layer:people]` 点击“上移「人物」”，成功得到 `[layer:people, layer:letters]`。排序后导出与独立预期比较，除两层顺序外，四个节点显示及位置、两个关系显示及全部角色分支、记录、关系、来源和显式映射均保持不变。在“图层编辑器”点一次“撤销视图修改”，完整导出数据与排序前逐项相等。

`results.json` 给出两种画布的结果，`reorder-after-*.json/png` 是排序后导出和截图，`undo-after-*.json` 与 `reorder-undo-*-PASS.png` 是撤销后的数据和界面。旧候选 `593c299` 的失败截图和报告仍保存在 `../independent-layer-integration-593c299/`。本次针对排序和撤销复测，不将结果扩展为该提交全部功能的验收。

从独立 QA 工作树 `mailuo/sw` 运行：

```powershell
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_BASE_URL='http://127.0.0.1:19279/'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-layer-integration-16b3bf0/reproduction'
$env:MAILUO_CASE='reorder-undo'
node tests/browser/independent-layer-integration-593c299.cjs
```
