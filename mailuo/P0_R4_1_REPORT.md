# P0-R4.1：保持 view.edit 联合移动与 authoredDisplay 操作顺序一致

- 分支：`p0/cross-layer-navigation`
- 基准提交：`12cc1550744e2423f163e5f1dc948c821028a8f2`
- 工作树：`D:\Grad\mailuo\_work\p0-cross-layer-nav-20261209\branch-p0\mailuo`
- 状态：实现与验证完成；实现提交 `320ea0b2ea04de78a55d79321da218cc9d96e6d1`，本报告 SHA 就地更新见后续文档提交
- 范围：只改 `view-engine` 的操作顺序校验、`workspace-commands` 的 `view.edit` 预览入口及对应测试；未改 planner、关系模型、R3 原子事务设计、UI、MCP、案例数据。

## 1. 结论

R4 的“一次联合规划”本身保留。R4.1 修复的是联合规划所依据的“第一个 move 前状态”与最终提交所执行的“原始操作顺序”之间的不一致：

- 旧实现允许 `view.setting`、`node-displays.position`、`layer.depth.set`、`layer.space.set`、`layer.move`、`layer.remove`、`AuthoredDisplayAddition` 出现在第一个 move 之后；
- 联合计划基于第一个 move 前的 authoredDisplay 计算，但提交仍按原顺序执行这些操作，于是 preview 描述的最终状态可能不是 commit 实际产生的状态；
- 现在在 preview 规划和 commit 执行之前统一拒绝这种顺序，返回 `blocked` 或抛出明确错误，不产生成功预览，也不产生部分提交。

`position.set`、`position.remove` 以及不修改 authoredDisplay 的普通 `view.setting` 不受限制；所有允许的操作仍按 `op.operations` 原始顺序执行。

## 2. 修改前的调用关系

```text
prepareWorkspaceOperations()  workspace-commands/src/index.ts
→ 对每个 view.edit:
    viewEditMoveSources(op.operations)          收集 move
    planNodeDisplayMoves(authoredViewBeforeFirstMove(target.view, op.operations), after, moves)
      → 以第一个 move 之前的状态为基准，一次规划全部 move
    executeViewBatch(target, op.operations, after, {deferRelationLayerMismatch:true})
      → ViewEditor.transact(ops, after)
        → 按原顺序循环 ops
        → 遇到 move 时一次性应用联合 move 集合
        → 遇到 move 后的 view.setting / node-displays.position / layer.* 时继续执行
        → 每个 move 后做 introducedAuthoredDisplayIssues() 校验
```

问题：计划基于“第一个 move 前”的 authoredDisplay，而提交会在 move 之后执行 authoredDisplay 修改。preview 的最终视图与 commit 的最终视图可能不同；move 后的 `view.setting` 还可以修复关系跨层，使 defer 机制覆盖本应被顺序规则拒绝的批次。

修改前没有任何函数检查“authoredDisplay 修改必须位于第一个 move 之前”。

## 3. 修改后的调用关系

### 3.1 view-engine 的共享分类与校验

`packages/view-engine/src/index.ts` 新增并导出：

```ts
export function isViewMoveOperation(op:ViewOp):op is NodeDisplayMoveOp|NodeDisplayBatchMoveOp
export function modifiesAuthoredDisplay(op:ViewOp):boolean
export function assertViewEditOperationOrder(operations:readonly ViewOp[]):void
```

`modifiesAuthoredDisplay()` 识别：

- `view.setting` 且 `key === AUTHORED_DISPLAY_KEY`；
- `node-displays.position`；
- `layer.depth.set`；
- `layer.space.set`；
- `layer.move`；
- `layer.remove`；
- `AuthoredDisplayAddition`。

`assertViewEditOperationOrder()` 记录第一个 move 的下标；之后遇到上述任一操作即抛出：

```text
view.edit operation <type> at index <index> modifies authoredDisplay and cannot follow the first move at index <firstMove>
```

移动操作本身不计入被拒绝的操作。

### 3.2 ViewEditor 最终事务

```text
ViewEditor.transact(ops, after)
→ assertViewEditOperationOrder(ops)      // 在任何副本、任何写入之前
→ 按原顺序执行 ops
→ 遇到 move 时一次性应用联合 move 集合
→ introducedAuthoredDisplayIssues() 最终校验
```

顺序错误时直接抛出，不返回新 revision，不写 history，不产生最终状态。

### 3.3 Workspace 事务预览

```text
prepareWorkspaceOperations()
→ 每个 view.edit:
    try assertViewEditOperationOrder(op.operations)
    catch:
      preview → return {workspace: structuredClone(input), changes: [],
                          movePreviews: [], viewEditPreviews: [], blocked: true}
      commit  → throw
    viewEditMoveSources()
    planNodeDisplayMoves(authoredViewBeforeFirstMove(...), after, moves)
    executeViewBatch(...,{deferRelationLayerMismatch:true})
```

- 顺序拒绝发生在 `planNodeDisplayMoves()` 和 `executeViewBatch()` 之前；
- preview 不会返回 `canCommit=true` 的联合预览；
- commit 不会被部分执行；
- 不同 `viewId`、不同 `view.edit` 仍各自独立规划，不合并；
- `deferRelationLayerMismatch` 仍只在当前 `view.edit` 含 move 时启用，且只暂缓 `relation-display-layer-mismatch`。

## 4. 操作顺序约束的实际执行证据

| 测试 | 场景 | preview | commit |
|---|---|---|---|
| T-R4-09 | `node-display.move` 后 `view.setting(authoredDisplay)` | `blocked:true`、`viewEditPreviews` 为空、`workspace` 等于输入 | 直接 `ViewEditor.transact()` 与 workspace commit 均抛出 order 错误，视图不变 |
| T-R4-10 | 两个 move 之间插入 `node-displays.position`（同一节点） | 拒绝 | 拒绝 |
| T-R4-11 | 两个 move 之间插入 `layer.move` | 拒绝 | 拒绝 |
| T-R4-12 | `view.setting` 在所有 move 之前 | 通过，计划基于 setting 后的状态 | 通过，最终 authoredDisplay 与 preview 一致 |
| T-R4-13 | 所有 move 之后执行普通 `position.set` | 通过 | 通过，位置与 move 结果正确 |
| T-R4-14 | move 后的 `view.setting` 本来能修复 `relation-display-layer-mismatch` | 仍拒绝 | 仍拒绝，defer 不能绕过顺序规则 |

T-R4-09 的完整错误文本示例：

```text
view.edit operation view.setting at index 1 modifies authoredDisplay and cannot follow the first move at index 0
```

## 5. preview 与 commit 的最终 authoredDisplay 对照

T-R4-12 使用同一 `view.edit`：

1. `view.setting` 写入包含新图层 `layer:four` 的完整 authoredDisplay；
2. `node:a:letters` 移到 `layer:third`；
3. `node:b:letters` 移到 `layer:third`。

测试同时断言：

```js
normalizedAuthoredDisplay({authoredDisplay: result.workspace.views[0].authoredDisplay})
  === normalizedAuthoredDisplay({authoredDisplay: expected})
normalizedAuthoredDisplay(committed.views[0])
  === normalizedAuthoredDisplay({authoredDisplay: expected})
```

即 preview 返回的最终 view、commit 后的最终 view、由原配置按操作顺序推演的 expected 三者一致。`expected` 包含 `layer:four`，两个节点均为 `layer:third`、`fixed:true`，关系与 transition 未被改写。

T-R4-05 补充了正式 commit，并比较 preview `viewEditPreviews[0]` 与 commit 后的节点图层、关系层、branch 层；T-R4-07 比较完整规范化 authoredDisplay（排序 layers/nodeDisplays/relationDisplays/transitions 及 branches），不再只比较图层映射与节点位置。

## 6. 新增与补强测试

新增：

- `T-R4-09 a view.setting that changes authoredDisplay after a move is rejected by preview and commit`
- `T-R4-10 node-displays.position between two moves is rejected even for the same node`
- `T-R4-11 layer.move between two moves is rejected by preview and commit`
- `T-R4-12 a view.setting before every move is applied in order by preview and commit`
- `T-R4-13 a plain position.set after all moves is allowed`
- `T-R4-14 a post-move view.setting cannot repair a relation mismatch and bypass the order rule`

补强：

- `T-R4-05`：增加正式 commit 与 preview/commit 最终结构对照；
- `T-R4-07`：改为完整规范化 authoredDisplay 比较；
- `T-R4-08`：增加 WorkspaceHistory 的 revision/undo/redo 不变断言。

调整：

- `T-ATOMIC-05` 的拒绝正则由 `/relation-display-layer-mismatch/` 改为 `/relation-display-layer-mismatch|cannot follow the first move/`。原因：move 之后的 setting 现在先被顺序规则拒绝；测试仍然要求拒绝且 session/workspace 不变，没有降低断言。

保留：`T-MOVE-01..08`、`T-ATOMIC-01..10`、`T-DUP-01..05`、`T-DIR-01..06`、`T-R4-01..08` 全部保留。

## 7. 验证结果

### 7.1 构建

```text
node node_modules/typescript/bin/tsc -p tsconfig.build.json          → 0
node node_modules/typescript/bin/tsc -p apps/web-react/tsconfig.json --noEmit → 0
node node_modules/vite/bin/vite.js build apps/web-react             → 0（12.11s）
```

日志：`sw/r41-build.log`、`sw/r41-web-tsc.log`、`sw/r41-vite.log`。

### 7.2 专项测试

| 套件 | 结果 | 日志 |
|---|---|---|
| `workspace-view-edit-joint-preview.test.mjs` | 14 tests / 14 pass / 0 fail / 0 todo | `sw/r41-tests.log` |
| `workspace-atomic-view-edit.test.mjs` | 11 / 11 pass | `sw/r41-workspace-atomic-view-edit.log` |
| `node-display-move.test.mjs` | 23 tests / 20 pass / 0 fail / 3 todo | `sw/r41-node-display-move.log` |
| `clipboard-cut.test.mjs` | 20 / 20 pass | `sw/r41-clipboard-cut.log` |
| `authored-layer-navigation.test.mjs` | 18 / 18 pass | `sw/r41-authored-layer-navigation.log` |
| `authored-reading-routes.test.mjs` | 8 / 8 pass | `sw/r41-authored-reading-routes.log` |
| authored-display 相关 | 4 / 4 pass | `sw/r41-authored-display.log` |

### 7.3 完整编辑器门禁

```text
node tools/test-editor.mjs
→ tests 858 / pass 834 / fail 20 / todo 4 / cancelled 0 / skipped 0
→ exit 1
```

日志：`sw/gate-p0r41-final3.log`（UTF-16；最终一次门禁）。R4 基线：`sw/gate-p0r4-final2.log`（852 tests / 828 pass / 20 fail / 4 todo）。

对 `^not ok ` 行做 `Compare-Object`：`base=20 new=20 diff=0`，20 个失败逐项相同，没有新增失败，也没有因本任务修复而消失的失败。

20 个基线失败（全部在 R4 已存在）：

```text
tests\runtime\archive-entry-metadata.test.mjs
tests\runtime\archive-limits.test.mjs
tests\runtime\authored-node-styles-v2.test.mjs
tests\runtime\citation-persistence-v2.test.mjs
a serialized copy history from before style previews can still be undone and redone
new display, relation display and branch IDs cannot adopt stale style references
tests\runtime\core.test.mjs
move evidence lists the relation sources once and separately identifies each citation and its status
tests\runtime\named-snapshot-cli.test.mjs
tests\runtime\project-writeback-browser.test.mjs
opaque references to a removed display or branch block with no partial changes
a project file can preview, save a copy, reopen and undo the same reconnection
tests\runtime\spatial.test.mjs
tests\runtime\v05_completion.test.mjs
tests\runtime\workspace-context-commands.test.mjs
tests\runtime\workspace-edit-v2.test.mjs
tests\runtime\workspace-exchange-cli.test.mjs
tests\runtime\workspace-pack.test.mjs
tests\runtime\workspace-store.test.mjs
tests\runtime\workspace-write-gate.test.mjs
```

这些不是 P0-R4.1 引入的失败。完整门禁未全绿，不能表述为“完整门禁通过”。

## 8. 未处理事项与限制

1. 完整门禁仍有 20 个既有失败（见 §7.3），本轮没有修改这些模块；它们属于环境/归档 fixture、copy/style 历史等既有问题。
2. 本轮没有新增 UI 或 MCP 测试，因为 UI/MCP 未修改。
3. `view.setting` 仍是一次性完整 authoredDisplay 替换；因此“先移动、再用 setting 修复关系层”的批次现在被顺序规则明确拒绝，而不是自动重排。这是 R4.1 设计约束，不是遗漏。
4. 没有创建新分支、没有合并、没有改写关系身份/参与者/来源。
5. 实现提交 `320ea0b2ea04de78a55d79321da218cc9d96e6d1`；本节 SHA 与该提交一致。

## 9. 修改文件与提交

```text
mailuo/sw/packages/view-engine/src/index.ts                         +24
mailuo/sw/packages/workspace-commands/src/index.ts                  +7 -1
mailuo/sw/tests/runtime/workspace-atomic-view-edit.test.mjs         +3 -1
mailuo/sw/tests/runtime/workspace-view-edit-joint-preview.test.mjs  +167 -1
```

`git diff --check`：通过（exit 0）。

实现提交：`320ea0b2ea04de78a55d79321da218cc9d96e6d1`（`P0-R4.1: enforce authoredDisplay operation order around joint moves`）
