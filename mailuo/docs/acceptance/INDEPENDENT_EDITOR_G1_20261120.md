# 编辑器基础路径独立验收记录

记录日期：2026-11-20。任务 [#84](https://github.com/FansenXi/graduation-research/issues/84)，多选和导航问题跟踪于 [#83](https://github.com/FansenXi/graduation-research/issues/83)，移层来源预览跟踪于 [#81](https://github.com/FansenXi/graduation-research/issues/81)。本记录是合成数据的浏览器专项检查，不代表 B01–B10 整体验收通过。

## 基线与样本

产品源码基线为 `b0035fdcc3a31ce63bb8020aa7e005c8bb33c718`。Windows、Edge 157.0.4341.42、Node 24.22.3；Playwright 操作无头浏览器，二维和三维分别测试，三维使用 SwiftShader。测试服务器只监听 `127.0.0.1:19270`，每个场景使用新的浏览器上下文。测试从界面导入合成工作区，再通过界面操作；这不构成从空项目建点或画布建点的验收。三维多选前通过拖动空画布平移相机，避免左侧图层控件挡住节点。相机矩阵或三维诊断只用于计算画布点击位置，预期结果由测试文件中的常量和输入样本独立指定。

最终样本的紧凑 JSON SHA-256 为 `ff0da51d255b71430b42820e0ea66a706af69a86cefceb7f9fdfded0792725ba`；[样本](independent-editor-g1-evidence/b0035fd-v2/fixture.json)和[运行环境](independent-editor-g1-evidence/b0035fd-v2/run-info.json)已保存。所有结果均先核对导入后导出的记录、关系、来源、正文版本、引文及两个视图与输入一致，再比较操作后数据。

| 身份 | 初始数据和独立预期 |
| --- | --- |
| `node:a:letters`、`node:b:letters` | 不同记录 `person:a`、`person:b` 在通信层的显示，位置分别为 `(-240,-120)` 和 `(0,-120)`；批量位移预期均增加 `(40,30)`。 |
| `node:c:letters` | 未选中的第三个记录 `person:c`，位置 `(240,-120)`；所有多选操作中保持原值。 |
| `node:a:letters:alternate` | `person:a` 在通信层的另一次独立显示，位置 `(-240,100)`；用于与 `node:a:letters` 同时选择。 |
| `node:a:people`、`node:b:people` | 甲、乙在人物层的另一次显示；移层、批量位移及撤销时均保持原身份和位置。 |
| `relation:letter` / `display:letter:letters` | 移动显示 `node:b:letters` 对应收件人分支；`source_id` 为 `source:letter`，标题为“通信来源”。 |
| `relation:review` / `display:review:letters` | 移动显示对应收件人和作者两个分支；单值 `source_id` 为 `source:review`，数组 `source_ids` 为 `source:review`、`source:archive`。版本化 `citation:review` 指向 `source:quotation` 的 `version:1/page:1`。 |
| `transition:b` | 显式关联 `node:b:letters` 与 `node:b:people`，供导航和移层预览检查；`node:c:letters` 没有对应，作为滚轮负对照。 |

## 基线结果

| 场景 | 结果与依据 |
| --- | --- |
| 不同对象的同层数值位移 | **失败，P1。** 画布点选甲、Ctrl 点选乙后显示选择两个节点；输入 `(40,30)` 并应用，界面提示“部分选中节点当前不可见”，实际两者仍在原位，未选丙保持。二维、三维均复现。[二维截图](independent-editor-g1-evidence/b0035fd-v2/different-offset.png)、[逐 ID 数据](independent-editor-g1-evidence/b0035fd-v2/different-offset.json)、[三维截图](independent-editor-g1-evidence/b0035fd-v2-3d-final/different-offset.png)。 |
| 不同对象的同层拖动 | **失败，P1。** 同样多选甲、乙，启用“移动”后拖动乙，提示“不能移动：部分选中节点当前不可见”，两者仍在原位。二维、三维均复现。[二维截图](independent-editor-g1-evidence/b0035fd-v2/different-drag.png)、[逐 ID 数据](independent-editor-g1-evidence/b0035fd-v2/different-drag.json)。由于移动未提交，本场景的一次撤销尚待修复后验证。 |
| 同一对象的两次显示 | **通过本项检查。** 同层选中 `node:a:letters` 与 `node:a:letters:alternate` 后应用 `(40,30)`，两者分别为 `(-200,-90)`、`(-200,130)`；乙、丙及人物层显示保持。一次“撤销视图修改”恢复完整视图。二维、三维均复现。[逐 ID 数据](independent-editor-g1-evidence/b0035fd-v2/same-offset.json)。 |
| 编辑状态滚轮 | **失败，P1。** 选中通信层乙，确认其有指向人物层乙的显式对应；分别启用“移动”和“连线”，向上滚轮两次，画布缩放的同时，选中显示变为人物层乙。二维、三维均复现。[移动状态](independent-editor-g1-evidence/b0035fd-v2/wheel-move.png)、[连线状态](independent-editor-g1-evidence/b0035fd-v2/wheel-link.png)。该行为会在用户调整编辑视野时改变操作焦点。 |
| 有无显式对应的滚轮对照 | **通过基线对照。** 基线探索状态对 `transition:b` 可进入人物层；没有对应的丙缩放后仍在通信层。二维、三维均复现。基线没有单独的预览模式，此结果只说明现有探索状态下的对应关系有效，不能代替新预览模式验收。 |
| 图层显隐 | **通过显隐检查。** 点击当前视图图层中的“通信”，控件的 `aria-pressed` 从 `true` 变为 `false`，状态提示已隐藏，导出中仅 `layer:letters.visible` 改为 `false`；再次点击恢复。二维、三维均复现。[截图](independent-editor-g1-evidence/b0035fd-v2/visibility-hidden.png)。 |
| 图层焦点切换 | **无独立入口。** 当前视图图层区的三个按钮实际是显隐开关，代码中记录表单的“新内容所属图层”只指定新内容归属；本轮未找到可从图层列表选择当前编辑层并聚焦相机的独立入口。B02-3、B10 的焦点切换条件未满足。 |
| 一次显示移层及撤销 | **数据检查通过，预览失败，P1。** 将 `node:b:letters` 从通信层移到手稿层 `(240,80)`；其余五次显示、两条关系及所有分支角色、显式对应、记录、来源、正文版本、引文和另一视图均保持；一次“撤销视图修改”恢复完整视图。预览逐条列出两条关系的受影响角色和一条导航对应及其层变化，但只汇总写“来源保留”，未列出“通信来源”“复核来源”“档案来源”和“引文来源”。二维、三维均复现。[预览截图](independent-editor-g1-evidence/b0035fd-v2/move-preview.png)、[预览文字](independent-editor-g1-evidence/b0035fd-v2/move-preview.txt)、[移层与撤销数据](independent-editor-g1-evidence/b0035fd-v2/move-data.json)。 |

[二维完整结果](independent-editor-g1-evidence/b0035fd-v2/results-all.json)和[三维完整结果](independent-editor-g1-evidence/b0035fd-v2-3d-final/results-all.json)包含各用例结果。先前根目录及 `b0035fd-v2-3d`、`b0035fd-v2-3d-panned` 是调试记录：初版预览角色断言误用了英文角色 ID，已在最终样本中改为检查界面显示的中文角色；三维初版有节点被浮层遮挡，已通过平移相机消除，不能把初版超时当作产品多选结论。

## 修复候选复验

在独立 detached worktree 和 `127.0.0.1:19272` 上运行产品提交 `e3699d6385dae06c9b147730cf4c6218356a7af8`，使用相同合成样本和 Edge。二维、三维各 10 个专项用例均通过：[二维结果](independent-editor-g1-evidence/e3699d6-2d/results-all.json)、[三维结果](independent-editor-g1-evidence/e3699d6-3d/results-all.json)。

- 不同对象甲、乙的数值位移及画布拖动均使两个选中显示按同一位移移动，未选丙、同一对象的其他显示和证据保持；每项一次撤销恢复完整视图。[二维位移数据](independent-editor-g1-evidence/e3699d6-2d/different-offset.json)、[三维拖动数据](independent-editor-g1-evidence/e3699d6-3d/different-drag.json)。同一对象两次显示的数值位移及一次撤销也通过。
- 普通编辑、移动和连线状态下，滚轮缩放保持选中层。进入“预览”后，移动与连线工具不可用，滚轮可沿 `transition:b` 进入人物层；没有对应的丙仍留在原层，返回编辑后导航控件关闭。
- 移层影响预览按关系显示角色、“通信来源”“复核来源”“档案来源”和“引文来源”，并显示导航对应变化；确认移动及一次撤销后，全部记录、显示身份、关系、来源、正文版本和引文符合预期。[预览文字](independent-editor-g1-evidence/e3699d6-2d/move-preview.txt)、[截图](independent-editor-g1-evidence/e3699d6-2d/move-preview.png)。

额外运行候选自带 `authored-layer-navigation.cjs` 四次，二维 4/4 通过，三维 2/4 通过、2/4 在滚轮缩回后等待通信层时超时。[第 2 次失败日志](independent-editor-g1-evidence/e3699d6-return-repeat-2/run.txt)、[第 3 次失败日志](independent-editor-g1-evidence/e3699d6-return-repeat-3/run.txt)。因此上述 10 项通过不代表三维往返导航已验收。

在保留原操作路径的独立取证脚本中，三维又连续两次复现该超时。第二次故障前，选中显示为 `node:b:people`，界面提供“缩回到 通信 · 乙”；滚轮将 zoom 从 `0.1066753899` 降至 `0.0888961583`，相机距离从 `5` 到 `6`，此后再次滚轮仍停在相同值，30 秒后仍选中人物层乙，动画标记为 `false`、运行时错误为空。点击同一候选的导航按钮立即回到通信层。代码中的跨层缩放比例阈值为 `1/1.45`，本次实际比例约为 `0.833`；达到相机距离上限后无法继续达到该比例，是需要修复或进一步核定的具体原因。[状态记录](independent-editor-g1-evidence/e3699d6-return-trace-2/trace.json)、[故障截图](independent-editor-g1-evidence/e3699d6-return-trace-2/failure-3d.png)。

该候选尚未完成图层列表的独立焦点切换、完整层深和层深持久化验收，不能据上述检查关闭 #81 或宣称 B10 整体通过。

### 三维缩放边界修复复验

在新的 detached worktree 检出精确提交 `d48e975697342cee782f30ec09d82480f13905f6`，使用独立端口 `127.0.0.1:19274` 和 Edge 157.0.4341.42。保留上文 `e3699d6` 的失败证据，以相同的二维、三维操作路径和取证脚本重复 4 次：二维 4/4、三维 4/4 通过。每次均从人物层乙沿显式对应滚轮缩回通信层乙；三维在缩回前相机距离为 5，缩回后为 6，焦点已切换。[第 1 次记录](independent-editor-g1-evidence/d48e975-return-1/trace.json)、[第 4 次记录](independent-editor-g1-evidence/d48e975-return-4/trace.json)、[第 4 次日志](independent-editor-g1-evidence/d48e975-return-4/run.txt)。这是有限次数复验，不代表所有场景均不会再出现超时。

另以同一对象在通信层和人物层的两个明确显示作为目标，分别验证进层和退层的方向反转。每个方向先滚轮一次、反向一次、再向原方向一次，焦点仍在原层；再向原方向滚动一次后才切层。[滚轮输入、焦点和相机记录](independent-editor-g1-evidence/d48e975-reversal/results.json)、[返回通信层截图](independent-editor-g1-evidence/d48e975-reversal/returned-letters.png)。

三维 10 项专项检查再次通过，包括普通编辑、移动工具和连线工具中的滚轮保持原层，及没有显式对应的节点在预览缩放时保持原层；相同四项二维对照也通过。[三维结果](independent-editor-g1-evidence/d48e975-3d/results-all.json)、[二维对照](independent-editor-g1-evidence/d48e975-2d-controls/results-wheel-no-route.json)。该提交本身没有包含图层列表的 App 接线、焦点规划和层深持久化，相关整体验收仍待后续候选。

## B01–B10 覆盖范围

- B01、B04、B06、B07、B08：本轮未做完整操作，待验证。样本由导入得到，不能据此认定表单或画布建点成功。
- B02：覆盖节点选取和图层显隐；图层焦点切换无独立入口，关系选择和空白取消未在本轮完整验收。
- B03：覆盖同一对象两次显示、不同对象的同层 Ctrl 多选及数值位移、拖动；不同对象位移与拖动失败，框选及增减选择待验证。
- B05：覆盖一次显示的移层、影响预览和一次撤销；单节点层内拖动、取消和图层排序待验证。
- B09：覆盖上述显示移层及同一对象两次显示数值移动的一次视图撤销；其他操作、重做、`.mlproj` 保存和新进程重开待验证。
- B10：覆盖图层显隐及恢复；独立选层、相机聚焦和切换后编辑未通过验收。

本轮未执行冻结前仅一次的真实案例导入和手工重建。

## 复现命令

需要已安装的项目依赖、Edge、`playwright-core`，以及可用的 19270 端口。下列命令在两个 PowerShell 窗口分别运行；为避免覆盖本记录，证据目录应指向新目录。

```powershell
cd D:\Grad\mailuo-v1-g1-independent-qa\mailuo\sw
node node_modules/typescript/bin/tsc -p tsconfig.build.json
cd apps\web-react
node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 19270 --strictPort
```

```powershell
cd D:\Grad\mailuo-v1-g1-independent-qa\mailuo\sw
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-editor-g1-evidence/replay-2d'
$env:MAILUO_RENDERER='2d'
node tests/browser/independent-editor-g1.cjs all
```

将 `MAILUO_RENDERER` 改为 `3d` 并使用另一个证据目录，可重跑三维。脚本支持传入单个用例名称，如 `different-offset`、`different-drag`、`same-offset`、`wheel-move`、`wheel-link`、`wheel-edit`、`wheel-explore`、`wheel-no-route`、`visibility` 和 `display-move`。基线包含明确的失败断言，运行全部用例预期退出码为 1。三维往返导航的专用取证入口为 `tests/browser/independent-layer-return-e369.cjs`。
