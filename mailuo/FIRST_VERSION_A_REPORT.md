# First Version A 可读排布报告

- 基线：`2730cec8597d6140ad2a4a022dbf2b4241f33f6f`（Merge accepted P0 cross-layer navigation into mailuo）
- 分支：`mailuo`
- 工作树：`D:\Grad\mailuo\_work\restored-source-20261126\mailuo\sw`
- 日期：2026-12-10
- 状态：核心布局模式、空间事务、文字测量、节点标题与关系标签布局归属、服务端布局切换确认已实现并通过完整门禁；第一版 A 的 A/B/C/D 验收矩阵仍有未完成项，详见第 7 节，不得把本报告读作独立验收通过。
- R1 修复报告：`FIRST_VERSION_A_R1_REPORT.md`（关系标签渲染、服务端确认、字体 token）。
- R1 独立 Review 后的 P1 修复已提交 `c8b65e4`：selected 标签锚点、refine 顺序、按实际作者状态删除确认、legacy fixed-only 可读、完整字体证据；完整门禁 923/0（`sw/firstA-p1-ci3.log`）。第一版 A 仍未独立验收。

## 1. 本轮实现

### 1.1 显式布局模式

- `core-model` 的 `AuthoredLayer` 增加 `mailuoLayoutMode?: 'auto'|'manual'`，读写与校验保持未知字段完整。
- 旧项目推断：有作者坐标→`manual`，无坐标→`auto`；显式非法值拒绝。
- 模式切换、空间初始化、节点物化、关系与节点编辑走同一 workspace 事务和 History。
- 新建图层默认 `auto`；取消/确认由 `App.tsx`、`AuthoredLayerEditor.tsx` 控制，客户端不另写领域规则。

### 1.2 空间与手动坐标

- 新增 `authored-layer-layout.ts`：`authoredLayerLayoutMode`、`planAuthoredLayerLayout`、`assignNewManualLayerPositions`、`ensureAuthoredLayerSpaces`、`inspectAuthoredLayerSpaces`、`setAuthoredLayerSpace`。
- 首次显式布局编辑在同一事务中写入 `space`/`depth`；已有空间不重写。
- 手动层新增显示使用确定性的相邻位置；已有节点不漂移。
- 自动层拓扑变化重排本层；手动层拓扑变化保持已有坐标。

### 1.3 文字感知布局

- 实际字体测量：`apps/web-react/src/authored-layout-measurement.ts` 使用 canvas 的同一字体族/字号，在固定 100% 参考尺度测量标题与边标签，输入纯布局。
- `packages/layout-engine/src/authored-layout.ts` 接收标签尺寸；稳定 ID 排序；按图层独立求布局域。
- `packages/spatial-engine/src/authored-layout-refinement.ts` 对几何候选做文字遮挡评估，确定性选择节点标题方位和关系标签参数；相同输入与数组顺序无关。
- 布局结果新增 `labelPlacements`（每个节点标题 `side`）与 `edgeLabelPlacements`（每条边 `t`、`side`）。
- 节点标签渲染 `LabelLayer.tsx` 已优先消费布局侧；关系标签由 `AuthoredEdgeField` 按 `renderId` 接收 `edgeLabelPlacement`，`AuthoredEdgeLabels` 将其作为 `preferred` 首选候选，只有被遮挡/越界时才按固定顺序运行时 fallback。DOM 通过 `data-placement-source`/`data-layout-placement` 公开实际来源，布局侧不再与渲染无关。

## 2. 自动化验证

| 命令 | 结果 |
|---|---|
| `node node_modules/typescript/bin/tsc -p tsconfig.build.json` | exit 0 |
| `node node_modules/typescript/bin/tsc -p apps/web-react/tsconfig.json --noEmit` | exit 0 |
| `node node_modules/vite/bin/vite.js build`（在 `apps/web-react`） | exit 0；产物 `apps/web-react/dist` |
| `node --test tests/runtime/authored-layout-text.test.mjs` | 1 passed, 0 failed |
| `node tools/test-editor.mjs` | 920 passed, 0 failed, 0 cancelled, 0 skipped, 0 TODO；exit 0（`sw/firstA-r1-ci4.log`；重建 dist 后的 `sw/firstA-r1-ci3.log` 同为 920/0） |

完整门禁日志：`sw/firstA-r1-ci4.log`（重建 dist 后 920/0；前一次重建后 `firstA-r1-ci3.log` 同为 920/0）；本轮 R1 前的同树门禁 `sw/firstA-ci6.log` 为 911/0。专项测试不能替代完整门禁。

## 3. 真实浏览器

使用内置构建产物启动 `tools/run-project-server.mjs`，以 Microsoft Edge + Playwright 打开真实项目：

- 2D：`data-render-id` 标签 3 个，canvas 可见，无 pageerror。
- 3D：同一工作区，标签 3 个，canvas 可见，无 pageerror。
- 导入的牛顿分类项目初视图只显示 3 个总览节点，符合该视图的初始可见层。

证据：`sw/firstA-browser.log`（原始输出：`{"workspaceId":"project:principia-from-manuscript-to-print","two":3,"three":3,"errors":[]}`）。

R1 追加真实 UI 证据（构建产物 + `tools/run-project-server.mjs`，非 mock）：

- `tests/browser/firstA-r1-layer-mode.cjs`：导入真实 `.json` 工作区，手动→自动时 UI 取消不改变模式；确认后进入自动；全局撤销恢复手动、重做恢复自动；下载 `.mlproj` 后用 `decodeProject` 断言 `mailuoLayoutMode:'auto'` 且节点坐标已移除；重新导入保存文件后 checkbox 仍为自动。输出 `PASS firstA R1 layer mode cancel/confirm/undo/redo/save-reopen {"errors":[]}`，日志 `sw/firstA-r1-ui.log`。
- `tests/browser/authored-edge-field.cjs`：真实 DOM 关系标签收到布局 `preferred` 后输出 `data-placement-source="layout-preferred"`、`data-layout-placement` 的 `t=.42`，computed font 为统一 11px token；像素、线型、箭头与性能断言通过，日志 `sw/firstA-r1-edge-browser.log`。

仍未覆盖拖动 ±5px、密集层关系点选和 1024×768 实渲染；这些限制保留在第 7 节。

## 4. 牛顿案例读取与诊断

使用以下原件只读：

1. `案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj`
2. `案例项目/牛顿时代的科学协作/牛顿时代的科学协作_沿着材料读.mlproj`

测量脚本（临时，不提交）输出：

| 项目 | 视图 | 图层 | 节点显示 | 普通关系显示 | 来源 | 诊断 |
|---|---:|---:|---:|---:|---:|---:|
| 三项科学发现_分类阅读 | 3 | 4 | 52 | 59 | 39 | 52 |
| 沿着材料读 | 1 | 5 | 63 | 43 | 28 | 0 |

- 分类阅读的 52 条诊断全部为 `relation-display-layer-mismatch`，是旧项目跨层普通关系；读取未修改、未转换 transition、未删除分支。
- 分类阅读所有图层缺少 `mailuoLayoutMode`、坐标齐全，按规则推断 `manual`；所有图层缺少 `space`/`depth`，读取不写入。
- 沿着材料读 5 个图层同样缺少显式模式、坐标齐全，推断 `manual`；无诊断。
- 两个项目当前都没有显式 `auto` 图层，因此无法在不改变原项目的前提下直接做“同项目自动排布前后”质量对照；这是第 7 节未完成项。

## 5. 新增/修改测试与语义

- `tests/runtime/authored-layout-text.test.mjs`：在真实牛顿项目上验证：
  - 文字感知候选与纯几何候选尝试次数一致；
  - 存在真实的“几何更优但遮挡文字”被拒绝的决策；
  - 手动坐标不被布局改写；
  - 每个节点标题有合法 `labelPlacements.side`；
  - 每条关系标签有 `edgeLabelPlacements.t∈[0,1]`；
  - 反转节点/图层/关系数组后，节点位置、标题方位、关系标签参数按稳定 ID 完全一致；
  - 重复计算结果一致。
- `tests/runtime/authored-layer-layout.test.mjs` 等原有测试更新到新语义：初始图层物化坐标并写 `auto`；手动新增节点有位置；跨层移动冻结目标层；空间首次写入只发生一次。
- 修改的既有期望：`canvas-node-create`、`copy-existing-target-styles`、`copy-selection`、`default-layer-projection`、`local-project-authority`、`project-clients`。

## 6. 修改文件清单（源码/测试/工具）

- `packages/core-model/src/index.ts`（`mailuoLayoutMode` 类型/解析/序列化）
- `packages/view-engine/src/authored-layer-layout.ts`（新增）
- `packages/view-engine/src/authored-layer-space.ts`（空间初始化/校验）
- `packages/view-engine/src/authored-display.ts`、`index.ts`（图层创建/模式/布局校验）
- `packages/layout-engine/src/authored-layout.ts`、`local-layout.ts`、`edge-label-placement.ts`（标签尺寸/布局结果）
- `packages/spatial-engine/src/authored-layout-refinement.ts`、`authored-spatial.ts`、`types.ts`
- `packages/spatial-engine/src/types.ts`、`authored-spatial.ts`（`edgeLabelPlacement` 按 `renderId` 传递）
- `apps/web-react/src/App.tsx`、`AuthoredLayerEditor.tsx`、`authored-layout-measurement.ts`、`authored-edge-selection.ts`、`useAuthoredCanvas.ts`、`LabelLayer.tsx`、`spatial/scene/AuthoredEdgeField.tsx`、`spatial/interaction/AuthoredEdgeLabels.tsx`、`spatial/visual-tokens.ts`、`project-service.ts`、`workspace.ts`
- `packages/layout-engine/src/edge-label-placement.ts`（`preferred` 候选 + 固定 fallback 顺序）
- `tools/local-project-authority.mjs`（manual→auto 服务端确认、幂等摘要含确认状态）
- `tools/project-client/commands.mjs`、`apps/web-react/src/project-service.ts`（CLI/MCP 与 UI 传递 `confirmManualLayout`）
- `tests/runtime/authored-layout-text.test.mjs`、`authored-layer-layout.test.mjs`、`authored-edge-selection.test.mjs`、`authored-spatial.test.mjs`、`edge-label-placement.test.mjs`、`authored-layout-font.test.mjs`、`local-project-authority.test.mjs`、`canvas-node-create.test.mjs`、`copy-existing-target-styles.test.mjs`、`copy-selection.test.mjs`、`default-layer-projection.test.mjs`、`project-clients.test.mjs`
- `tests/browser/firstA-r1-layer-mode.cjs`、`tests/browser/authored-edge-field.cjs`
- `FIRST_VERSION_A_R1_REPORT.md`
- 其他 P0 已提交文件未在本轮重写。

## 7. 未完成事项与真实限制

1. **关系标签已由布局结果驱动，但运行时仍保留合法 fallback**：`preferred` 被遮挡/越界时，`placeEdgeLabels` 按固定顺序选择运行时候选并在 DOM 标记 `runtime-fallback`。这是任务允许的可见性回退，不是第二套布局；若要求任何情况下都不得偏离 preferred，需要另行定义遮挡时隐藏或移动障碍物的策略，本轮未做。
2. **A 组 UI 交互部分自动化**：A-03/A-04 的取消/确认与保存重开已有真实浏览器证据；拖动误差 ≤5 CSS px、密集层关系点选、1024×768 实渲染仍未覆盖；A-08/A-09 拓扑变化只覆盖部分 authority 测试。
3. **B 组指标不完整**：已有 B-04（穿字拒绝）与 B-06（确定性）证据；B-01/B-02/B-03 的独立长/短标题、关系名、多角色标签矩阵未分别建永久测试；B-05 的共享端点与中途交叉未形成独立统计测试；B-07 的 1440×900/1024×768 对照未在真实渲染测量中执行；B-08 选择/镜头独立性未专项测试。
4. **C 组**：C-01 首次空间初始化、C-02 稳定变换已有部分 authority 测试；C-03 保存重开、C-04 模式与移动 undo/redo、C-05 失败无部分写入尚无完整专项测试。
5. **D 牛顿真实质量对照未完成**：两个原件均为 legacy manual、无显式 auto 图层；未构造同内容的前后对照副本，也未在 1440×900/1024×768 记录标题重叠、无关线穿字、角色标签重叠、共享端点、中途交叉、折点等表格。不得用临时截图替代这些指标。
6. **真实浏览器覆盖仍不完整**：已验证 2D/3D 打开、布局标签 preferred/font、自动/手动取消/确认、撤销/重做、保存重开；未覆盖密集层、多角色标签、拖动误差 ≤5 CSS px、1024×768 和关系点选。
7. 因为以上项，本轮没有完成第一版 A 的独立验收；完整门禁通过只证明现有回归集通过，不证明 A/B/C/D 验收矩阵完成。

## 8. 结论

代码和门禁已达到可继续审查的状态：布局模式、空间事务、真实字体测量、节点标题与关系标签布局归属、确定性以及服务端 manual→auto 确认已落地，920 项回归为 0 失败。第一版 A 仍未达到任务书要求的完整验收，主要缺口是 A/B/C 专项指标、牛顿前后质量数据和更完整的真实浏览器交互。后续应在本分支继续补齐，不应把本报告当作验收通过。

提交：本分支 First Version A 提交（见 `git log -1`）。


## 9. 独立审计决定（2026-12-10）

审计对象为提交 `9ff2d2e6f7db6d7ba419e731887625c270a52a5a` 及本报告列出的实现和证据。决定如下：

- **拒绝把本提交标记为“第一版 A 验收通过”**。它是可继续审查的实现检查点；`911 passed, 0 failed` 只证明现有编辑器回归门禁通过，不证明第一版 A 的验收矩阵通过。
- **新增阻断项一：关系标签的布局契约未闭合。** `edgeLabelPlacements` 已由布局计算并进入测试，但 `AuthoredEdgeLabels` 仍在每帧调用运行时 `placeEdgeLabels`，没有消费布局结果；因此布局、渲染和可复现性仍可能分叉。
- **新增阻断项二：服务端确认闸门缺失。** UI 的 `manual → auto` 有确认对话框，但 `layer_layout` / `LocalProjectAuthority.previewLayerAction` 对同一切换直接产生可提交预览，提交路径没有强制 `confirmManualLayout`。外部客户端/MCP 可以绕过确认删除该层全部作者坐标，违反同一操作的安全事务语义。
- **新增阻断项三：关系标签字体测量与实际字体不一致。** 布局测量使用项目视觉字体，`AuthoredEdgeLabels` 设置为 `system-ui`；关系标签的尺寸避让结果不能作为实际渲染的可靠证据。
- 报告第 7 节已有的 A/B/C/D 专项测试、真实浏览器交互、保存重开、撤销重做、失败无部分写入和牛顿质量对照缺口继续有效，不能用回归门禁替代。

下一批任务固定顺序，不扩展到其他 UI 或 MCP 功能：

1. 统一关系标签的字体 token、测量输入、布局输出和渲染消费；增加同一布局结果在浏览器中实际落点的断言。
2. 在服务端预览与提交两层强制 `manual → auto` 的确认字段，并验证 UI、CLI、MCP 三条入口共用同一事务与失败无写入。
3. 补齐 A/B/C 专项矩阵和真实浏览器交互证据；先完成保存重开、模式切换/移动撤销重做、失败无部分写入和 ±5 CSS px 拖动误差。
4. 在不改写原始牛顿项目的副本上构造显式 auto 图层，按 1440×900 与 1024×768 记录前后质量指标，再决定是否接受第一版 A。

在上述项目完成并由独立复核确认前，不得合并、发布或宣称第一版 A 通过。
