# 图层接线独立验收：593c299

- 被测提交：`593c29910f55ccad0f287a7cc50fe639a348b49c`，独立 detached worktree；Vite `127.0.0.1:19278`。
- 环境：Windows、Edge 157.0.4341.42、Playwright、1440×900；三维使用 SwiftShader。每个用例使用独立浏览器上下文和合成工作区。
- 结论：所测选择、显隐、相机、跨层多选和预览导航可操作；图层排序失败。三维初始画面中搜索框遮挡一个节点，平移后可继续操作。

## 数据与预期

`fixture.json` 的通信层 `layer:letters` 包含 `node:a:letters`→`qa:a`（甲）和 `node:b:letters`→`qa:b`（乙），关系显示 `display:letters`→`qa:relation:letters`，角色为 sender 甲、recipient 乙、author 甲，来源 `qa:source:letters`。人物层 `layer:people` 包含 `node:c:people`→`qa:c`（丙）和 `node:d:people`→`qa:d`（丁），关系显示 `display:people`→`qa:relation:people`，角色为 sender 丙、recipient 丁、author 丙，来源 `qa:source:people`。显式映射 `qa:route:a-to-c` 从甲的通信层显示指向丙的人物层显示。

导入后导出 ZIP，逐 ID 比较四个节点显示、两个关系显示、全部角色分支、关系与来源。切换当前层的前后再次比较视图；隐藏人物层后仅预期其 `visible` 改为 `false`，其他 ID、位置、关系、角色、来源和映射不变。

## 实测

| 项目 | 结果与证据 |
| --- | --- |
| 两层列表及选择、显隐 | 二维和三维通过。列表分别展示甲、乙、甲乙通信及丙、丁、丙丁通信；选人物不改变通信层可见状态。隐藏当前人物层后，二维实际绘制标签仅为甲、乙；三维诊断仅剩甲、乙及 `display:letters`。导出数据满足上述独立预期。见 `results.json` 和 `contents-visibility-*.png`。 |
| 跨层多选 | 二维 Ctrl 选择 `node:a:letters`、Ctrl 选择人物层、Ctrl 选择 `node:c:people`；三维以模拟 Meta 做同样操作，界面均显示共 2 个节点、每层各 1 个。三维先平移绕过下述遮挡。模拟 Meta 并不等于在 macOS 实测。见 `results.json` 和 `cross-layer-selection-*-PASS.png`。 |
| 各层相机 | 二维、三维各自对两层设置不同平移和缩放后往返切层，二维的 x、y、scale 和三维完整 camera 快照均恢复至对应层原值，误差阈值 0.03。见 `full-camera/results.json`。 |
| 显式映射和返回 | 二维、三维选择甲，点击“进入 人物 · 丙”，在人物层选择丁，再按“返回上一步”，返回甲的通信层显示。三维使用平移绕过遮挡。见 `results.json` 和 `preview-route-*-PASS.png`。 |
| 指定层创建、改名 | 二维选人物层后用“记录”表单创建戊，生成记录 `user:1556f87f-4646-4903-914d-4e19df91da70`，其显示 `node-display:b553ca3d-3625-4af4-bcb2-707f6779717c` 属于 `layer:people`；随后将层名改为“人物修订”。原有节点显示、关系显示、角色和来源保持不变。见 `form-create-rename/`。这是表单建点，未测试画布建点。 |
| 图层排序 | **失败。** 新导入工作区，直接点“上移「人物」”，界面提示 `未能调整图层顺序：Error: authoredDisplay edits require the current graph snapshot`；ZIP 仍为 `layer:letters`、`layer:people`。同样发生在先表单建点和改名之后。见 `reorder-only-2d-FAIL.png`、`reorder-only-observed.json`、`create-rename-reorder-2d-FAIL.png`、`after-reorder-observed.json`。 |
| 控件遮挡 | 三维首次导入时，`node:a:letters` 的画布投影为约 (147, 196)，`document.elementFromPoint` 命中“搜索知识对象”输入框，直接点击无法命中画布。平移约 (+300, +180) 后可点击节点。见 `occlusion-node-a-letters-3d.png` 和 `results.json`；两张 `*-3d-FAIL.png` 是未绕行时的原始截图。 |

本记录只覆盖列出的 App 交互，未复验真实案例重建、画布建点或完整项目文件流程。

## 复现

从独立测试工作树 `mailuo/sw` 编译候选的 `tsconfig.build.json`，在候选 `apps/web-react` 以独立端口启动 Vite；然后设置：

```powershell
$env:MAILUO_PLAYWRIGHT_MODULE='C:/Users/UID06604/AppData/Local/Temp/mailuo-browser/node_modules/playwright-core'
$env:MAILUO_EDGE='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
$env:MAILUO_BASE_URL='http://127.0.0.1:19278/'
$env:MAILUO_BROWSER_EVIDENCE='D:/Grad/mailuo-v1-g1-independent-qa/mailuo/docs/acceptance/independent-layer-integration-593c299/reproduction'
node tests/browser/independent-layer-integration-593c299.cjs
```

该提交上 `reorder-only` 预期报告失败并使进程退出码为 1。可用 `$env:MAILUO_CASE='camera-cache'` 或 `create-rename` 单独运行，另设证据目录以保留原始结果。`developer-test/` 只保留候选自带脚本生成的截图，不作为上述独立预期的替代。
