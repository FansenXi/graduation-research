# P0-R4.2.1 报告：联合移动前缀隔离与完整事务校验

- 分支：`p0/cross-layer-navigation`
- R4.2 基线：`83e25954c3b7355593f8aba6d07fe0b9746695e5`
- 本轮实现提交：`dc89be2367abdbdf35f4b1fc912dfad874626388`
- 本轮报告提交：见本文件所在提交
- 基准工作树：`D:\Grad\mailuo\_work\p0-cross-layer-nav-20261209\branch-p0\mailuo`
- 结论：实现与专项验证完成；完整 CI 仍为 **exit 1**，20 个失败与 R4.2 基线名称和失败签名逐项一致，本轮未新增失败。**不得把本报告理解为完整 CI 通过或独立验收通过。**

## 1. 任务与设计裁决

本轮执行 `P0-R4.2.1`，并在方案 A/B 冲突后按设计层裁决采用**方案 B**：

- 不把 `layer.space.set` 注册进共享 `viewCommandRegistry`；
- 不修改 CLI discovery 命令列表或 JSON Schema；
- 不修改 MCP 工具 Schema；
- 不增加隐式解析规则；
- V3 Workspace 测试使用 `view.setting(authoredDisplay)` 覆盖 layer space 元数据；
- 独立 ViewEditor 测试覆盖 `layer.space.set` 原生操作。

## 2. 修改文件

| 文件 | 修改 |
|---|---|
| `mailuo/sw/packages/view-engine/src/index.ts` | 删除公开实例方法 `replayPrefix()`；新增静态隔离 API `ViewEditor.replayPrefixForPlanning()`；`introducedAuthoredStyles()` 最终诊断改为统一受 `diagnose` 控制。 |
| `mailuo/sw/packages/workspace-commands/src/index.ts` | `authoredViewBeforeFirstMove()` 改用静态规划 API，不再创建可泄漏的临时 `ViewEditor`。 |
| `mailuo/sw/tests/runtime/workspace-view-edit-joint-preview.test.mjs` | 强化 T-R4.2.1-01、02A、02B、03；新增 T-R4.2.1-04 完整 ViewOp 分类矩阵。 |

最终 diff：3 个文件，176 行新增、19 行删除。共享 CLI/MCP 契约无改动；`registry.ts` 与 `workspace-cli-discovery.test.mjs` 中不存在 `layer.space.set`。

## 3. 修改前后调用链

### 3.1 修改前

```text
prepareWorkspaceOperations()
  → authoredViewBeforeFirstMove(target, operations)
      → new ViewEditor(target.view)                 // 临时 editor 被调用者持有
      → planningEditor.replayPrefix(prefix, graph, options)
          → this.apply(..., diagnose=false)          // 公开实例方法，可修改任意正式 editor
      → return planningEditor.view                   // 返回内部引用，临时 editor 仍存活
  → planNodeDisplayMoves(replayed, graph, moves)
  → executeViewBatch(target, op.operations, ...)
```

问题：

- 公开实例方法可以对正式 `ViewEditor` 调用，并跳过领域诊断；
- 临时 editor 的 `current/past/future/revision/history` 全量存在；
- 返回的是临时 editor 内部引用，隔离性只靠注释约束。

### 3.2 修改后

```text
prepareWorkspaceOperations()
  → authoredViewBeforeFirstMove(target, operations, graph, options)
      → ViewEditor.replayPrefixForPlanning(target.view, prefix, graph, options)
          → new ViewEditor(view)                     // 仅在静态方法内部创建
          → planning.apply(prefix, graph, options, false)
          → return planning.view                     // getter 深拷贝
  → planNodeDisplayMoves(replayed, graph, moves)     // 联合规划唯一基座
  → executeViewBatch(target, op.operations, after, viewOptions)
      → ViewEditor.transact(ops, graph, options)
          → assertViewEditOperationOrder(ops)        // 正式事务再次校验
          → apply(ops, graph, options, diagnose=true)
```

正式提交仍由 `ViewEditor.transact()` 执行；最终 `introducedAuthoredDisplayIssues()`、depth/space、authoredStyles 诊断均以 `diagnose=true` 运行。

## 4. replayPrefix 安全性

`ViewEditor.replayPrefixForPlanning(view, ops, graph?, options?)`：

1. 在方法内部 `new ViewEditor(view)`，外部无法取得该 editor；
2. 仅在临时 editor 上执行 `apply(..., diagnose=false)`；
3. graph 与 options 原样传入，和正式事务一致；
4. 返回 `planning.view`，`view` getter 返回 `copy(this.current)`，不是内部引用；
5. 不修改调用方 view、正式 editor、revision、past/future/history；
6. 临时 editor 在方法返回后可被回收，不存在可修改正式 editor 的句柄；
7. 全仓搜索 `replayPrefix`，已无旧实例方法调用；当前唯一调用方为 `packages/workspace-commands/src/index.ts:767`。

保留的结构性校验（前缀阶段仍执行）：

- `ViewEditor` 构造与 `validate()` 的 ViewDefinition 结构、位置、ID、authoredDisplay/authoredStyles 基本结构；
- 每个 ViewOp 自身的参数和执行约束；
- `assertViewEditOperationOrder()` 在 Workspace 预览和 `transact()` 中各执行一次。

前缀阶段唯一被延迟的是需要“完整事务最终状态”才能判定的领域诊断，而不是结构校验或操作执行错误。

## 5. 最终诊断统一延迟

`packages/view-engine/src/index.ts` 当前执行时机：

| 诊断/校验 | 前缀 `diagnose=false` | 正式 `transact()` `diagnose=true` |
|---|---|---|
| `validate(next)`（结构、位置、ID、authoredDisplay/stylesheet 基本结构） | 执行 | 执行 |
| ViewOp 自身执行约束 | 执行 | 执行 |
| `assertViewEditOperationOrder(ops)` | Workspace 预览先执行；`transact()` 内再次执行 | 执行 |
| `introducedAuthoredDisplayIssues()` | 跳过 | 执行，失败即拒绝 |
| `inspectAuthoredLayerDepths()` / `inspectAuthoredLayerSpaces()` | 跳过 | 执行，失败即拒绝 |
| `introducedAuthoredStyles()` | 跳过 | 执行，失败即拒绝 |
| `inspectAuthoredStyles()` 结构解析 | 执行 | 执行 |

`introducedAuthoredStyles()` 之前没有 `diagnose` 判断，导致前缀重放提前拒绝“先写临时非法 authoredStyles、后置修复”的事务；本轮已与其他最终领域诊断统一。

## 6. 完整 ViewOp 操作矩阵

以 `packages/view-engine/src/index.ts` 的 `ViewOp` union 和 `apply()` 分支为准；`T-R4.2.1-04` 对分类做运行时断言。

| ViewOp 类型 | 修改状态 | 修改 authoredDisplay | 前缀可执行 | move 后可执行 | 最终诊断/说明 |
|---|---|---:|---:|---:|---|
| `position.set` | `view.positions` | 否 | 是 | 是 | 无领域诊断 |
| `position.remove` | `view.positions` | 否 | 是 | 是 | 无领域诊断 |
| `view.setting` | `view[key]` | 仅 key=`authoredDisplay` | 是 | 仅非 authoredDisplay key | authoredDisplay key：depth/space + introduced；authoredStyles key：introduced styles；其他 key：无 |
| `node-display.move` | authoredDisplay 节点 | 是（移动操作本身） | 规划边界，统一在首个 move 处执行 | 同一联合计划内 | planner + introduced；不得在首个 move 前用单节点预览决定 |
| `node-displays.move` | authoredDisplay 节点 | 是（移动操作本身） | 同上 | 同上 | 同上；与单节点统一转换 |
| `node-displays.position` | authoredDisplay 节点位置 | 是 | 是 | 否 | introduced |
| `layer.depth.set` | layer depth | 是 | 是 | 否 | depth/space + introduced |
| `layer.space.set` | layer scale/origin | 是 | 是 | 否 | depth/space + introduced；**不在共享 CLI/MCP 契约** |
| `node-display.add` | authoredDisplay | 是 | 是 | 否 | introduced |
| `relation-display.add` | authoredDisplay | 是 | 是 | 否 | introduced |
| `layer-transition.add` | authoredDisplay | 是 | 是 | 否 | introduced |
| `layer.move` | layer 顺序 | 是 | 是 | 否 | introduced |
| `layer.remove` | 删除 layer | 是 | 是 | 否 | introduced |

所有修改 authoredDisplay 的非移动操作必须位于第一个 move 之前；违反时 `assertViewEditOperationOrder()` 在 preview 和 commit 都拒绝，且不得返回成功预览。

## 7. V3 Workspace 与 layer.space.set

### 7.1 T-R4.2.1-02A：真实 V3 Workspace 入口

使用 `prepareWorkspaceBatchV3(workspace, operations, {preview:true})`，operations：

1. `view.setting(authoredDisplay)`，在 `layer:first` 写入 `mailuoLayerSpace`（scale=2, originX=10, originY=20）；
2. `layer.depth.set(layer:first, depth=-4)`；
3. `node-display.move(node:c:second → layer:first)`。

断言：preview 不 blocked；`viewEditPreviews[0].canCommit === true`；depth/space/图层/位置正确；正式 commit 与 preview 的完整 workspace 相等；输入不变；History edit 后 workspace 与 commit 相等；undo 回到 base；redo 回到 after。

### 7.2 T-R4.2.1-02B：原生 layer.space.set

使用：

```ts
const planning = ViewEditor.replayPrefixForPlanning(original, prefix, graph, {authoredLayerDepth:'v3'});
const planned = planNodeDisplayMoves(planning, graph, [moveOp]);
assert.equal(planned.canCommit, true);
const editor = new ViewEditor(original);
editor.transact([...prefix, moveOp], graph, {authoredLayerDepth:'v3'});
```

断言：planning base 已包含 space 修改；planner 无冲突且 canCommit；正式 transact 最终状态与完整 replay 的 expected 完全一致；depth/space/位置正确；undo 恢复 original；redo 恢复 expected。

### 7.3 契约边界

`layer.space.set` 是 ViewEditor 内部支持的 ViewOp，但**未注册**到 `packages/workspace-commands/src/registry.ts` 的共享命令表，因此：

- CLI/MCP 不能直接提交该操作；
- `prepareWorkspaceBatchV3()` 的 `parseViewOperations` 会拒绝该操作；
- 本轮未扩大对外 Schema，未增加隐式解析；
- 02A 通过 `view.setting(authoredDisplay)` 覆盖 V3 Workspace 的 space 元数据；
- 02B 通过 ViewEditor 真实执行入口与隔离规划 API 覆盖该原生操作。

## 8. 新增/强化测试

| 测试 | 覆盖 |
|---|---|
| T-R4.2.1-01 | 前缀 authoredStyles 暂时非法、后置修复：preview/commit/editor 均通过，最终样式合法；最终仍非法时 preview/commit/editor 均拒绝。 |
| T-R4.2.1-02A | 真实 `prepareWorkspaceBatchV3()`：space 通过 view.setting，depth 通过 layer.depth.set，随后 move；preview/commit/expected/undo/redo。 |
| T-R4.2.1-02B | `layer.space.set` 原生操作进入 planning base；planner canCommit；transact 与 expected 一致；undo/redo。 |
| T-R4.2.1-03 | 前缀 `layer.depth.set` 在非 V3 options 下真实抛错；preview blocked 且 `viewEditPreviews=[]`；commit 抛错；workspace/editor session/undo/redo 不变；History prepare 拒绝且 session 不变。 |
| T-R4.2.1-04 | 13 种 ViewOp 的 `isViewMoveOperation`、`modifiesAuthoredDisplay`、`assertViewEditOperationOrder` 分类矩阵。 |

结果：

- Joint suite：28 tests / 28 pass（`r421l-joint-b.log`）。
- 指定 runtime suites：133 tests / 130 pass / 0 fail / 3 TODO（`r421m-targeted.log`）。
- core TypeScript build exit 0（`r421g-build.log`）。
- web TypeScript `tsc --noEmit` exit 0（`r421-web-tsc.log`）。
- Vite build 成功，`apps/web-react/dist` 已重建（`r421-web-vite.log`）。

## 9. 16 项事务一致性审计

| # | 场景 | 证据 | 结果 |
|---|---|---|---|
| 1 | 单个 view.edit | T-ATOMIC-01、T-R4-01 | 通过 |
| 2 | 同一 view 连续多个 view.edit | T-R4-06 | 通过 |
| 3 | 不同 viewId 的多个 view.edit | 临时审计 probe：两个 view 各自移动，两个 `viewEditPreviews` 均 canCommit | 通过（无永久回归用例） |
| 4 | 一个 view.edit 内多个单节点移动 | T-R4-01 | 通过 |
| 5 | 单节点与批量移动混合 | T-R4-02 | 通过 |
| 6 | 前缀 authoredDisplay 修改与多个 move 混合 | T-R4.2-06 | 通过 |
| 7 | move 后普通 position.set | T-R4-13 | 通过 |
| 8 | move 后普通 view.setting | 临时审计 probe：`layout` 设置与移动均生效 | 通过（无永久回归用例） |
| 9 | move 后 authoredDisplay 修改 | T-R4-09 | 拒绝 |
| 10 | move 后 authoredStyles 修改 | T-R4.2.1-01 | 允许且最终校验 |
| 11 | 前缀执行失败 | T-R4.2.1-03 | preview/commit 拒绝，无副作用 |
| 12 | 联合 planner 冲突 | T-R4-04、T-R4-08 | 拒绝 |
| 13 | 最终 authoredDisplay 非法 | T-ATOMIC-05、T-R4-08 | 拒绝 |
| 14 | History preview 过期 | T-ATOMIC-09 | 拒绝 |
| 15 | undo/redo | T-ATOMIC-06/07、T-R4.2.1-02A/02B | 通过 |
| 16 | V2/V3 实际入口 | V2 joint 全量；T-R4.2.1-02A | 通过 |

审计 probe（未提交，`sw/r421-audit-probe.mjs`，日志 `sw/r421-audit-probe.log`）实际输出：

```text
T-AUDIT-case08 plain view.setting after move: pass
T-AUDIT-case03 distinct viewIds plan independently: pass
```

## 10. 完整 CI 与 R4.2 基线比较

| 项目 | R4.2 基线 | 本轮最终 |
|---|---|---|
| 日志 | `gate-p0r42-final.log` | `gate-p0r421-final2.log` |
| tests | 852 | 872 |
| pass | 828 | 848 |
| fail | 20 | 20 |
| cancelled / skipped | 0 / 0 | 0 / 0 |
| TODO | 4 | 4 |
| exit | 1 | 1 |

比较方法：

```powershell
Compare-Object (Get-NotOk gate-p0r42-final.log) (Get-NotOk gate-p0r421-final2.log)
```

结果：**20/20 失败名称完全一致，新增 0，消失 0。**

失败原因签名（每个失败块的首个 `error:` / `# ...Error:`，归一化临时路径和耗时）比较：**20/20 相同，差异 0。**

20 个失败均为 R4.2 已存在的基线失败，类别为既有环境/存档证据、校验和/导出、旧格式与 store、复制/样式预览、浏览器服务与 UI 门禁等；本轮未修改这些模块，也未通过放宽断言消除它们。具体名称：

1. `tests\runtime\archive-entry-metadata.test.mjs`
2. `tests\runtime\archive-limits.test.mjs`
3. `tests\runtime\authored-node-styles-v2.test.mjs`
4. `tests\runtime\citation-persistence-v2.test.mjs`
5. `tests\runtime\core.test.mjs`
6. `tests\runtime\named-snapshot-cli.test.mjs`
7. `tests\runtime\project-writeback-browser.test.mjs`
8. `tests\runtime\spatial.test.mjs`
9. `tests\runtime\v05_completion.test.mjs`
10. `tests\runtime\workspace-context-commands.test.mjs`
11. `tests\runtime\workspace-edit-v2.test.mjs`
12. `tests\runtime\workspace-exchange-cli.test.mjs`
13. `tests\runtime\workspace-pack.test.mjs`
14. `tests\runtime\workspace-store.test.mjs`
15. `tests\runtime\workspace-write-gate.test.mjs`
16. `a project file can preview, save a copy, reopen and undo the same reconnection`
17. `a serialized copy history from before style previews can still be undone and redone`
18. `move evidence lists the relation sources once and separately identifies each citation and its status`
19. `new display, relation display and branch IDs cannot adopt stale style references`
20. `opaque references to a removed display or branch block with no partial changes`

完整 CI 结论：**exit 1，848 passed / 20 failed / 4 TODO**。不得称为通过。

## 11. History 与 revision

- T-R4.2.1-02A：`createWorkspaceHistoryApi()` 的 edit → undo → redo；每次 commit 后 workspace 与预期完全相等。
- T-R4.2.1-03：前缀失败时 `prepareHistoryAction` reject；`visibleSession(history)` 前后相同，revision 不变，无部分 history。
- T-ATOMIC-09：revision 变化后 preview 被拒绝。
- T-ATOMIC-08：同一 requestId 只产生一个 history entry。
- `ViewEditor.apply()` 只在全部校验通过后 push `past/current` 与 history；前缀重放使用独立 editor，不会进入正式 History。

## 12. 剩余限制与未完成事项

1. **完整 CI 未通过**：20 个基线失败仍在，exit 1；本轮只证明失败集合与原因签名无变化。
2. **`layer.space.set` 不在共享 CLI/MCP 契约**：按方案 B 不注册；V3 Workspace 用 `view.setting(authoredDisplay)` 覆盖 space，原生操作只在 ViewEditor 测试覆盖。若未来需要 CLI/MCP 直接提交，需要单独设计并修改对外 Schema。
3. **16 项审计中的 #3、#8 只有临时 probe**：未固化为永久 runtime 测试；后续回归可能漏检。
4. **02B 的“preview”是 ViewEditor 规划基座 + `planNodeDisplayMoves` + 完整 replay 对照**：ViewEditor 没有独立 Workspace preview API，02B 不声称覆盖 Workspace preview；Workspace preview 由 02A 覆盖。
5. **`replayPrefixForPlanning` 是公开静态方法**：隔离性已满足，但未来调用方仍可能误用它替代正式事务；当前唯一调用方是 workspace 规划，正式提交仍必须走 `transact()`。
6. **未提交的临时证据**：`r421-*.log`、`r421-probe*.mjs`、`r421-audit-probe.mjs`、`r421-layers.mjs`、`pnpm-lock.yaml` 等未跟踪文件保留在工作树，未纳入提交。
7. 未合并、未创建新分支；等待独立 Review。

## 13. 复现命令

```powershell
# 构建
node node_modules/typescript/bin/tsc -p packages/view-engine/tsconfig.json
node node_modules/typescript/bin/tsc -p tsconfig.json
node node_modules/typescript/bin/tsc -p apps/web-react/tsconfig.json --noEmit
node node_modules/vite/bin/vite.js build --config apps/web-react/vite.config.ts

# 本轮专项
node --test tests/runtime/workspace-view-edit-joint-preview.test.mjs

# 指定 suites
node --test tests/runtime/node-display-move.test.mjs tests/runtime/clipboard-cut.test.mjs `
  tests/runtime/workspace-atomic-view-edit.test.mjs tests/runtime/workspace-view-edit-joint-preview.test.mjs `
  tests/runtime/authored-display.test.mjs tests/runtime/authored-display-projection.test.mjs `
  tests/runtime/authored-v3-layer-depth.test.mjs tests/runtime/authored-layer-navigation.test.mjs `
  tests/runtime/authored-reading-routes.test.mjs tests/runtime/workspace-cli-discovery.test.mjs

# 完整编辑器 CI
node tools/test-editor.mjs
```

## 14. 结论

本轮完成了方案 B 要求的隔离规划 API、最终诊断统一延迟、V3 Workspace 实际入口验证、前缀失败隔离、ViewOp 分类矩阵和失败基线比较。实现提交为 `dc89be2`。完整 CI 仍有 20 个与 R4.2 基线名称和签名完全一致的既有失败，因此本报告不宣称 CI 通过，也不宣称独立验收通过。
