# P0-R4：移动预览联合规划与预览结果准确性

- 分支：`p0/cross-layer-navigation`
- 基准提交：`ac15a4aa191a4499ccf36e192e6cffb69cc08450`
- 工作树：`D:\Grad\mailuo\_work\p0-cross-layer-nav-20261209\branch-p0\mailuo`
- 状态：实现与验证完成，已提交到本分支（提交信息见 §11）
- 范围：只改 Workspace 的 `view.edit` 移动预览规划，以及 `ViewEditor.transact()` 的联合移动应用；未改 UI、MCP、案例数据、关系身份/参与者/来源，未改 P0-R3 的原子事务设计。

## 1. 结论

旧实现有三处不一致，均在同一批次出现两个及以上移动操作时暴露：

1. `prepareWorkspaceOperations()` 对 `view.edit` 中的每个 move 单独调用 `previewNodeDisplayMove()` / `previewNodeDisplayBatchMove()`，预览基于批次前视图，且只在 `node-displays.move` 上获得批量判断；
2. 预览通过后，`executeViewBatch()` 仍按原顺序逐项执行，`ViewEditor.transact()` 也逐个应用 move，任何中间态（临时重复显示、临时关系跨层）都可能否决一个本来合法的最终状态；
3. 旧代码在预览成功后用 `{...preview, canCommit:true, conflicts:[], conflictIds:[]}` 清空冲突，使 `movePreviews` 不再反映最终状态。

本次改为：**每个 `view.edit` 只调用一次 `planNodeDisplayMoves()`，对该 `view.edit` 内全部 `node-display.move` 与 `node-displays.move` 的完整集合生成一个联合计划**；`ViewEditor.transact()` 在第一个 move 处一次性应用同一集合，其他操作仍按原顺序执行，最终仍由 `introducedAuthoredDisplayIssues()` 校验。预览中的 `workspace` 不再被写回，冲突不再被清空，`canCommit` 不再被手工覆盖。

## 2. 修改前：`view.edit` 内移动组合与预览结果

调查函数：`prepareWorkspaceOperations()`、`previewNodeDisplayMove()`、`previewNodeDisplayBatchMove()`、`planNodeDisplayMoves()`、`executeViewBatch()`。

```text
prepareWorkspaceOperations()                         workspace-commands/src/index.ts:717
→ 遍历每个 view.edit:
    hasMoves = 任一 edit.type 为 node-display.move / node-displays.move
    for each edit:
      node-display.move  → previewNodeDisplayMove(target.view, after, edit)
      node-displays.move → previewNodeDisplayBatchMove(target.view, after, edit)
    if 任一单操作预览存在非关系归属冲突 → blocked/throw
    executeViewBatch(target, op.operations, after)
      → ViewEditor.transact()
        → 每个 move 依次 applyNodeDisplayMove() / applyNodeDisplayBatchMove()
        → 每个 move 后执行 introducedAuthoredDisplayIssues()
    if hasMoves: 把全部 movePreviews 改为 canCommit:true / conflicts:[] / conflictIds:[]
```

组合矩阵（旧）：

| # | 同一 `view.edit` 内的操作 | 旧预览 | 旧提交 |
|---|---|---|---|
| 1 | 1 个 `node-display.move` | 单节点预览 | 单节点应用 |
| 2 | 2 个 `node-display.move` | 各自对批次前视图预览，逐项执行 | 逐项应用；第一个中间态可阻断 |
| 3 | 1 个 `node-displays.move` | 批量预览，逐项执行 | 逐项应用；第一个中间态可阻断 |
| 4 | 1 个 `node-display.move` + 1 个 `node-displays.move` | 前者单节点、后者批量，分开判断 | 逐项应用；无联合判断 |
| 5 | 2 个 `node-displays.move` | 两个批量预览分开 | 逐项应用；无联合判断 |
| 6 | `view.setting` + move（setting 在前） | setting 先执行到模拟视图，再逐项 move | 执行 setting 后逐项 move；P0-R3 用 defer 只暂缓关系归属冲突 |
| 7 | move + `view.setting`（setting 在后） | move 对批次前视图预览 | move 先执行，setting 后执行；预览看不到最终设置 |
| 8 | 多个 `view.edit` | 每个 `view.edit` 各自预览 | 每个 `view.edit` 各自执行 |
| 9 | 不同 `viewId` 的 move | 独立 view editor，互不合并 | 独立 view editor |
| 10 | 无 move 的 `view.edit` | 无 move preview | 正常执行 |

旧行为的关键问题：第 2、3、4、5 种的中间态可能阻断合法最终状态；`canCommit` 清空循环使 preview 与最终状态脱节。

## 3. 修改后：联合规划的调用关系

### 3.1 Workspace 预览

```text
prepareWorkspaceOperations()                                 workspace-commands/src/index.ts:803
→ view.edit:
    moveSources = viewEditMoveSources(op.operations)
      // 保留每个 move 的原始 operationIndex；node-displays.move 的 items 展开
    if moveSources.length:
      base = authoredViewBeforeFirstMove(target.view, op.operations)
        // 只应用第一个 move 之前的 authoredDisplay view.setting
      plan = planNodeDisplayMoves(base, after, moveSources.map(s => s.op))
      movePreviews.push(...plan.previews)
      viewEditPreviews.push(workspaceViewEditPreview(op.viewId, moveSources, plan))
      if !plan.canCommit:
        preview → {blocked:true, workspace:原输入, changes:[], movePreviews, viewEditPreviews}
        commit → throw `view.edit has unresolved conflicts: ...`
    executeViewBatch(target, op.operations, after, viewOptions)
      // 仅当本批次含 move 时带 deferRelationLayerMismatch:true
      // 最终仍由 ViewEditor.transact() 的 introducedAuthoredDisplayIssues() 校验
```

`workspaceViewEditPreview()` 生成：

- `viewId`；
- `operations[]`：每个原始 move 操作的 `operationIndex`、`type`、`nodeDisplayIds`、`nodes[]`（`beforeLayerId` / `afterLayerId`）；
- `nodeDisplayIds`：本 `view.edit` 全部参与移动的显示；
- `relations[]`：每个受影响 relationDisplay 一条汇总；
- `transitions[]`：受影响 transition；
- `conflicts[]`：联合计划的完整冲突；
- `canCommit`：`plan.canCommit`，不再手工覆盖。

### 3.2 `ViewEditor.transact()`

```text
transact(ops):
  moveOps = ops 中全部 node-display.move + node-displays.move 的 item 展开
  movesApplied = false
  for op in ops:
    position / setting / style 等按原顺序执行
    第一个 move:
      next[AUTHORED_DISPLAY_KEY] = applyNodeDisplayMoves(next, graph, moveOps, undefined, moveOptions)
      movesApplied = true
    后续 move: 只记录 ids（图形已由联合计划应用）
  最后: introducedAuthoredDisplayIssues() 校验完整最终状态
```

`applyNodeDisplayMoves()` 内部仍调用唯一的 `planNodeDisplayMoves()`；单移动入口 `applyNodeDisplayMove()` 保留，避免破坏既有调用方与变异测试。

### 3.3 `view.edit` 组合的联合预览结果

| # | 同一 `view.edit` 内的操作 | `viewEditPreviews` | 结果 | 覆盖 |
|---|---|---|---|---|
| 1 | 1 个 `node-display.move` | 1 条，1 个 operation | 与旧单节点预览等价，`canCommit` 来自完整计划 | T-MOVE 系列 |
| 2 | 2 个 `node-display.move` | 1 条，2 个 operation，按原始 index | 临时重复不再阻断，最终状态合法则通过 | T-R4-01 |
| 3 | 1 个 `node-displays.move` | 1 条，1 个 operation，展开 items | 与单移动相同 | T-MOVE 批量用例 |
| 4 | `node-display.move` + `node-displays.move` | 1 条，2 个 operation | 两种命令统一为 `NodeDisplayMoveOp[]` 后一次规划 | T-R4-02 |
| 5 | 2 个 `node-displays.move` | 1 条，2 个 operation | 同上；不逐批判断 | 代码路径 |
| 6 | `view.setting`（前）+ move | 1 条 | 计划基座包含该 setting，最终层正确 | T-R4-05、T-ATOMIC-04 |
| 7 | move + `view.setting`（后） | 1 条 | 计划基座在第一个 move，后续 setting 由最终诊断校验；可能保守拒绝合法修复（§7.1） | 未新增测试 |
| 8 | 两个连续 `view.edit` | 2 条，各自独立 | 前一条不被后一条改写 | T-R4-06 |
| 9 | 不同 `viewId` 的 move | 每个 view 各自 1 条 | 不合并 | 代码路径 |
| 10 | 无 move 的 `view.edit` | 0 条 | 保持原流程 | 既有用例 |

同一关系只出现一次：`plan.relations` 每个 relationDisplay 一条，`conflicts` 中 `relation-display-layer-mismatch` 每个 display 一条；节点 preview 只携带该节点涉及的分支信息。

## 4. 修改清单

### 4.1 `packages/view-engine/src/node-display-move-contract.ts`

新增 `NodeDisplayMoveRelationSummary`：

```ts
export interface NodeDisplayMoveRelationSummary {
  displayId:string;
  relationId:string;
  relationTypeId:string;
  relationLabel:string;
  affectedNodeDisplayIds:string[];
  affectedBranchIds:string[];
  beforeLayerIds:string[];
  afterLayerIds:string[];
}
```

### 4.2 `packages/view-engine/src/node-display-move-plan.ts`

- `NodeDisplayMovePlan` 增加 `relations: NodeDisplayMoveRelationSummary[]`。
- 计划结束时把 `relationEffects` 映射为每个 display 一条 summary。
- 关系冲突仍由 `relationEffects` 的每个 display 生成一次；`affectedBranchIds` 只记录本次移动涉及的分支（`movedBranches.map(branch=>branch.id)`），未移动分支通过 `affectedNodeDisplayIds` 与 relationDisplay 查询，不标为受影响分支。

### 4.3 `packages/view-engine/src/node-display-move.ts`

- `applyNodeDisplayMoves(view, graph, ops, policy?, options?)` 一次计划后写回 `plan.config`。
- `applyNodeDisplayMove()` 保留原 `item.id === op.id` 选择表达式，供既有单移动调用和变异测试。

### 4.4 `packages/view-engine/src/index.ts`

- `transact()` 收集全部 move，遇到第一个 move 时一次 `applyNodeDisplayMoves()`；后续 move 只记录 ids。
- 导出 `./node-display-move-plan.js` 与 `NodeDisplayMoveRelationSummary`。
- 保留 `deferRelationLayerMismatch` 语义；最终 `introducedAuthoredDisplayIssues()` 未被关闭。

### 4.5 `packages/workspace-commands/src/index.ts`

- 新增 `WorkspaceViewEditMoveNode`、`WorkspaceViewEditMoveOperation`、`WorkspaceViewEditPreview`。
- `PreparedWorkspace` 增加 `viewEditPreviews?: WorkspaceViewEditPreview[]`。
- `viewEditMoveSources()`：展开两种 move，保留原始 `operationIndex`。
- `authoredViewBeforeFirstMove()`：只应用第一个 move 之前的 `view.setting` authoredDisplay，作为计划基座，与 `ViewEditor.transact()` 在第一个 move 时的状态一致。
- `workspaceViewEditPreview()`：按 `operationIndex` 分组，节点层变化按 `preview.operation.id` 稳定查找（不依赖计划数组顺序）。
- 删除逐 op 预览、`canCommit:true`/`conflicts:[]`/`conflictIds:[]` 清空循环。
- 失败时预览返回原输入 `workspace`，不写回；不把不同 `viewId` 的移动合并规划。

### 4.6 `packages/workspace-commands/src/versioned-batch.ts`

`PreparedWorkspace` 的适配层增加 `viewEditPreviews?` 透传，历史/版本化批次不会丢失联合预览。

### 4.7 新测试

`sw/tests/runtime/workspace-view-edit-joint-preview.test.mjs`：T-R4-01 至 T-R4-08。

## 5. 修改前后行为对照（按函数）

| 函数 | 修改前 | 修改后 |
|---|---|---|
| `prepareWorkspaceOperations()` | 每个 move 单独预览；只对 `node-displays.move` 批量；成功后清空冲突 | 每个 `view.edit` 一次联合计划；`viewEditPreviews` 完整；不清空 |
| `previewNodeDisplayMove()` | 单节点、基于批次前视图 | 保留，作为兼容入口；联合预览不再据此判断整批 |
| `previewNodeDisplayBatchMove()` | 仅 `node-displays.move` 的批量 | 保留，作为兼容入口；联合预览不再据此判断整批 |
| `planNodeDisplayMoves()` | 返回 previews/conflicts，无关系汇总 | 增加 `relations` 汇总；冲突仍每个 display 一次 |
| `executeViewBatch()` | 逐项执行 move | 仍逐项执行，但 `ViewEditor.transact()` 联合应用 |
| `ViewEditor.transact()` | 每个 move 调一次 apply 并做中间诊断 | 第一个 move 一次应用全部，最终诊断一次 |
| `PreparedWorkspace` | `movePreviews`，可被清空 | 增加 `viewEditPreviews`；`movePreviews` 保留真实冲突 |

## 6. 关系冲突唯一性

- 一个 `relationDisplay` 只产生一条 `relation-display-layer-mismatch` 冲突，`id` 为 `relation-display-layer-mismatch:<displayId>`。
- 冲突字段：
  - `displayId` / `relationId`：唯一归属；
  - `affectedNodeDisplayIds`：该 relationDisplay 的全部参与者显示（用于定位）；
  - `affectedBranchIds`：本次实际移动的分支 ID；
  - `beforeLayerIds` / `afterLayerIds`：完整最终状态的前后图层集合。
- 节点 preview 的 `relations[]` 只描述该节点涉及的分支，不再复制整条关系冲突对象；需要稳定引用时使用冲突 `id`。
- T-R4-04 断言：只移动一个分支与同时移动两个分支时，均只有一条 relation 冲突，且同时移动时 `affectedNodeDisplayIds` 含两个节点、`affectedBranchIds` 为 `author/recipient/sender`。

## 7. 预览与提交对照

| 测试 | 场景 | 预览 | 提交 |
|---|---|---|---|
| T-R4-01 | 两个单移动，第一个中间态临时重复 | 通过，`canCommit:true`，operations index 0/1 | 通过，最终无重复，身份与位置正确 |
| T-R4-02 | 单移动 + 批量移动 | 通过，两个 operation 类型正确，节点 ID 顺序稳定 | 通过 |
| T-R4-03 | 两个单独合法、组合后重复 | `blocked:true`，`canCommit:false`，duplicate 冲突 | 拒绝，workspace 不变 |
| T-R4-04 | 一个/两个分支移动导致关系跨层 | 一条 relation 冲突 | 拒绝 |
| T-R4-05 | setting 在前，最终合法 | 通过，`afterLayerId` 为最终层，旧冲突未被保留 | 通过 |
| T-R4-06 | 两个连续 `view.edit` | 前一个 preview 不被后一个改写 | 两个批次独立 |
| T-R4-07 | 反转两个移动顺序 | 合法性与最终结构相同 | 相同 |
| T-R4-08 | 最终非法 | `blocked:true`，relation 冲突 | 拒绝，workspace 不变 |

预览不写回：T-R4-03/08 断言输入 `workspace` 深相等；T-ATOMIC 系列断言 preview 不写 session。

### 7.1 已知限制（未在本轮修复）

`view.setting` 是整份 `authoredDisplay` 的替换，不是增量命令。当前联合计划的基座是**第一个 move 之前的状态**：

- setting 在 move 之前（T-R4-05、T-ATOMIC-04）：计划看到最终 setting，正确；
- move 在 setting 之前、由后续 setting 把关系层改为最终合法：联合计划在第一个 move 处看到的是旧关系层，可能**保守拒绝**；不会静默接受非法状态。该组合不在 T-R4 验收用例内，已记录为后续能力项，未通过放宽校验或清空冲突绕过。

## 8. 验证

### 8.1 构建

| 命令 | 结果 |
|---|---|
| `& $node node_modules/typescript/bin/tsc -p tsconfig.build.json` | exit 0 |
| `& $node node_modules/typescript/bin/tsc -p apps/web-react/tsconfig.json --noEmit` | exit 0 |
| `& $node node_modules/vite/bin/vite.js build apps/web-react` | exit 0，built in 12.37s |

### 8.2 专项测试

```text
node --test tests/runtime/node-display-move.test.mjs \
  tests/runtime/clipboard-cut.test.mjs \
  tests/runtime/workspace-atomic-view-edit.test.mjs \
  tests/runtime/authored-layer-navigation.test.mjs \
  tests/runtime/authored-reading-routes.test.mjs \
  tests/runtime/authored-display.test.mjs \
  tests/runtime/cross-layer-relation-candidates.test.mjs \
  tests/runtime/workspace-view-edit-joint-preview.test.mjs
```

结果：tests 99 / pass 96 / fail 0 / todo 3。

保留测试：

- `node-display-move`：T-MOVE-01 至 T-MOVE-08，20 pass / 3 todo；
- `workspace-atomic-view-edit`：T-ATOMIC-01 至 T-ATOMIC-10，11 pass；
- `authored-layer-navigation`：T-DUP-01 至 T-DUP-05、T-DIR-01 至 T-DIR-06，18 pass；
- `authored-reading-routes`：8 pass；
- `authored-display`：4 pass；
- `cross-layer-relation-candidates`：7 pass；
- `clipboard-cut`：20 pass。

新增：`workspace-view-edit-joint-preview` 8 pass。

### 8.3 完整编辑器门禁

```text
& $node tools/test-editor.mjs *> gate-p0r4-final2.log
```

结果：tests 852 / pass 828 / fail 20 / todo 4 / cancelled 0 / skipped 0，exit 1（20 个失败与基线相同）。

基线 `sw/gate-p0r3-final.log`：tests 844 / pass 820 / fail 20 / todo 4。

失败集合对比（按“测试文件 / 子测试名”逐项 `Compare-Object`）：`base=20 new=20`，无新增项、无消失项。新增 8 个 T-R4 测试全部通过（852 = 844 + 8；828 = 820 + 8）。

20 个失败均为基线已有，主要是：

- `archive-entry-metadata.test.mjs`、`archive-limits.test.mjs`：缺少 `MAILUO_ARCHIVE_*` 环境变量；
- `authored-node-styles-v2.test.mjs`、`core.test.mjs`：`shard checksum mismatch`（fixture/环境）；
- `copy-existing-target-styles.test.mjs` 两条：既有样式目标用例；
- `citation-persistence-v2`、`named-snapshot-cli`、`project-writeback-browser`、`spatial`、`v05_completion`、`workspace-context-commands`、`workspace-edit-v2`、`workspace-exchange-cli`、`workspace-pack`、`workspace-store`、`workspace-write-gate` 等既有失败。

原始日志：`sw/gate-p0r4-final2.log`；基线日志：`sw/gate-p0r3-final.log`。失败的逐条名称可用 `# Subtest:` + `not ok` 提取；本次未把 20 个基线失败描述为本轮新失败。

## 9. 预览状态是否被后续操作覆盖

- `viewEditPreviews` 在每次 `view.edit` 分支新建并 push；`workspaceViewEditPreview()` 返回新对象，未共享可变引用。
- T-R4-06：分别单独预览第一个 `view.edit`，与两个 `view.edit` 一起预览，`viewEditPreviews[0]` 深相等；第二个 `view.edit` 的 preview 只包含自己的 `node:b:letters`。
- 未再出现旧实现的“成功后循环改写 `movePreviews`”。

## 10. 未处理事项

1. §7.1 的 setting-after-move 保守拒绝，未新增测试，未修改语义。
2. 完整门禁中的 20 个失败为 P0-R1 基线即存在的环境/数据类失败（archive 环境变量、checksum fixture、copy styles），本轮未修复。
3. 未跑浏览器 GUI；本轮无 UI 改动。
4. 未改 MCP；`workspace-commands` 新增 `viewEditPreviews` 只影响 Workspace API 调用方，MCP 参数面未变。
5. 未合并分支。

## 11. 提交

- 分支：`p0/cross-layer-navigation`
- 基准：`ac15a4a`
- 提交信息：`P0-R4: plan all view.edit moves once for preview and commit`
- 提交内容：6 个源文件 + 1 个新测试 + 本报告。
- 未创建新分支，未合并；提交哈希见 `git log -1 --oneline`。
