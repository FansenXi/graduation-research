# P0-R3：Workspace 原子结构迁移的预览与提交一致性

- 分支：`p0/cross-layer-navigation`
- 基准提交：`c333026912343220cf497da738699b3b8d1f6ade`
- 工作树：`D:\Grad\mailuo\_work\p0-cross-layer-nav-20261209\branch-p0\mailuo`
- 状态：实现与验证完成，已提交到本分支（`git log -1`）
- 范围：只修 Workspace 预览/提交对同一个 `view.edit` 批次的中间状态校验；未改 UI、MCP、案例数据、普通关系层内约束。

## 1. 结论

根因不在 `planNodeDisplayMoves()`，也不在 `ViewEditor.transact()` 的最终校验，而在 `workspace-commands/src/index.ts` 的 `prepareWorkspaceOperations()`：

- 旧实现为每个 `view.edit` 创建 `simulation = new ViewEditor(target.view)`；
- 对批次中的每个 move 操作，先用 `previewNodeDisplayMove(simulation.view, ...)` 判断并立即在 `simulation` 上执行 `executeViewBatch(simulation, [edit])`；
- 当批次的第一项是 `view.setting`（把 relationDisplay.layerId 改为 B），第二项才是 move 时，第一项执行后，`simulation` 处于“关系在 B、节点仍在 A”的中间态；
- 下一次单 edit 的 `applyNodeDisplayMove()` 看到该中间态，立即抛出 `relation-display-layer-mismatch`，导致 Workspace 预览拒绝；
- 但同一个 `view.edit` 交给 `ViewEditor.transact()` 时，操作是按顺序全部执行、最后才做 `introducedAuthoredDisplayIssues()`，所以能接受同一个批次。

本次修改把 Workspace 的 move 预览改为“针对批次前视图生成信息性 preview”，并允许**仅关系归属冲突**在执行期间暂缓，最后仍由 `ViewEditor.transact()` 对完整最终状态做领域校验。重复目标、策略等非关系归属冲突仍然立即阻断；不允许提交非法最终状态。

## 2. 完整调用链

### 2.1 预览（修改前）

```text
operations
→ createWorkspaceHistoryApi().prepareHistoryAction()            workspace-history.ts:398
→ applyAction()                                                  workspace-history.ts:232
→ prepareVersionedWorkspaceBatch()                               versioned-batch.ts:220
→ prepareWorkspaceBatch() / prepareWorkspaceBatchV3()            index.ts:700 / 633
→ prepareWorkspaceOperations()                                   index.ts:717
→ for each view.edit:
    simulation = new ViewEditor(target.view)
    for each edit in op.operations:
      previewNodeDisplayMove/Batch(simulation.view, after, edit)
      executeViewBatch(simulation, [edit], after)                index.ts:774/778/786
→ ViewEditor.transact()                                          view-engine/src/index.ts:45
→ applyNodeDisplayMove() / applyNodeDisplayBatchMove()
→ planNodeDisplayMoves()
→ introducedAuthoredDisplayIssues()                              view-engine/src/index.ts:128
```

旧行为下，`view.setting` 与随后的 move 被拆成两次 `transact` 校验；第一次只执行 setting，必然得到中间态 mismatch，因此在 Workspace 层提前失败。

### 2.2 预览（修改后）

```text
operations
→ prepareHistoryAction() → applyAction()
→ prepareVersionedWorkspaceBatch()
→ prepareWorkspaceBatch() → prepareWorkspaceOperations()
→ view.edit:
    hasMoves = operations 中存在 node-display.move / node-displays.move
    preview 仍逐 edit 生成（针对 target.view），但只用于诊断/展示
    非 relation-display-layer-mismatch 冲突 → 立即 blocked/throw
    其余情况 → executeViewBatch(target, op.operations, after, {deferRelationLayerMismatch:true})
→ ViewEditor.transact() 在隔离的 target ViewEditor 中按顺序执行全部操作
→ introducedAuthoredDisplayIssues() 对完整最终 ViewDefinition 校验
→ 成功后才更新 prepared.workspace 的 views / changes
```

### 2.3 提交（修改前后相同路径）

```text
createWorkspaceHistoryApi().commitHistoryAction()                workspace-history.ts:421
→ 校验 prepared 身份、requestId、revision、baseline digest        421-439
→ applyAction() 重新执行同一 action                              :440
→ 比较 applied.changes 与 preview.changes                        :441
→ compareAndSwap / receipt / revision++                          :444+
```

提交并不信任预览对象中的 workspace 副本；它用同一 `prepareVersionedWorkspaceBatch()` 重新计算最终 workspace，并要求 `changes` 与预览完全一致，同时校验 revision 与 requestId。因此 preview 和 commit 的最终 ViewDefinition 语义一致。

## 3. 修改清单

### 3.1 `sw/packages/view-engine/src/node-display-move.ts`

新增：

```ts
export interface NodeDisplayMoveApplyOptions {
  deferRelationLayerMismatch?: boolean;
}
export function isDeferrableNodeDisplayMoveConflict(conflicts: readonly {kind:string}[]): boolean {
  return conflicts.length > 0 &&
    conflicts.every(conflict => conflict.kind === 'relation-display-layer-mismatch');
}
```

`applyNodeDisplayMove(view, graph, op, policy?, options={})`：

- 修改前：`if (!plan.canCommit) throw ...`。
- 修改后：只有 `plan.canCommit` 为 false，且 `options.deferRelationLayerMismatch` 未开启，或冲突中包含非关系归属冲突时才抛错；默认参数下行为完全不变。

### 3.2 `sw/packages/view-engine/src/node-display-batch-move.ts`

`applyNodeDisplayBatchMove(view, graph, op, options={})` 使用同一规则；默认调用行为不变。

### 3.3 `sw/packages/view-engine/src/index.ts`

`ViewEditor.transact()` 新增可选参数：

```ts
{ authoredLayerDepth?: 'v3'; deferRelationLayerMismatch?: boolean }
```

并仅对 move 操作传入 `moveOptions`。最终 `introducedAuthoredDisplayIssues()` 没有被关闭、没有放宽。

### 3.4 `sw/packages/workspace-commands/src/index.ts`

`executeViewBatch()` 的 options 增加 `deferRelationLayerMismatch?: boolean`，原样传给 `editor.transact()`。

`prepareWorkspaceOperations()` 的 `view.edit` 分支：

- 修改前：逐 edit 创建 `simulation`，逐 edit 预览并立即执行，任一 edit 失败即拒绝。
- 修改后：
  - 仍逐 edit 生成 `movePreviews`，但不再用 `simulation` 作为校验基线；
  - 只把 `relation-display-layer-mismatch` 交给最终校验；
  - `node-display.move` 的重复目标、策略冲突等仍立即 blocked/throw；
  - 整个 `op.operations` 只执行一次 `executeViewBatch(target, op.operations, after, viewOptions)`；
  - 只有 `executeViewBatch` 成功后才把 `target.view` 写入 `workspace.views` 和 `changes`；
  - 预览失败时返回输入 workspace 的 clone，不写入正式 revision、历史或来源资料。

### 3.5 测试

- 修改 `sw/tests/runtime/node-display-move.test.mjs`：
  - `T-MOVE-08` 从“Workspace 预览拒绝 + 直接 ViewEditor”改为真正的 Workspace 预览、提交、撤销、重做测试；
  - 不减少原有用例，不降低断言。
- 新增 `sw/tests/runtime/workspace-atomic-view-edit.test.mjs`：
  - `T-ATOMIC-01` 至 `T-ATOMIC-10`；
  - 额外一条 `prepareWorkspaceBatch` 与 history preview 最终 workspace 一致性断言。

## 4. 关键行为对照

| 场景 | 修改前 | 修改后 |
|---|---|---|
| 同一 `view.edit` 中先 setting relation layer→B，再移动全部端点到 B | Workspace 预览在第一次 move 校验中间态时拒绝 | 预览通过；最终状态校验通过；提交通过 |
| 只移动部分端点，relation 仍在 B | 拒绝 | 拒绝（最终状态 mismatch） |
| 只改 relation layer，不移动端点 | 拒绝 | 拒绝（最终状态 mismatch） |
| 批次中间态非法、后续操作修复 | Workspace 层按 edit 顺序提前失败 | 预览/提交通过；最终状态校验通过 |
| 最终状态非法，无论操作顺序 | 拒绝 | 拒绝；不写入 |
| 重复目标/策略冲突 | 立即拒绝 | 仍然立即拒绝；不被 defer |
| 提交时 revision 改变 | 拒绝 | 拒绝 |
| 同一 requestId 重试 | 一次历史 | 一次历史；回放不重复写入 |

## 5. T-ATOMIC 测试输入与最终 ViewDefinition

fixture：`tests/fixtures/authored-view-two-layers.json`；测试在 `sample()` 中追加 `layer:manuscript` 和一个 citation。初始关系显示：

```text
relationDisplay display:letter:letters
  layerId = layer:letters
  relationId = relation:letter
  branches = sender(person:a), recipient(person:b), author(person:a)
node a = node:a:letters(layer:letters), node b = node:b:letters(layer:letters)
```

| 测试 | 实际输入 | 最终 ViewDefinition / 结果 |
|---|---|---|
| T-ATOMIC-01 | `view.setting(authoredDisplay: relation layer=manuscript)` + `node-displays.move(a,b→manuscript)` | relation 与 a/b 全部在 `layer:manuscript`；branch id、participantId、relationId、sources、citations 不变；preview 不写入；commit 通过 |
| T-ATOMIC-02 | setting relation→manuscript + 只移动 a | preview 和 commit 均以 `relation-display-layer-mismatch` 拒绝；session 序列化不变 |
| T-ATOMIC-03 | 只 setting relation→manuscript，不移动节点 | 以 mismatch 拒绝；workspace 不变 |
| T-ATOMIC-04 | 先用独立 `ViewEditor.transact([setting])` 证明单独 setting 是非法中间态；再用同一 setting+move 批次 preview/commit | 批次通过；最终关系与端点都在 manuscript |
| T-ATOMIC-05 | settingFirst=true/false，均只移动 a，relation 最终在 manuscript | 两种顺序均以 mismatch 拒绝，不写入 |
| T-ATOMIC-06 | 原子批次 commit 后 undo | 深等原始 workspace；`canUndo=false` |
| T-ATOMIC-07 | 原子批次 commit→undo→redo | redo 深等 committed workspace；关系与端点布局恢复 |
| T-ATOMIC-08 | 相同 requestId 提交两次 | 第一次 revision=1；第二次 `replayed=true`；past 长度 1、receipts 长度 1 |
| T-ATOMIC-09 | preview 后对同一 session 做一次 label 编辑（revision→1），再提交旧 preview | `commitHistoryAction` 以 stale/revision 拒绝；关系仍在 letters，revision=1 |
| T-ATOMIC-10 | 非法部分移动 preview | session 快照不变；sources/citations/records/relations/其他 view/authoredDisplay 均不变 |
| 一致性 | history preview 与 `prepareWorkspaceBatch(...,{preview:true})` 对比 | `blocked` 为空；两者最终 workspace 深等 |

`T-MOVE-08` 的实际输入与最终状态：

- relation display `display:letter:letters` 从 `layer:letters` 改为 `layer:manuscript`；
- `node:a:letters`、`node:b:letters` 同一批次移动到 `layer:manuscript`；
- 断言 relation 的 id、relationId、branch id、participantId 保持；所有 branch.nodeDisplayId 指向的显示都在 manuscript；
- 提交后 undo 深等 before，redo 深等 committed；
- 原 workspace、sources、citations 均不被改写。

## 6. 验证结果

### 6.1 构建

| 命令 | 结果 | 日志 |
|---|---|---|
| `node node_modules/typescript/bin/tsc -p tsconfig.build.json` | exit 0 | `sw/build-p0r3-core.log` |
| `node node_modules/typescript/bin/tsc -p apps/web-react/tsconfig.json --noEmit` | exit 0 | `sw/build-p0r3-web.log` |
| `node node_modules/vite/bin/vite.js build apps/web-react` | exit 0；仅有 chunk >500 kB 警告 | `sw/build-p0r3-vite.log` |
| `git diff --check` | exit 0 | 直接输出 |

### 6.2 专项测试

工作目录：`sw`。

| 测试文件 | tests | pass | fail | todo |
|---|---:|---:|---:|---:|
| `workspace-atomic-view-edit.test.mjs` | 11 | 11 | 0 | 0 |
| `node-display-move.test.mjs` | 23 | 20 | 0 | 3 |
| `clipboard-cut.test.mjs` | 20 | 20 | 0 | 0 |
| `authored-layer-navigation.test.mjs` | 18 | 18 | 0 | 0 |
| `authored-reading-routes.test.mjs` | 8 | 8 | 0 | 0 |
| `authored-display.test.mjs` | 4 | 4 | 0 | 0 |
| 合计 | 84 | 81 | 0 | 3 |

日志：`sw/p0r3-*.log`。

### 6.3 完整编辑器 CI

命令：

```text
node tools/test-editor.mjs *> gate-p0r3-final.log
```

结果：

```text
# tests 844
# pass 820
# fail 20
# todo 4
GATE_EXIT=1
```

- 20 个失败与 P0-R2 基线完全相同：`gate-p0r2c-failures.txt` 与 `gate-p0r3-final-failures.txt` 经 `Compare-Object` 比较无差异。
- 失败集中在既有 archive / v0.5 迁移 / 浏览器写回 / 空间 / 工作区存储等文件，均为本轮之前已存在的基线失败，不是 P0-R3 引入。
- 4 个 todo 与基线相同。
- 日志：
  - `sw/gate-p0r3-final.log`（UTF-16 原始输出）
  - `sw/gate-p0r3-final.utf8.log`
  - `sw/gate-p0r3-final-failures.txt`

### 6.4 未执行测试及原因

- 未跑 GUI 浏览器点击测试：P0-R3 未改 UI、浏览器代码或交互，只改了 Workspace 事务校验；R3 未要求浏览器验证。
- 未重跑 MCP `tools/project-client` 契约测试：本轮未改 MCP 参数或描述。
- 未重跑牛顿两份 `.mlproj` 的读取/诊断/导出：本轮未改数据模型、诊断规则、导入导出代码；夹具和案例数据未改。
- 未跑 `performance.test.mjs`：`tools/test-editor.mjs` 按项目门禁设计排除性能测试；本轮改动不涉及性能路径。
- 未跑 Python 后端测试：本轮未修改 Python 代码或打包脚本。

## 7. 已知边界与未完成事项

1. **`view.setting` 是全量配置**：当前命令集中没有 `relation-display.update` 这样的局部操作。因此“先移动节点、再只改 relationDisplay.layerId”无法在不携带完整 authoredDisplay 的情况下表达；本实现支持的是“先 setting 完整配置（含新 relation layer），再在同一批次 move 全部端点”，也就是 R3 要求的“中间态非法、最终态合法”形式。若后续需要任意操作顺序，应新增显式的局部关系层更新命令，而不是放宽本校验；本轮未新增命令。
2. **没有把 prepared workspace 对象直接交给 commit**：历史层在 commit 时重新执行同一 `prepareVersionedWorkspaceBatch()`，并比较 `changes` 与 preview 完全一致，同时检查 revision/requestId。语义一致，但不是“同一个对象”。这是现有 history API 的结构，本轮没有为复用对象而改写事务引擎。
3. **未处理基线失败**：20 个失败为 P0-R2 之前既有问题（archive 元数据/限额、旧版样式、部分 v0.5 浏览/工作区测试等），本轮未修，也未降低断言；完整 CI 仍是 exit 1。
4. **未提交**：本报告写完后将新增 commit；不合并、不建新分支。

## 8. 修改文件

1. `sw/packages/view-engine/src/node-display-move.ts`
2. `sw/packages/view-engine/src/node-display-batch-move.ts`
3. `sw/packages/view-engine/src/index.ts`
4. `sw/packages/workspace-commands/src/index.ts`
5. `sw/tests/runtime/node-display-move.test.mjs`
6. `sw/tests/runtime/workspace-atomic-view-edit.test.mjs`（新增）

未修改：`versioned-batch.ts`、`registry.ts`、`workspace-history.ts`、MCP/UI/案例数据。
