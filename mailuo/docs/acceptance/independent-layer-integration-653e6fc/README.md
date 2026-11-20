# 两层画布与图层列表独立复验

2026-11-20，在独立 detached worktree 检查集成提交 `653e6fc4f113155a7c12850a5be07d3b1ff9948d`。测试数据为合成夹具，使用隔离 Vite 服务 `127.0.0.1:19286`、Edge `157.0.4341.42`、Node `v24.22.3` 和 Playwright；各用例通过独立浏览器上下文导入数据。被测源码未修改。

本次通过的范围是两层画布显示、关系选择及来源、图层选择和显隐，另记录原有夹具中的排序、相机缓存和预览导航结果。结果仅适用于上述精确提交；统一历史、项目文件接线及真实系统文件选择器不在本次复验范围。

## 实际结果

- 候选提交的 `authored-layer-canvas.cjs` 通过：实际选择同一关系在两层的不同显示、角色分支和来源；隐藏、恢复和刷新后检查图层状态；在二维画布选择关系线；还检查同一位置有多个参与者时的分支选择。截图和日志为 `authored-layer-branch.png`、`canvas-log.txt`。
- 候选提交的 `layer-list-integration.cjs` 通过：二维及三维检查当前层、列表内容、编辑目标、独立显隐、隐藏目标层时禁止画布建点、排序及各层相机恢复。截图和日志为 `layer-list-2d.png`、`layer-list-3d.png`、`list-log.txt`。
- 独立夹具 `fixture.json` 包含两个不同关系和来源、四个节点显示、六条角色分支及一个显式层间映射。`independent-layer-integration-593c299.cjs` 的 `results.json` 共 12/12 项通过：二维和三维分别检查排序及一次撤销、列表内容与隐藏后的画布、跨层多选、相机恢复、映射预览及返回；另外二维检查排序和表单建点/改名。排序前后及撤销后导出按显示、分支、记录、关系、来源和映射逐项比较。建点采用记录表单，不能作为画布建点结果。
- 另用 `independent-layer-relations-653e6fc.cjs` 在二维和三维实际点击两条不同关系的收件人线。两种画布均显示 `display:letters → qa:relation:letters → letters:recipient → 甲乙来源`，以及 `display:people → qa:relation:people → people:recipient → 丙丁来源`，详情中未出现另一条关系的来源。点击坐标、浏览器版本和逐项结果见 `relations-results.json`，对应截图为 `relation-2d-display-*.png` 和 `relation-3d-display-*.png`。

三维夹具初始状态下，`node:a:letters` 的画布投影坐标约为 `(147.24, 196.39)`，该点被搜索框输入控件覆盖；`occlusion-node-a-letters-3d.png` 为实际截图。将画布平移后节点可以选中，后续跨层多选和预览导航在平移后通过。此项沿用已登记的界面遮挡问题；本次没有覆盖全部视口和节点位置。

补充关系脚本首次运行时，测试错误地要求界面可见文本为内部角色名 `recipient`，实际界面显示“收件人”，技术信息显示完整分支 ID（例如 `letters:recipient`）。`script-attempt1-assertion/` 保存了首次失败日志和截图；修正测试为分别核对中文角色和完整分支 ID 后，二维、三维均通过。首次失败属于测试断言问题，不能计为产品失败。

## 复现

先在独立 worktree 检出精确提交，将 `mailuo/sw/node_modules` 连接到现有依赖目录。依次执行：

```powershell
Set-Location D:/Grad/mailuo-v1-g1-independent-qa/_qa_layers653/mailuo/sw
node node_modules/typescript/bin/tsc -p tsconfig.build.json
Set-Location apps/web-react
node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 19286 --strictPort
```

在另一个 PowerShell 中设置环境，并从被测 worktree 运行候选自带脚本：

```powershell
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_BASE_URL='http://127.0.0.1:19286/'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-layer-integration-653e6fc/reproduction'
New-Item -ItemType Directory -Path $env:MAILUO_BROWSER_EVIDENCE -Force | Out-Null
Set-Location D:/Grad/mailuo-v1-g1-independent-qa/_qa_layers653/mailuo/sw
node tests/browser/authored-layer-canvas.cjs
node tests/browser/layer-list-integration.cjs
```

再从 QA 工作树运行独立脚本；第一条脚本生成第二条脚本所用的固定夹具：

```powershell
Set-Location D:/Grad/mailuo-v1-g1-independent-qa/mailuo/sw
Remove-Item Env:MAILUO_CASE -ErrorAction SilentlyContinue
node tests/browser/independent-layer-integration-593c299.cjs
node tests/browser/independent-layer-relations-653e6fc.cjs
```

浏览器脚本和端口已在本次运行结束后停止。
