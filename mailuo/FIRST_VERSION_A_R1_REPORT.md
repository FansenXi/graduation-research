# First Version A R1：关系标签契约与布局切换确认

- 仓库：`FansenXi/graduation-research`
- 分支：`mailuo`
- 基线：`9ff2d2e6f7db6d7ba419e731887625c270a52a5a`
- 日期：2026-12-11
- 状态：开发自测通过；独立 Review 提出的五项 P1 修复已实现并通过专项、完整门禁、构建和真实浏览器测试，等待重新独立 Review。第一版 A 的 A/B/C/D 验收矩阵仍有第 7 节列出的未完成项，不得把本报告读作独立验收通过。

## 1. 关系标签由布局结果进入 renderer

### 1.1 数据通路

- `packages/spatial-engine/src/types.ts`：`SpatialEdge` 增加可选 `edgeLabelPlacement?: {t:number; side:'above'|'below'}`；`AuthoredSpatialEdge` 直接继承，不另造结构。
- `packages/spatial-engine/src/authored-spatial.ts`：`composePreparedAuthoredSpatial()` 在 edge 映射内按 `edge.renderId` 读取 `prepared.layout.edgeLabelPlacements`；校验 `t` 有限且 `[0,1]`、`side` 合法，非法值抛 `invalid edge label placement for <renderId>`；合法值 `structuredClone` 后写入对应 `authoredEdge`。没有按 relationId/participantId/nodeDisplayId/数组下标匹配，`renderId` 不变。
- `apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx`：新增导出 helper `authoredEdgeLabelT(edge)`（非法/缺失回退 0.7，合法 clamp 到 `[0,1]`），普通直线和 selected 曲线共用同一个 `t`；`AuthoredEdgeLabel` 增加 `layoutPlacement`；标签输出携带布局来源与 `side`。
- `packages/layout-engine/src/edge-label-placement.ts`：`EdgeLabelRequest` 增加 `preferred`；每个请求先尝试 preferred，再按固定顺序 `0.5/1/3/2/3 × above/below` 去重 fallback；保留现有边界、障碍物、关系线穿字、标签重叠检查与跨请求排序，不把布局 placement 与运行时矩形 placement 混型。
- `apps/web-react/src/spatial/interaction/AuthoredEdgeLabels.tsx`：request 直接传 `preferred: item.label.layoutPlacement`；DOM 输出 `data-layout-placement` 与 `data-placement-source="layout-preferred" | "runtime-fallback" | "unresolved"`，不再由组件另算 preferred。

### 1.2 字体统一

- `apps/web-react/src/spatial/visual-tokens.ts`：唯一定义 `authoredRelationLabelFont = `${labelPx}px ${family}``。
- `authored-layout-measurement.ts` 的 canvas 测量与 `AuthoredEdgeLabels.tsx` 的 DOM `font` 都使用该 token；删除 `11px system-ui` 硬编码。字号、字体族、padding 可追溯到同一 token。

## 2. 服务端 manual → auto 确认

- `tools/local-project-authority.mjs`：
  - `previewLayerAction()` 不再用 `beforeMode==='manual'` 推断破坏性；只要目标为 `auto` 且目标层至少一个节点有 `position` 或 `fixed:true`，就生成 `requiresConfirmation`（`[{id,name}]`）。这覆盖 manual→auto、legacy 有坐标、legacy 只有 `fixed:true` 和显式 auto 但残留作者状态。
  - preview 对象保存并在返回值中始终返回 `requiresConfirmation`；preview 路径不写入 workspace/revision/history/receipt。
  - `#commitPlanned()` 将 `layer-action` 纳入确认集合；缺省或 `false` 抛 `启用自动排布会删除作者坐标，请先确认。`，检查发生在 prepareHistoryAction/commitHistoryAction/写入/revision/history/receipt 之前。测试直接证明失败前后 workspace、revision、canUndo、canRedo 不变，同一 preview 仍可用 `true` 成功提交且 `receipt.replayed!==true`；公开 `snapshot()` 不返回 history 内部链或 receipt 原文，因此报告不声称已对这两者做深比较。
  - 幂等摘要 `externalAction` 对确认类动作包含 `confirmManualLayout`，同一 requestId 不同确认状态不会被误判为同一请求。
- `apps/web-react/src/project-service.ts`：`ProjectLayerActionPreview.requiresConfirmation`；`commitLayerAction(preview, confirmManualLayout=false)` 把服务端 preview 与确认值提交，不重新计算确认条件。
- `apps/web-react/src/App.tsx`：先 preview，检查 revision 未变化，按 plan.requiresConfirmation 调用统一 `confirmManualLayout`；取消直接抛“已取消启用自动排布。”且不提交；确认后 `commitLayerAction(plan,true)`。
- `apps/web-react/src/AuthoredLayerEditor.tsx`：删除本地 `confirmAutomaticLayout` state 与确认 JSX，checkbox 直接提交 `set-layout`；图层删除确认保留。自动切换只保留 App 基于服务端 preview 的一套确认。
- `tools/project-client/commands.mjs`：`layer_layout` 增加可选 `confirmManualLayout`，仅 commit 传入；preview 不传。未新增公开命令。

## 3. 新增/修改测试

- `tests/runtime/authored-spatial.test.mjs`：按 renderId 传递、同一 relation 不同 branch 各自 placement、缺 placement 不抛错、非法 t 拒绝；`refinement edge placement is independent of graph.edges input order` 直接用 ordered/reversed/shuffled 的 `graph.edges` 调用真实 `refineAuthoredLayout()`，不反转最终 Map。
- `tests/runtime/authored-edge-selection.test.mjs`：`authoredEdgeLabelT` 合法/缺失/越界/NaN。
- `tests/runtime/edge-label-placement.test.mjs`：preferred 可用优先、被遮挡按固定 fallback、去重、无 preferred 兼容、输入反转稳定。
- `tests/runtime/local-project-authority.test.mjs`：manual→auto preview 确认、缺省/false 失败后 workspace/revision/canUndo/canRedo 不变、同一 preview 仍可用、`true` 成功且非 replay、auto→auto/manual→manual 不需要确认、legacy 有坐标需要确认、`legacy fixed-only and explicit auto stale state still require confirmation`、undo/redo；确认与拒绝均走真实 authority 路径。
- `tests/runtime/project-clients.test.mjs` / CLI schema 测试：`project_layer_layout` 的 MCP 与 CLI Schema 都声明可选 `confirmManualLayout`，MCP 描述明确 preview 返回 `requiresConfirmation`、commit 必须传确认；不同对象端点的 transition 仍不被 Schema 拒绝。UI、CLI/MCP 最终都调用同一 `local-project-authority` 的 preview/commit 校验。
- `tests/browser/firstA-r1-layer-mode.cjs`：真实构建产物的导入、取消、确认、撤销、重做、下载、重开。
- 既有 `tests/browser/authored-edge-field.cjs` 增加布局 preferred/font/DOM 断言，并覆盖两个选中且共享端点的 curve 标签：各自 `t`、`layout-preferred`、DOM 垂直分离、field 世界锚点不被 DOM 改写；字体同时比较导出的 token、inline font、computed size/family。

## 4. 验证结果

| 命令/测试 | 结果 | 日志 |
|---|---|---|
| core `tsc -p tsconfig.build.json` | exit 0 | `sw/firstA-r1-core-build.log` |
| web `tsc -p apps/web-react/tsconfig.json --noEmit` | exit 0 | `sw/firstA-r1-web-tsc.log` |
| Vite production build | exit 0 | `sw/firstA-r1-vite-build.log` |
| `node --test tests/runtime/authored-spatial.test.mjs` | pass | 并入完整门禁 |
| `node --test tests/runtime/edge-label-placement.test.mjs` | pass | 并入完整门禁 |
| `node --test tests/runtime/local-project-authority.test.mjs` | pass | 并入完整门禁 |
| `node --test tests/runtime/project-clients.test.mjs` | 2 pass / 0 fail | `sw/firstA-r1-project-clients.log` |
| 浏览器 `firstA-r1-layer-mode.cjs` | PASS，`{"errors":[]}` | `sw/firstA-r1-ui.log` / 终端输出 |
| 浏览器 `authored-edge-field.cjs` | exit 0；placement `t=.42`、`layout-preferred`、11px font | `sw/firstA-r1-edge-browser.log` |
| 完整 `node tools/test-editor.mjs`（R1 自测） | **920 passed, 0 failed, 0 cancelled, 0 skipped, 0 TODO, exit 0**（279011 ms） | `sw/firstA-r1-ci4.log` |
| 完整 `node tools/test-editor.mjs`（P1 最终） | **923 passed, 0 failed, 0 cancelled, 0 skipped, 0 TODO, exit 0**（258867 ms） | `sw/firstA-p1-ci3.log` |

R1 门禁在重新构建的 dist 后连续两次得到 920/0（`firstA-r1-ci3.log`、`firstA-r1-ci4.log`）；更早的 `firstA-r1-ci2.log` 在重建前也是 920/0。P1 最终树新增两个永久运行测试后为 923/0，见 `sw/firstA-p1-ci3.log`。R1 之前的同树门禁为 911/0（`sw/firstA-ci6.log`）。专项通过不替代完整门禁。

## 5. 浏览器证据说明

- 构建产物由 `tools/run-project-server.mjs` 提供（端口 5181，site `apps/web-react/dist`），不是 Vite dev/mock。
- UI 测试实际点击服务端确认框：取消后 checkbox 仍为手动且无 revision 变化；确认后模式为自动；撤销恢复手动与坐标，重做恢复自动；下载 `.mlproj` 后 `decodeProject` 断言 `mailuoLayoutMode:'auto'`、节点位置删除；重新导入后仍为自动。
- edge-field 测试在真实 DOM 上断言 `data-placement-source="layout-preferred"`、`data-layout-placement` 的 `t=.42`；P1 另断言两个共享端点 selected 分支各自 `t=.4`、field 世界锚点等于直线插值、DOM 盒子垂直间距 ≥15px，字体同时等于导出 token / inline `font` / computed `11px Inter`；像素与性能断言仍通过。

## 6. 修改文件

- `packages/spatial-engine/src/types.ts`、`authored-spatial.ts`、`authored-layout-refinement.ts`
- `packages/view-engine/src/authored-display.ts`（P1 legacy fixed-only 读取）
- `packages/layout-engine/src/edge-label-placement.ts`
- `apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx`
- `apps/web-react/src/spatial/interaction/AuthoredEdgeLabels.tsx`
- `apps/web-react/src/authored-edge-selection.ts`（`authoredEdgeLabelT`）
- `apps/web-react/src/spatial/visual-tokens.ts`
- `apps/web-react/src/authored-layout-measurement.ts`
- `apps/web-react/src/project-service.ts`
- `apps/web-react/src/App.tsx`
- `apps/web-react/src/AuthoredLayerEditor.tsx`
- `tools/local-project-authority.mjs`
- `tools/project-client/commands.mjs`
- `tests/runtime/authored-spatial.test.mjs`、`authored-edge-selection.test.mjs`、`edge-label-placement.test.mjs`、`authored-layout-font.test.mjs`、`local-project-authority.test.mjs`、`project-clients.test.mjs`、`authored-view-commands.test.mjs`
- `tests/browser/authored-edge-field.cjs`、`tests/browser/fixtures/authored-edge-field-harness.tsx`、`tests/browser/firstA-r1-layer-mode.cjs`
- `FIRST_VERSION_A_REPORT.md`、`PROJECT_STATUS.md`、`TASKS.md`、`FIRST_VERSION_A_R1_REPORT.md`

## 6.1 P1 独立 Review 修复（2026-12-11）

[独立 Review](FIRST_VERSION_A_R1_INDEPENDENT_REVIEW.md) 在 R1 自测后提出五项必须修复项。P1 不改变 R1 的三项主契约，只补齐“选中标签不使用布局落点”“refine 最终顺序”“失败事务证据”“legacy fixed-only 被静默删除”“字体证据不完整”五个缺口。

1. **选中关系标签**
   - 删除 `AuthoredEdgeField` 内的 `selectedLabelBoxes` 屏幕碰撞与 `unproject` 回写。selected 曲线的标签世界锚点仍取 `selectedLabelPosition`（布局 placement）或 `authoredCurvePoint(edge,labelT)`，DOM 位移不再改变 field 世界坐标。
   - `AuthoredEdgeLabels` 不再把 selected 曲线送入直线 `placeEdgeLabels()`；有 layout placement 时 `data-placement-source="layout-preferred"`，同时用 DOM-only fallback 垂直错开，防止共享端点标签重叠。
   - `authored-edge-field.cjs` 新增真实浏览器断言：两个共享端点、同一 `t=.4` 的 selected 分支各自保留 `t=.4`；field 平均位置等于直线在 `t=.4` 的插值（证明没有单侧挪动）；DOM 盒子垂直间距 ≥15px；字体等于导出 token。
2. **refine 输出与输入顺序**
   - `authored-layout-refinement.ts` 最终 `edgeLabelPlacements` 循环改用已排序 `orderedEdges`，不再在最后一段重新遍历 `graph.edges`。
   - `authored-spatial.test.mjs` 的 `refinement edge placement is independent of graph.edges input order` 用 ordered/reversed/deterministic-shuffled 的 `graph.edges` 调用真实 `refineAuthoredLayout()`，按 renderId 归一化后比较；测试不是对结果 Map 再排序。
3. **失败事务与确认边界**
   - `previewLayerAction()` 的确认条件改为“目标 `auto` 且存在任何 `position`/`fixed`”，不再依赖 `beforeMode==='manual'`；legacy fixed-only 和显式 auto 残留状态都会要求确认。
   - 失败测试直接断言 workspace、revision、canUndo、canRedo 不变；同一 preview 仍可用 `confirmManualLayout:true` 成功提交，`receipt.replayed!==true`。报告不声称公开 `snapshot()` 暴露了 history 内部链或 receipt 原文。
4. **legacy fixed-only 不被静默删除**
   - `authored-display.ts` 的节点位置校验允许“有 `fixed:true`、缺 `position`”的旧状态；有 `position` 时仍严格校验数值。`position:null` 仍作为非法配置原子拒绝。
   - `authored-view-commands.test.mjs` 的 malformed 用例从“删除 position”改为“position:null”，保留真正非法的原子拒绝测试，不把新合法状态误判为非法。
5. **字体证据**
   - 浏览器断言同时比较 `authoredRelationLabelFont` 导出值、inline `style.font`、computed `fontSize`/`fontFamily`；不再只检查 `startsWith('11px')`，并覆盖选中标签。

P1 专项结果：`authored-spatial`、`local-project-authority`、`authored-view-commands`、`spatial` 等定向测试通过；重建 core/web/Vite 后真实浏览器 `authored-edge-field.cjs` 与 `firstA-r1-layer-mode.cjs` 均 PASS。完整门禁为 **923 passed / 0 failed / 0 skipped / 0 TODO**（`sw/firstA-p1-ci3.log`）。P1 实现与测试提交为 `c8b65e4`。

## 7. 未完成事项与真实限制

1. 运行时 fallback 仍可能在 preferred 被遮挡/越界时选择另一个合法位置，并在 DOM 标记 `runtime-fallback`；selected 标签的 DOM 重叠已用纯 DOM 位移错开，但“遮挡时宁可不显示或移动障碍物”的产品策略仍未定义。
2. 真实浏览器未覆盖密集层关系点选、拖动误差 ≤5 CSS px、1024×768 实渲染和多角色标签矩阵。
3. B-01/B-02/B-03/B-05/B-07/B-08 的独立指标测试、C-03/C-04 的完整失败注入、D 牛顿前后质量表仍未补齐。
4. 旧项目跨层普通关系仍保留诊断，不自动迁移；本轮未改变数据。

## 8. 结论

R1 三个目标与独立 Review 五项 P1 修复均已落地：selected 标签保留布局/曲线锚点，DOM 只做可读性错位；refine 最终输出按 `orderedEdges`；manual→auto 的确认基于实际删除作者状态，失败提交的可观察状态不变；legacy fixed-only 可读且切换需确认；字体测量、inline 与 computed 证据使用同一 token。专项、构建和真实浏览器通过，完整门禁为 923/0（0 skipped、0 TODO）。第一版 A 整体仍未完成独立验收，缺口见第 7 节。

提交见 `mailuo` 分支：实现 `5a3c509`，MCP 参数断言 `7a75539`，验证记录 `eb7a8f3`/`a91322b`/`3fa55b8`。为在远端文档提交之后保持线性历史，上述 R1 提交经 rebase 重建；`git diff r1-backup..HEAD -- sw` 为空，代码与 920/0 门禁时的树一致。未新建分支，未合并。
