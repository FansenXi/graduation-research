# P0-R4.2 报告：联合移动预览重放完整前置操作

- 分支：`p0/cross-layer-navigation`
- 基线：`64cf9c44cf2fe175deea381cc12806130646469a`
- 上一轮实现：`320ea0b2ea04de78a55d79321da218cc9d96e6d1`
- 本轮性质：P0-R4.1 必要补修；R4.1 仍待独立 Review，不因本报告标记为通过。
- 实现提交：见文末；本报告随后以独立文档提交记录 SHA。

## 1. 修改前根因

`packages/workspace-commands/src/index.ts` 的 `authoredViewBeforeFirstMove()` 在 R4.1 中只重放了：

```ts
if(operation.type==='view.setting'&&operation.key===AUTHORED_DISPLAY_KEY)
  current={...current,authoredDisplay:structuredClone(operation.value)};
```

因此，第一个 move 之前允许的其它 authoredDisplay 修改都没有进入 planner 基座：

- `node-displays.position`：planner 仍用旧坐标；正式 commit 先改坐标，preview 与 commit 不一致。
- `node-display.add`：planner 看不到新节点，错误报 `unknown node display`，合法事务被 preview 拒绝。
- `layer.depth.set` / `layer.space.set` / `layer.move` / `layer.remove`：planner 的图层元数据、顺序、存在性与正式执行到 move 前的状态不同。
- `relation-display.add` / `layer-transition.add`：planner 看不到新关系显示或 transition，冲突报告与受影响关系不完整。

根因不是 planner 算法，而是规划基座被一个只识别部分操作的手写函数模拟。

## 2. 修改后的调用链

### 2.1 Workspace 预览

`prepareWorkspaceOperations()` 的 `view.edit` 分支：

1. 用 `viewEditMoveSources(operations)` 找出全部 `node-display.move` 与 `node-displays.move`，保留原始 `operationIndex`。
2. 调用 `authoredViewBeforeFirstMove(target, operations, after, viewOptions)`。
3. 该函数用 `operations.findIndex(isViewMoveOperation)` 找第一个 move。
4. 前缀为空时直接返回 `target.view`。
5. 否则创建隔离的 `new ViewEditor(target.view)`，调用 `planningEditor.replayPrefix(operations.slice(0, firstMove), graph, options)`。
6. 把 `planningEditor.view` 作为唯一基座传给 `planNodeDisplayMoves()`。
7. `planNodeDisplayMoves()` 仍只接收一次统一移动集合，生成一份 `NodeDisplayMovePlan`。
8. 预览使用该 plan 的 `conflicts`、`canCommit`、`viewEditPreviews`；不再逐操作调用 `previewNodeDisplayMove()` 决定批次合法性。
9. 前缀或规划抛错时，preview 返回 `{blocked:true, viewEditPreviews:[]}`；commit 重新抛出，不产生部分状态。

### 2.2 正式提交

正式事务仍由原来的 `executeViewBatch()` 按 `op.operations` 原始顺序执行：

- 先执行全部前缀（与 planner 重放的前缀相同）。
- 到第一个 move 时，由 `ViewEditor.transact()` 对整个操作数组一次应用并统一规划。
- 最终仍调用 `introducedAuthoredDisplayIssues()`；`deferRelationLayerMismatch` 范围未扩大，最终非法状态仍拒绝。
- 正式提交不会执行两次完整事务；planner 只执行前缀，正式事务只执行一次完整数组。

### 2.3 ViewEditor

`ViewEditor.transact()` 拆为：

```ts
transact(ops, graph?, options?) { this.apply(ops, graph, options, true); }
replayPrefix(ops, graph?, options?) { this.apply(ops, graph, options, false); }
private apply(ops, graph, options, diagnose) { ... }
```

`diagnose=false` 只跳过中间状态的领域诊断（depth/space 校验、authoredDisplay 新增引用诊断），结构校验（`validate(next)`）、操作顺序约束、op 应用和 graph 快照仍执行。最终提交始终 `diagnose=true`。

## 3. 临时 ViewEditor 的隔离方式

- 只读取 `target.view` 的当前快照，新建 `ViewEditor`，不挂到 WorkspaceEditor。
- 使用与正式提交相同的 `graph`（`after`）和相同的 `options`（含 `authoredLayerDepth`、`deferRelationLayerMismatch`）。
- 只执行第一个 move 之前的 `operations.slice(0, firstMove)`；不包含任何 move。
- 只读取 `planningEditor.view`，不读取其 revision/history/past/future；临时 editor 随调用结束丢弃。
- 临时 editor 抛出错误时，预览 blocked、提交抛错；workspace、正式 editor revision 与 undo/redo 均未改变。
- 不使用 `target.transact()`，不污染正式事务；不执行完整事务两次。

## 4. 前置操作覆盖表

| 前置操作 | 正式执行路径 | planner 基座覆盖 | 测试 |
|---|---|---|---|
| `view.setting(authoredDisplay)` | ViewEditor.apply | 是 | T-R4-05、T-R4-12、T-R4.2-06 |
| `node-displays.position` | ViewEditor.apply | 是 | T-R4.2-01 |
| `node-display.add` | ViewEditor.apply | 是 | T-R4.2-02、T-R4.2-06 |
| `layer.depth.set` | ViewEditor.apply | 是（V3） | T-R4.2-04 |
| `layer.space.set` | ViewEditor.apply | 是（V3） | T-R4.2-04 |
| `layer.move` | ViewEditor.apply | 是 | T-R4.2-03 |
| `layer.remove` | ViewEditor.apply | 是 | T-R4.2-09 |
| `relation-display.add` | ViewEditor.apply | 是 | T-R4.2-05、T-R4.2-07 |
| `layer-transition.add` | ViewEditor.apply | 是 | T-R4.2-09 |

说明：

- 上述操作全部走同一个临时 `ViewEditor.replayPrefix()`，没有按操作类型另写模拟器。
- `layer.depth.set` / `layer.space.set` 的 workspace 测试受 0.5.1 importer 限制（见第 11 节），因此 T-R4.2-04 使用真实 V3 `ViewDefinition` 直接进入 `ViewEditor` + `planNodeDisplayMoves()`；同一 producer 的 workspace 路径用 T-R4.2-01/02/03/05/06/09 覆盖。
- `layer.remove` 的依赖阻断与 `layer-transition.add` 的引用校验仍由正式 `ViewEditor` 执行；临时 editor 不绕过这些检查，只跳过最终领域诊断。

## 5. 新增测试与真实结果

测试文件：`mailuo/sw/tests/runtime/workspace-view-edit-joint-preview.test.mjs`

| 测试 | 输入 | 结果 |
|---|---|---|
| T-R4.2-01 | `node-displays.position(node:a:letters -> 99,88)` + `node-display.move(node:a:letters -> third, 3,4)` | pass；preview 与 commit 最终坐标均为 3,4，前置坐标未被旧状态覆盖 |
| T-R4.2-02 | `node-display.add(node:new:letters)` + `move(node:new:letters -> third, 3,4)` | pass；不报 `unknown node display`，新节点身份、图层、坐标正确，无重复显示 |
| T-R4.2-03 | `layer.move(layer:letters -> after layer:people)` + `move(node:a:letters -> third)` | pass；planner 基座图层顺序为新顺序，preview 与 commit 完整 authoredDisplay 一致 |
| T-R4.2-04 | V3 fixture：`layer.depth.set(layer:first,-4)` + `layer.space.set(layer:first, scale 2, origin 10,20)` + `move(node:b:first -> second, 7,8)` | pass；planner 与 commit 均保留 depth=-4、space 三字段，move 结果正确 |
| T-R4.2-05 | `relation-display.add(display:new:letters)`（sender/recipient/author）+ 两个 move | pass；preview blocked，冲突归属新关系显示且 affectedBranchIds 包含 sender/recipient，commit 拒绝，workspace 不变 |
| T-R4.2-06 | `view.setting(authoredDisplay)` + `node-display.add` + 两个 move | pass；一次联合规划，operationIndex `[2,3]`，preview 与 commit 归一化 authoredDisplay 与独立 expected 一致 |
| T-R4.2-07 | 非法 `relation-display.add` 前缀 + move | pass；preview blocked 且 `viewEditPreviews=[]`，commit 拒绝；WorkspaceHistory 的 revision、undo、redo、workspace 不变 |
| T-R4.2-08 | move 后的 `view.setting(authoredDisplay)`、`node-displays.position`、两 move 之间插入 authoredDisplay 修改；move 后普通 `position.set`、普通 `view.setting` | pass；前者均拒绝，后者均允许 |
| T-R4.2-09 | `layer.remove(layer:temp)` + `layer-transition.add(route:new)` + `move(node:a:letters -> third)` | pass；临时层消失、transition 保留、节点到 third，preview 与 commit 归一化一致 |

专项结果：

- `workspace-view-edit-joint-preview.test.mjs`：23 tests / 23 pass / 0 fail / 0 skipped / 0 todo。
- `node-display-move.test.mjs`：23 tests / 20 pass / 0 fail / 3 todo。
- `clipboard-cut.test.mjs`：20 / 20 pass。
- `workspace-atomic-view-edit.test.mjs`：11 / 11 pass。
- `authored-display.test.mjs`：4 / 4 pass。
- `authored-display-projection.test.mjs`：14 / 14 pass。
- `authored-v3-layer-depth.test.mjs`：6 / 6 pass。
- `authored-layer-navigation.test.mjs`：18 / 18 pass。
- `authored-reading-routes.test.mjs`：8 / 8 pass。

日志：

- `mailuo/sw/r42-workspace-view-edit-joint-preview-tests.log`
- `mailuo/sw/r42-node-display-move-tests.log`
- `mailuo/sw/r42-clipboard-cut-tests.log`
- `mailuo/sw/r42-workspace-atomic-view-edit-tests.log`
- `mailuo/sw/r42-authored-display-tests.log`
- `mailuo/sw/r42-authored-display-projection-tests.log`
- `mailuo/sw/r42-authored-v3-layer-depth-tests.log`
- `mailuo/sw/r42-authored-layer-navigation-tests.log`
- `mailuo/sw/r42-authored-reading-routes-tests.log`

## 6. preview、commit、expected 对照

T-R4.2-01/02/03/04/06/09 均在断言中比较：

- `preview.workspace`（`prepareWorkspaceOperations()` 的最终 workspace）
- `prepareWorkspaceBatch(workspace, edit(operations)).workspace`（正式批量提交）
- 独立构造的 expected authoredDisplay

比较字段为归一化后的 `authoredDisplay`（图层、节点、关系显示、分支、transition、depth/space），不含无意义的对象引用顺序。结果全部 `deepEqual`，未出现 preview 保留旧坐标、旧图层、旧 transition 或旧关系结构的情况。

T-R4.2-05 断言冲突对象：唯一 `relation-display-layer-mismatch`，`displayId=display:new:letters`，`affectedBranchIds` 只含实际移动的两条分支，不复制到其它分支。

## 7. revision、undo、redo 不变性

T-R4.2-07 使用真实 `createWorkspaceHistoryApi()`：

1. 先提交一个合法 move，记录 `visibleSession`（workspace、revision、past、future）。
2. 对包含非法前缀的请求调用 `prepareHistoryAction()`，断言 reject。
3. 再次读取 `visibleSession`，断言与失败前完全一致。

T-ATOMIC-06/07/08/09/10 继续运行并全部通过：undo 恢复完整原状态、redo 恢复完整目标、同一 requestId 只产生一条历史、revision 变化后拒绝旧 preview、失败事务不触碰 sources/citations/records/relations/其它视图。

## 8. 构建结果

| 命令 | 结果 | 日志 |
|---|---|---|
| `node node_modules/typescript/bin/tsc -p tsconfig.build.json` | exit 0 | `sw/r42-build-core.log` |
| `node node_modules/typescript/bin/tsc -p apps/web-react/tsconfig.json --noEmit` | exit 0 | `sw/r42-build-web.log` |
| `node node_modules/vite/bin/vite.js build apps/web-react` | exit 0，13.61s | `sw/r42-build-vite.log` |

## 9. 完整 CI 与基线逐项比较

命令：

```powershell
node tools/test-editor.mjs 2>&1 | Tee-Object -FilePath gate-p0r42-final.log
```

结果：**exit 1，不得称为通过**。

| 指标 | R4.1 基线 `gate-p0r41-final3.log` | R4.2 最终 `gate-p0r42-final.log` |
|---|---|---|
| tests | 858 | 867 |
| pass | 834 | 843 |
| fail | 20 | 20 |
| cancelled | 0 | 0 |
| skipped | 0 | 0 |
| todo | 4 | 4 |
| exit | 1 | 1 |

新增 9 个测试、通过 9 个（T-R4.2-01 至 09）。失败名称逐项比较：

- 新增失败：0
- 消失失败：0
- 共同失败：20
- 20 个失败文件/子测试名称与 R4.1 基线完全相同；失败原因段落除临时目录路径外无变化。

共同失败（均为既有失败，非本轮引入）：

`archive-entry-metadata`、`archive-limits`、`authored-node-styles-v2`、`citation-persistence-v2`、`a serialized copy history...`、`new display, relation display and branch IDs...`、`core.test`、`move evidence lists...`、`named-snapshot-cli`、`project-writeback-browser`、`opaque references...`、`a project file can preview...`、`spatial`、`v05_completion`、`workspace-context-commands`、`workspace-edit-v2`、`workspace-exchange-cli`、`workspace-pack`、`workspace-store`、`workspace-write-gate`。

4 个 TODO 与基线相同：

- `clipboard rejects a changed selection without treating layer visibility as a content edit`
- `a moved cross-layer relationship supports source-aware navigation and reverse focus without changing its historical meaning`
- `a saved .mlproj survives write interruption, detects external changes and opens in a new process`
- `persisted cross-layer relationship rules are enforced identically by preview and commit`

## 10. 修改文件清单

- `mailuo/sw/packages/view-engine/src/index.ts`
- `mailuo/sw/packages/workspace-commands/src/index.ts`
- `mailuo/sw/tests/runtime/workspace-view-edit-joint-preview.test.mjs`
- `mailuo/P0_R4_2_REPORT.md`（本报告，独立文档提交）

## 11. 未解决问题与明确限制

1. **V3 depth/space 的 workspace 预览入口**：`prepareWorkspaceOperations()` 通过 `importWorkspaceJson()`，当前只接受 0.5.1；V3 depth/space 测试使用真实 `ViewDefinition` 直接进入 `ViewEditor` + `planNodeDisplayMoves()`，未走 workspace JSON 入口。该限制不是本轮引入，但意味着 V3 depth/space 的 workspace 级 preview 仍缺少同一路径覆盖。
2. **`replayPrefix()` 是内部 API**：它跳过中间领域诊断。注释明确“不得用于提交”，但它位于公开类上，外部调用者若误用可绕过中间诊断。本轮未改 API 可见性，以免扩大改动面；建议后续做包内可见性或独立规划器 API。
3. **前缀失败的表现**：preview 返回 `blocked=true`、`viewEditPreviews=[]`，不回传具体前缀错误的 issue 列表；commit 抛出原始错误。调用方目前只消费 blocked，错误详情需从 commit 异常获取。
4. **未修改 UI/MCP/CLI**：本轮按要求只改规划与 ViewEditor；UI 仍通过 workspace 命令消费 preview/commit。
5. **R4.1/R4.2 状态**：R4.1 暂不验收；本报告与实现等待独立 Review，未合并任何分支。

## 12. 提交

- 实现+测试提交：`83e25954c3b7355593f8aba6d07fe0b9746695e5`
- 报告提交：独立文档提交（本文件）
- 远端分支：`p0/cross-layer-navigation`
