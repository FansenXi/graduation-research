# First Version A R1：关系标签契约与布局切换确认

- 仓库：`FansenXi/graduation-research`
- 分支：`mailuo`
- 基线：`9ff2d2e6f7db6d7ba419e731887625c270a52a5a`
- 日期：2026-12-11
- 状态：本轮三个目标已实现并通过专项、构建、真实浏览器和完整门禁；第一版 A 的 A/B/C/D 验收矩阵仍有第 7 节列出的未完成项，不得把本报告读作独立验收通过。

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
  - `previewLayerAction()` 根据真实 `before` 状态和 `authoredLayerLayoutMode()` 计算 `beforeMode`；仅当目标为 `auto`、当前为 `manual` 且目标层至少一个节点有 `position` 或 `fixed:true` 时生成 `requiresConfirmation`（`[{id,name}]`）。
  - preview 对象保存并在返回值中始终返回 `requiresConfirmation`，preview 不改变 workspace/revision/history/external receipt。
  - `#commitPlanned()` 将 `layer-action` 纳入确认集合；缺省或 `false` 抛 `启用自动排布会删除作者坐标，请先确认。`，检查发生在 prepareHistoryAction/commitHistoryAction/写入/revision/history/receipt 之前。
  - 幂等摘要 `externalAction` 对确认类动作包含 `confirmManualLayout`，同一 requestId 不同确认状态不会被误判为同一请求。
- `apps/web-react/src/project-service.ts`：`ProjectLayerActionPreview.requiresConfirmation`；`commitLayerAction(preview, confirmManualLayout=false)` 把服务端 preview 与确认值提交，不重新计算确认条件。
- `apps/web-react/src/App.tsx`：先 preview，检查 revision 未变化，按 plan.requiresConfirmation 调用统一 `confirmManualLayout`；取消直接抛“已取消启用自动排布。”且不提交；确认后 `commitLayerAction(plan,true)`。
- `apps/web-react/src/AuthoredLayerEditor.tsx`：删除本地 `confirmAutomaticLayout` state 与确认 JSX，checkbox 直接提交 `set-layout`；图层删除确认保留。自动切换只保留 App 基于服务端 preview 的一套确认。
- `tools/project-client/commands.mjs`：`layer_layout` 增加可选 `confirmManualLayout`，仅 commit 传入；preview 不传。未新增公开命令。

## 3. 新增/修改测试

- `tests/runtime/authored-spatial.test.mjs`：按 renderId 传递、反转 edges 顺序、同一 relation 不同 branch 各自 placement、缺 placement 不抛错、非法 t 拒绝。
- `tests/runtime/authored-edge-selection.test.mjs`：`authoredEdgeLabelT` 合法/缺失/越界/NaN。
- `tests/runtime/edge-label-placement.test.mjs`：preferred 可用优先、被遮挡按固定 fallback、去重、无 preferred 兼容、输入反转稳定。
- `tests/runtime/local-project-authority.test.mjs`：manual→auto preview 确认、缺省/false 失败且 workspace/revision/history/receipt 不变、preview 仍可用、`true` 成功、auto→auto/manual→manual 不需要确认、legacy 有坐标需要确认、undo/redo；确认与拒绝均走真实 authority 路径。
- `tests/runtime/project-clients.test.mjs` / CLI schema 测试：`project_layer_layout` 的 MCP 与 CLI Schema 都声明可选 `confirmManualLayout`，MCP 描述明确 preview 返回 `requiresConfirmation`、commit 必须传确认；不同对象端点的 transition 仍不被 Schema 拒绝。UI、CLI/MCP 最终都调用同一 `local-project-authority` 的 preview/commit 校验。
- `tests/browser/firstA-r1-layer-mode.cjs`：真实构建产物的导入、取消、确认、撤销、重做、下载、重开。
- 既有 `tests/browser/authored-edge-field.cjs` 增加布局 preferred/font/DOM 断言。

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
| 完整 `node tools/test-editor.mjs` | **920 passed, 0 failed, 0 cancelled, 0 skipped, 0 TODO, exit 0**（279011 ms） | `sw/firstA-r1-ci4.log` |

完整门禁在重新构建的 dist 后连续两次得到 920/0（`firstA-r1-ci3.log`、`firstA-r1-ci4.log`）；更早的 `firstA-r1-ci2.log` 在重建前也是 920/0。R1 之前的同树门禁为 911/0（`sw/firstA-ci6.log`）。专项通过不替代完整门禁。

## 5. 浏览器证据说明

- 构建产物由 `tools/run-project-server.mjs` 提供（端口 5181，site `apps/web-react/dist`），不是 Vite dev/mock。
- UI 测试实际点击服务端确认框：取消后 checkbox 仍为手动且无 revision 变化；确认后模式为自动；撤销恢复手动与坐标，重做恢复自动；下载 `.mlproj` 后 `decodeProject` 断言 `mailuoLayoutMode:'auto'`、节点位置删除；重新导入后仍为自动。
- edge-field 测试在真实 DOM 上断言 `data-placement-source="layout-preferred"`、`data-layout-placement` 的 `t=.42`，computed font 以 `11px` 开头；像素与性能断言仍通过。

## 6. 修改文件

- `packages/spatial-engine/src/types.ts`、`authored-spatial.ts`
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
- `tests/runtime/authored-spatial.test.mjs`、`authored-edge-selection.test.mjs`、`edge-label-placement.test.mjs`、`authored-layout-font.test.mjs`、`local-project-authority.test.mjs`、`project-clients.test.mjs`
- `tests/browser/authored-edge-field.cjs`、`tests/browser/firstA-r1-layer-mode.cjs`
- `FIRST_VERSION_A_REPORT.md`、`PROJECT_STATUS.md`、`TASKS.md`、`FIRST_VERSION_A_R1_REPORT.md`

## 7. 未完成事项与真实限制

1. 运行时 fallback 仍可能在 preferred 被遮挡/越界时选择另一个合法位置，并在 DOM 标记 `runtime-fallback`；本轮没有定义“遮挡时宁可不显示或移动障碍物”的产品策略。
2. 真实浏览器未覆盖密集层关系点选、拖动误差 ≤5 CSS px、1024×768 实渲染和多角色标签矩阵。
3. B-01/B-02/B-03/B-05/B-07/B-08 的独立指标测试、C-03/C-04 的完整失败注入、D 牛顿前后质量表仍未补齐。
4. 旧项目跨层普通关系仍保留诊断，不自动迁移；本轮未改变数据。

## 8. 结论

三个目标均已落地：布局 placement 按 renderId 进入 renderer 并由 DOM 证据证明；manual→auto 的确认由服务端 preview 决定、commit 强制且失败无部分写入；测量字体与 DOM 字体共用唯一 token。完整门禁 920/0，浏览器专项通过。第一版 A 整体仍未完成独立验收，缺口见第 7 节。

提交见 `mailuo` 分支：实现 `5a3c509`，MCP 参数断言 `7a75539`，验证记录 `eb7a8f3`/`a91322b`/`3fa55b8`。为在远端文档提交之后保持线性历史，上述 R1 提交经 rebase 重建；`git diff r1-backup..HEAD -- sw` 为空，代码与 920/0 门禁时的树一致。未新建分支，未合并。
