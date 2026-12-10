# P0-FINAL-AUDIT 报告

> 性质：设计层取证审计。本轮未修改产品源码、测试断言、CI 配置或门禁脚本；未提交代码。
> 仓库：`FansenXi/graduation-research`；分支：`p0/cross-layer-navigation`；HEAD：`d9d2475bb56fbfe4bddce99400882682ec4366f1`。
> 工作树：仅有未跟踪的审计目录、历史日志、临时 probe 与既有报告；无已跟踪文件改动（`audit/p0-final-20261210/git-status.txt`）。
> 本文把【事实】、【推断】、【建议】分开标注；所有原始证据保存在 `audit/p0-final-20261210/`。

## 0. 结论摘要

【事实】

1. 当前 HEAD 重新构建成功：core TypeScript、web TypeScript、Vite production build 均为 exit 0；测试使用本次构建的 `dist`（`dist` 时间戳晚于构建开始）。
2. 完整编辑器门禁：`872` tests，`848` pass，`20` fail，`4` TODO，exit 1。
3. 与 R4.2 基线 `gate-p0r42-final.log`（`867` tests，`843` pass，`20` fail，`4` TODO）逐项比较：20 个 `not ok` 名称、编号和失败点完全一致；本轮新增的 5 个测试全部通过。**没有发现 P0-R4.2.1 引入的新回归。**
4. 20 个失败中：`A`（当前产品缺陷）2 项，`B`（fixture/测试假设错误）8 项，`C`（环境/基础设施）8 项，`D`（已废弃旧契约）2 项，`E`（未确定）0 项。
5. 四项 TODO 全部定位；没有一项能由本轮审计直接关闭，其中两项需要设计层先裁决。
6. R1–R4 的 15 项架构检查全部有源码与测试证据；未发现“普通关系被自动解释成导航”“方向依赖数组顺序”“重复 transition 按数组选边”“失败事务部分写入”等 P0 语义回归。
7. 已证实的两个数据完整性缺陷都不在导航语义本身，但会阻断完整 CI：复制计划的 branch ID 作用域漏洞（F06），关系层删除对未知数据不设防（F11）。

【推断】

- 若先解决 8 个 `C` 类环境/换行问题，门禁失败可由 20 降到 12；再更新 8 个 `B` 与 2 个 `D`，可降到 2；最后修 2 个 `A`，才能得到真正的全绿门禁。
- F10 的下载超时很可能由过期的 `exact:true` 定位器触发，但“点击是否实际发生”尚未被直接捕获，证据链未完全闭合，见 §3 与 §10。

【建议】

- 不要用“基线也失败”作为把 `B/C/D` 归为可忽略的理由；`C` 必须修基础设施，`B/D` 必须有正式契约决定或测试更新，`A` 必须修产品代码。
- 修复批次应拆为：环境/换行 → 测试契约 → 数据完整性 → TODO/API 设计，避免一次 PR 混合不可独立验证的改动。

## 1. 基线、环境与现场

【事实】

| 项 | 值 |
|---|---|
| 分支 | `p0/cross-layer-navigation` |
| HEAD | `d9d2475bb56fbfe4bddce99400882682ec4366f1` |
| 基线门禁日志 | `mailuo/sw/gate-p0r42-final.log`（同 HEAD 的 R4.2 最终门禁） |
| 基线结果 | tests 867 / pass 843 / fail 20 / todo 4 |
| 当前门禁日志 | `audit/p0-final-20261210/gate.stdout`、`gate.stderr` |
| 当前结果 | tests 872 / pass 848 / fail 20 / todo 4 / exit 1 |
| Node | `v24.21.0`（`node.exe` 绝对路径见 `env.txt`） |
| OS | Windows；文件系统开启 `core.autocrlf=true` |
| 浏览器 | Playwright + Edge headless（F10 隔离复跑）；非 headless 的 GUI 本轮未重跑 |
| 审计目录 | `audit/p0-final-20261210/` |

`env.txt` 记录：`core_exit=0`、`web_tsc_exit=0`、`vite_exit=0`、`gate_exit=1`；`dist` 生成时间 `2026-12-10T15:39:04+08:00`，门禁运行在其后。

【事实】工作树未跟踪文件包括历史门禁日志、`mailuo/P0_R2_REPORT.md`、`sw/pnpm-lock.yaml`、`sw/r421-*.mjs`、`r4-diff.txt` 及本审计目录。未删除、未覆盖；本轮新增的只有审计脚本与报告。

## 2. 构建与完整门禁

【事实】

| 步骤 | 命令（按 `package.json` 脚本等价执行） | 结果 |
|---|---|---|
| core TS | `tsc -p tsconfig.build.json` | exit 0，无输出 |
| web TS | `tsc -p apps/web-react/tsconfig.json --noEmit` | exit 0，无输出 |
| Vite | `vite build apps/web-react` | exit 0；仅 chunk >500 kB 警告；生成 `dist/` |
| 完整门禁 | `node tools/test-editor.mjs` | exit 1；872/848/20/4；耗时 216371.5 ms |

Vite 警告原文：`(!) Some chunks are larger than 500 kB after minification...`。这是性能提示，不是构建失败。

**没有使用旧 `dist`**：`dist-before.sha256` 先记录旧产物，随后完成上述三次构建；`dist_view_index` 时间戳为构建后的 `15:39:04`，门禁在 `15:39:11` 之后启动。

## 3. 20 个 CI 失败逐项取证

【事实】完整原始日志：

- `audit/p0-final-20261210/failures/*.txt`：按失败项拆分的 TAP/断言片段；
- `audit/p0-final-20261210/gate.stdout`：完整 872 项门禁输出（含 `not ok` 与 `# Subtest`）；
- `audit/p0-final-20261210/browser10-rerun.log`：F10 的 Edge 隔离复跑；
- `audit/p0-final-20261210/probes/stale-id-probe.mjs`：F06 的五种 ID 冲突隔离复现。

分类：`A` 产品缺陷；`B` fixture/测试假设错误；`C` 环境/基础设施；`D` 旧契约；`E` 未确定。

| # | 测试/断言位置 | 失败断言与关键错误 | 主调用栈/源码 | fixture/依赖 | 可单独复现 | 基线同败 | 归属 |
|---|---|---|---|---|---|---|---|
| F01 | `tests/runtime/archive-entry-metadata.test.mjs` 模块顶层 `:7` | `Error: evidence directory required`（`MAILUO_ARCHIVE_FIX_EVIDENCE` 未设置） | 模块初始化，`archive-entry-metadata.test.mjs:7:65` | 归档证据环境变量 | 是（设置环境变量后应通过；本轮未改环境复跑） | 是 | C |
| F02 | `tests/runtime/archive-limits.test.mjs` 模块顶层 `:7` | `Error: MAILUO_ARCHIVE_EVIDENCE required` | 模块初始化，`archive-limits.test.mjs:7:61` | 归档证据环境变量 | 是（同上） | 是 | C |
| F03 | `tests/runtime/authored-node-styles-v2.test.mjs:97` | `{"exitCode":1,...,"error":"shard checksum mismatch data/records/macro-astronomy.jsonl"}`；`1 !== 0` | `ok()` 子进程断言，`:26:71`；`data-engine/src/index.js:24` | `domain-packs/history-of-science` 的 JSONL 与 manifest | 是 | 是 | C |
| F04 | `tests/runtime/citation-persistence-v2.test.mjs:147` | `{"status":1,"ok":false,"error":"history store requires a current 0.5.3 workspace"}`；`1 !== 0` | `ok()` `:32:71`；`tools/workspace-edit.mjs:184` | 0.5.2 citation fixture | 是 | 是 | B |
| F05 | `a serialized copy history from before style previews can still be undone and redone` | `copy preview plan changed` | `copy-citation-transaction.ts:181` 的 `verifyPlan`；测试 `copy-existing-target-styles.test.mjs:152` | 手工历史：`plan.version=2` 但删掉 `plan.styleEffects` | 是 | 是 | B |
| F06 | `new display, relation display and branch IDs cannot adopt stale style references` `:197` | `Missing expected rejection.`（`assert.rejects`） | `copy-selection.ts:113-119` 的 `nextId('branch',...)` | `authored-view-two-layers.json` + `copy:branch:1` 既有 style branch | 是；隔离 probe 显示 **branch case ACCEPT**，其余四种拒绝 | 是 | A |
| F07 | `tests/runtime/core.test.mjs:31` | `Error: shard checksum mismatch data/relations/all.jsonl` | `data-engine/src/index.js:24` → `core.test.mjs:31:17` | 同一 pack 的 `relations/all.jsonl` | 是 | 是 | C |
| F08 | `move evidence lists the relation sources once and separately identifies each citation and its status` | `deepEqual`：expected 含 `source:archive`，actual 只有 `source:review` | `source-references.ts:11-19` 的 `declaredSourceIds`；测试 `node-display-move.test.mjs` 内 `move evidence` 用例 | relation fixture 未声明 `source_ids` | 是 | 是 | B |
| F09 | `tests/runtime/named-snapshot-cli.test.mjs:75` | regex `/named snapshot.*browser/i` 不匹配，input 为 `history store requires a current 0.5.3 workspace` | CLI `workspace-edit.mjs:184`；测试 `:75:63` | 0.5.2 workspace | 是 | 是 | B |
| F10 | `tests/runtime/project-writeback-browser.test.mjs:108` → `verifyNamedSnapshot:130` | `page.waitForEvent: Timeout 30000ms exceeded while waiting for event "download"` | `verifyNamedSnapshot` `:130:28`，`TestContext` `:108:3` | Playwright Edge + 下载事件 | 是（`browser10-rerun.log`，exit 1 稳定复现） | 是 | B（机制证据未闭合，见 §10） |
| F11 | `opaque references to a removed display or branch block with no partial changes` | `expected false, actual true`；plan JSON 显示 `vendor`、`style.vendor` 仍在输入，`canCommit:true`、`blockers:[]` | `relation-layer-deletion.ts:118-120` 的 `opaqueDeletionReferences`；structural 校验未覆盖被删对象内部未知数据 | `authored-view-two-layers.json` + relation display `vendor` + edge branch style `vendor` | 是（失败日志含完整 preview JSON） | 是 | A |
| F12 | `a project file can preview, save a copy, reopen and undo the same reconnection` `:430/:441` | `{"ok":false,"error":"old project workspace must be copied to the current version with migrate-project before editing"}`；`1 !== 0` | `tools/project-file.mjs:81`（提交 `2035330`） | `convertWorkspaceToProject` 生成的旧项目 | 是 | 是 | D |
| F13 | `tests/runtime/spatial.test.mjs:22` | `shard checksum mismatch data/records/macro-astronomy.jsonl` | `data-engine/src/index.js:24` → `spatial.test.mjs:22:18` | history-of-science pack | 是 | 是 | C |
| F14 | `tests/runtime/v05_completion.test.mjs:74` | 同上 `macro-astronomy` checksum | `data-engine/src/index.js:24` → `:74:14` | history-of-science pack | 是 | 是 | C |
| F15 | `tests/runtime/workspace-context-commands.test.mjs:16` | 同上 `macro-astronomy` checksum | `data-engine/src/index.js:24` → `:16:35` | history-of-science pack | 是 | 是 | C |
| F16 | `tests/runtime/workspace-edit-v2.test.mjs:114` | `{"status":1,...,"error":"history store requires a current 0.5.3 workspace"}`；`1 !== 0` | `ok()` `:46:71`；CLI `workspace-edit.mjs:184` | 0.5.2 workspace | 是 | 是 | B |
| F17 | `tests/runtime/workspace-exchange-cli.test.mjs:141` | regex `/dangling (reference|source)/` 不匹配；input `record a: linked: 找不到来源 missing:source` | 测试 `:141:12`；校验确实失败但文案本地化 | exchange CLI fixture | 是 | 是 | B |
| F18 | `tests/runtime/workspace-pack.test.mjs:202` | `undefined !== 142` | `workspace-pack.mjs:517` 只在成功输出含 `records`；此前的 checksum 错误未进入成功路径 | history-of-science pack | 是 | 是 | C（下游于 F03/F13） |
| F19 | `tests/runtime/workspace-store.test.mjs`（`store init` 子进程） | `{"ok":false,"error":"history store requires a current 0.5.3 workspace"}`；子进程 exit 1 | `tools/workspace-edit.mjs:184` | 0.5.2 workspace store | 是 | 是 | B |
| F20 | `tests/runtime/workspace-write-gate.test.mjs:33` | `AssertionError: file controls must call service.downloadNew` | 静态断言 `:33:105`；UI 已在 `90421ca` 移除 `downloadNew`/`downloadRecovery` | 源码文本 | 是 | 是 | D |

### 3.1 失败机制补充

【事实】F03/F07/F13/F14/F15/F18 是同一环境根因的不同出口：

- manifest 记录的 shard sha256 是 LF 内容哈希（例如 `4622940a...`）；
- Windows 工作树因 `core.autocrlf=true` 检出为 CRLF，raw 哈希变为 `d20ec243...`；
- `ShardedPackReader.rows()` 在 `dist/data-engine/src/index.js:24` 抛出 `shard checksum mismatch`；
- 因此 `workspace-pack` 成功路径未建立，`records` 为 `undefined`，才有 F18 的 `undefined !== 142`。

【事实】F01/F02 是测试脚本主动要求证据目录环境变量；不是产品代码拒绝归档。门禁未设置这两个变量。

【事实】F12 由旧项目显式守卫触发；F20 是静态源码文本断言，产品已改用统一本地项目服务。二者都属于“测试仍按旧契约”的 `D` 类，但必须先有正式架构决定，不能直接删除。

## 4. 四个 TODO 的复查

【事实】完整门禁的 `# todo 4` 只对应以下四处（`audit/p0-final-20261210/todos.txt`）：

| TODO | 位置 | 内容 | 现状与证据 | 归属判断 |
|---|---|---|---|---|
| TODO-1 | `tests/runtime/copy-selection.test.mjs:225` | `clipboard rejects a changed selection without treating layer visibility as a content edit` | 复制暂存比较整份 view baseline（`copy-selection.ts:281` 的 `sameValue(beforeView, plan.baseline.view)`），切图层可见性会令 preview 误判 stale；没有独立测试 | 复制功能缺口，不属 P0 跨层导航；可在复制事务线单独修 |
| TODO-2 | `tests/runtime/node-display-move.test.mjs:141` | `a moved cross-layer relationship supports source-aware navigation and reverse focus without changing its historical meaning` | 没有实现、没有固定测试；当前导航只读 `config.transitions` | 若指“普通关系自动产生导航”，与 R2 直接冲突；需要设计层重新表述，不能实现为自动 transition |
| TODO-3 | `tests/runtime/node-display-move.test.mjs:413` | `a saved .mlproj survives write interruption, detects external changes and opens in a new process` | 项目文件写入/重开属于 project-file 服务；本轮未改 | P0 外独立文件服务线 |
| TODO-4 | `tests/runtime/node-display-move.test.mjs:414` | `persisted cross-layer relationship rules are enforced identically by preview and commit` | 仓库没有“持久化跨层规则”的 schema/字段；现有规则是 `diagnoseAuthoredDisplay` 的代码诊断（`relation-display-layer-mismatch`、`transition-duplicate`），preview/commit 共用同一最终诊断 | 无数据模型可持久化；需设计层定义新规则，或撤销该 TODO |

【事实】四个 TODO 都不是 `not ok`，但会永久占用门禁 TODO 计数；在未定义新模型前，不能为了清零而删除。

## 5. R1–R4 架构审计矩阵

【事实】以下每项均有源码 + 测试/实验证据；“通过”指本审计未发现违反，不等同于独立验收签字。

| # | 检查点 | 源码证据 | 测试/实验证据 | 结论 |
|---|---|---|---|---|
| 1 | 历史关系不被自动解释成导航 | `authored-layer-navigation.ts` 候选只来自 `config.transitions`；`authored-reading-routes.ts` 只遍历 transitions | T06/T08/T-DUP-05；reading route `ordinary relations never supply...`；`T-DIR` 系列 | 通过 |
| 2 | 导航方向不依赖图层/数组顺序 | `authored-display.ts` 的 `resolveAuthoredTransitionDirection` 使用 upper/lower 端点角色 | T-DIR-01/02；destinations 与 reading routes 同向断言 | 通过 |
| 3 | 重复 transition 不按数组顺序选目标 | `authoredTransitionDuplicateIds` 先对无序端点对归一化；导航/reading 跳过全部重复 ID | T-DUP-01（正反两向）、T-DUP-02（反转数组） | 通过 |
| 4 | 关系身份、参与者、分支、来源稳定 | `node-display-move-plan.ts` 只改 node display 的 layer/position；不重写 relation 身份与 participant | T-MOVE 系列；移动测试断言 graph/sources/citations 不变 | 通过 |
| 5 | 单节点、批量、混合移动统一规划 | `workspace-commands/src/index.ts` 将 `node-display.move` 与 `node-displays.move` 展平为统一 `moveOps`，只调用一次 `planNodeDisplayMoves()` | T-R4-01/02/03/07；`viewEditPreviews` 的 `operations/nodeDisplayIds` | 通过 |
| 6 | 关系冲突唯一归属 | `relation-display-layer-mismatch:${displayId}` 为稳定 ID；一个 relationDisplay 只生成一条冲突 | T-R4-04；T-MOVE-08 的 preview/commit 对照 | 通过 |
| 7 | 前缀操作按原始顺序进入联合规划基座 | `assertViewEditOperationOrder`；`prepareWorkspaceOperations` 用 `replayPrefixForPlanning` 回放第一个 move 之前的操作 | T-R4.2.1-01；操作顺序矩阵 T-R4.2.1-04 | 通过 |
| 8 | 最终领域诊断不被跳过 | `ViewEditor.transact()` 以 `apply(..., diagnose=true)` 结束；诊断段由 `diagnose` 保护 | T-R4.2.1-04；T-R4.2-04；全量 authored-display 测试 | 通过 |
| 9 | defer 只用于允许的关系层级冲突 | `deferRelationLayerMismatch` 只进入 `moveOptions`；其它冲突不匹配该选项 | T-R4-14；T-R4.2-04；T-ATOMIC 系列 | 通过 |
| 10 | 不同 viewId 不合并规划 | `prepareWorkspaceOperations` 以 `viewEditors` Map 按 viewId 独立处理；每个 `view.edit` 单独 plan | 本轮 probe：两个 viewId 各自 `canCommit:true`，各自 `nodeDisplayIds`；尚无固定测试 | 通过（需补永久测试） |
| 11 | 连续 view.edit 独立规划 | 同 map + 每 edit 独立 `executeViewBatch`，前一组 preview 不被后一组改写 | T-R4-06；probe 的 preview 字段独立 | 通过 |
| 12 | preview 与 commit 最终结果一致 | preview 与 commit 共用 `executeViewBatch`；preview 仅在 `prepared.blocked` 时提前返回 | T-R4-05；T-R4.2.1-02A；T-R4.2.1-02B | 通过 |
| 13 | Undo/redo 与正式 History 一致 | `workspace-history.ts` 的 `prepareHistoryAction` 在非 authority 情况下重放 `prepareVersionedWorkspaceBatch(entry.before, operations)`；preview 可重算 | T-ATOMIC-06/07/08；T-R4.2.1-02A undo/redo | 通过 |
| 14 | 失败事务没有部分写入 | `ViewEditor.apply` 在 `copy(this.current)` 上执行，成功后才替换 current/history；workspace 失败返回 blocked | T-R4-08；T-ATOMIC 回滚；F11 日志显示 preview 不改输入 | 通过 |
| 15 | V2/V3 边界清晰 | `prepareWorkspaceBatchV3` 走 versioned decode；`layer.depth.set` 为注册命令，`layer.space.set` 仅 ViewEditor 内部 ViewOp | T-R4.2.1-02A（V3 view.setting + depth）、02B（原生 space）、workspace 版本测试 | 通过，见 §6 API 边界 |

### 5.1 公开 API 与内部操作边界

【事实】

- `ViewEditor.replayPrefixForPlanning(view, ops, graph?, options?)` 是 `packages/view-engine/src/index.ts:63` 的 **public static**，调用私有 `apply(..., diagnose=false)`；注释明确“planning-only，最终 transact 权威”。目前全仓库调用方只有 workspace 规划与测试。
- `layer.space.set` 是 ViewEngine 内部 `ViewOp`（`authored-layer-space.ts:3`，分类见 `index.ts:35`），**不在** `workspace-commands/src/registry.ts` 的共享命令表（该表只有 `layer.depth.set`/`layer.move`/`layer.remove`）；CLI discovery 与 MCP Schema 均未暴露 `layer.space.set`。
- `layer.depth.set` 是共享命令；R4.2.1 的 V3 测试用 `view.setting(authoredDisplay)` 写 space 元数据，用 `layer.depth.set` 改深度，再用独立 ViewEditor 测试验证原生 `layer.space.set`。
- `assertViewEditOperationOrder`、`isViewMoveOperation`、`modifiesAuthoredDisplay` 从 ViewEngine 导出，workspace 复用同一判断，未复制分类逻辑。

【推断/风险】`replayPrefixForPlanning` 作为 public static 可被任意调用方用来应用前缀操作而不执行最终领域诊断；虽然当前没有绕过 `transact` 的调用方，API 形状允许误用。

【建议】将其标记为内部规划 API（命名、注释、包导出或模块内守卫），或由 workspace 通过受控令牌调用；本轮不改。

## 6. R4.2.1 两项临时 probe 的固化设计

### 6.1 不同 viewId 独立规划（本轮已实测）

【事实】probe：`audit/p0-final-20261210/probes/independent-and-order-probe.mjs`。构造两个 view（`view:layers`、`view:second`），同一 `node:a:letters` 分别移到同一新层：

```text
INDEPENDENT {"previews":[
 {"viewId":"view:layers","canCommit":true,"nodeDisplayIds":["node:a:letters"],"conflicts":[]},
 {"viewId":"view:second","canCommit":true,"nodeDisplayIds":["node:a:letters"],"conflicts":[]}
],"layers":[["view:layers","layer:third"],["view:second","layer:third"]]}
```

【建议测试设计】在 `tests/runtime/workspace-view-edit-joint-preview.test.mjs` 新增：

- fixture 复制成两个 view，改第二 view id，保持同一 nodeDisplayId；
- 一个批次两个 `view.edit`，均含 `node-display.move`，目标不同或相同；
- 断言 `blocked === undefined`、`viewEditPreviews.length === 2`、每个 preview 的 `viewId`/`nodeDisplayIds`/`canCommit` 独立；
- 正式 commit 后分别断言两个 view 的 node layer；反转两个 `view.edit` 顺序，结果一致；
- 再让第一个 view 产生 conflict，断言第二个 preview 仍 `canCommit:true`，证明不是“整批一刀切”。

### 6.2 move 后普通 view.setting（已有固定测试，补边界断言）

【事实】`T-R4.2-08` 已覆盖 `move → position.set → view.setting(key:'label')` 的 preview/commit，并断言 label 与 position。本轮另用 probe 验证 `move → position.set` 的最终 layer/position 一致：

```text
ORDER {"canCommit":true,"conflicts":[],"layer":"layer:third","position":{"x":11,"y":22}}
```

【建议测试设计】若要把“普通 view.setting”从 T-R4.2-08 中独立出来：

- `operations = [move(node:a:letters→layer:third), {type:'view.setting',key:'label',value:'post-move'}]`；
- preview `canCommit:true`、`conflicts:[]`；
- commit 后 `label==='post-move'`、node layer 正确、position 未被回退；
- undo 恢复 label 与原 layer，redo 恢复目标状态。

两项都不得用 `canCommit=true` 手工覆盖，也不得清空 conflicts。

## 7. 已证实的 P0 缺陷（A 类）

### 7.1 F06：复制计划的 branch ID 作用域漏洞

【事实】

- `packages/workspace-commands/src/copy-selection.ts:113-119`：`nextId(kind, counts, scope)` 对 branch 使用按新 displayId 的 `branchScopes` 局部计数；只把新建 branch 写入局部 Map，没有把 `authoredStyles.edge.displays[].branches[].branchId` 中的既有 style-only branch 纳入全局 `used.branch` 检查。
- 测试 `copy-existing-target-styles.test.mjs:184-198` 的第四个 collision case（branch）通过 `planWorkspaceSelectionCopy` 未被拒绝。
- 隔离 probe 输出：

```text
node-display       REJECT duplicate node-display ID (reserved) copy:node-display:1
relation-display   REJECT duplicate relation-display ID (reserved) copy:relation-display:1
branch             ACCEPT {"canCommit":true,"conflicts":[]}
transition         REJECT duplicate node-display ID (reserved) copy:node-display:1
relation           REJECT duplicate relation ID (reserved) copy:relation:1
```

【推断】新建 branch 可取到与既有 style-only branch 相同的 `copy:branch:1`，造成 stale style reference；若后续写入，会引用错误分支的样式。

【建议】`nextId` 的 branch 作用域必须同时考虑：当前 display 的 branch、全局 `authoredStyles.edge.displays[].branches[].branchId`、以及本次计划中将所有新 display 的 branch 合并后的集合；或把 branch 分配改为“全局唯一 + display 内局部”的双重检查。修复后加回归：四种 ID 都能拒绝，输入不变。

### 7.2 F11：关系层删除对未知数据不设防

【事实】

- `relation-layer-deletion.ts:118-120` 的 `opaqueDeletionReferences` 只检查“删除候选后剩余结构是否仍引用被删对象”，不检查被删 relation display / branch style 内部的未知字段。
- 失败日志显示：输入 relation display 带 `vendor`，edge branch style 带 `vendor`；preview 输出 `canCommit:true`、`blockers:[]`，候选已把 `relationDisplays` 清空。
- 结构校验（schema/`inspectAuthoredStyles`）没有覆盖这两个未知字段。

【推断】执行删除会静默丢弃 `vendor` 数据；与“未知数据不得部分写入”的既有测试契约冲突。

【建议】在删除预览的 opaque 检查中，对被删对象及其样式分支的未知键做显式阻断（报告路径与键名），或把未知数据迁移到可保留的携带结构；不得用删除数据通过校验。

## 8. P0 外但阻断完整 CI 的失败

【事实】

- `C` 类 8 项（F01、F02、F03、F07、F13、F14、F15、F18）：测试环境变量缺失 + CRLF/checksum + 其下游。
- `B` 类 8 项（F04、F05、F08、F09、F10、F16、F17、F19）：0.5.2 fixture 遇到 0.5.3 门槛、旧 style history、source 声明、CLI 文案、浏览器定位器。
- `D` 类 2 项（F12、F20）：旧项目迁移守卫、已移除的 `downloadNew` UI 契约。
- 四项 TODO：§4。

这些不是 P0 跨层导航语义缺陷，但都是“完整 CI 不得声称通过”的真实失败；不能以基线相同为由跳过。

## 9. 环境与基础设施问题

【事实】

1. Windows `core.autocrlf=true` 与 pack manifest 的 LF sha256 冲突。复现特征：manifest 记录 `4622940a...`，工作树 raw 哈希 `d20ec243...`；所有读取同一 pack 的测试同时失败。
2. 归档测试要求 `MAILUO_ARCHIVE_FIX_EVIDENCE` / `MAILUO_ARCHIVE_EVIDENCE`；完整门禁未设置。
3. F10 使用 Playwright Edge headless；失败为 30s download 超时。`anchor-download-probe.mjs` 证明 detached `<a download>` 可下载；`name-match-probe.mjs` 证明 `exact:true` 对带后缀 aria-label 匹配 0。UI 源码 `LocalCheckpointMenu.tsx:141` 的标签确实含 ` · 修订 · 时间` 后缀。
4. Vite 仅有 chunk >500 kB 警告；不是失败，但会持续污染构建日志。

【建议】`C` 类优先通过 `.gitattributes`（对 pack JSONL 禁用换行转换）或 manifest 归一化修复；归档测试在 CI 中显式设置证据目录；F10 改为 `getByRole` 非 exact 或正则匹配当前 aria-label，再抓取 `pageerror` 以闭合证据。

## 10. 未确定的问题与所需证据

【事实/未确定】

1. **F10 机制未完全闭合**：已证明测试定位器与当前 aria-label 不匹配，且 detached anchor 可下载；但失败发生在 `waitForEvent('download')`，未捕获 click 是否被定位器短路。需要一次带 `page.on('pageerror')`、`locator.count()` 和 click 返回值记录的复跑，才能把“B 类测试过期”升级为完全确证。
2. **TODO-2 的语义**：标题要求“source-aware navigation and reverse focus”，但 R2 明确导航只来自显式 transition。需要设计层明确：是阅读 UI 的“来源提示”，还是新的导航资格；不能直接实现普通关系自动导航。
3. **TODO-4 的持久化位置**：仓库没有 persisted cross-layer rules 的 schema、默认值或版本；现有规则是代码诊断。需要设计层决定是新增协议（显式迁移）还是撤销 TODO。
4. **`replayPrefixForPlanning` 的 API 归属**：当前 public static 可跳过最终诊断；需确认是否允许外部包调用。若不允许，应内部化；若允许，需在文档中声明“调用方必须自行执行 transact 最终诊断”。
5. **F06 的完整影响面**：已证明 branch 冲突会被接受；尚未枚举所有 copy target combinations 是否会生成其他 stale branch ID。建议修复时用属性测试覆盖“新 display × 既有 style branch × 多 target”。

## 11. 修复依赖关系

【建议】

```text
Phase 0  C 类（换行/证据目录/浏览器定位器）
   ├── 解除 F03/F07/F13/F14/F15/F18 的 checksum 链
   ├── 解除 F01/F02 的环境依赖
   └── 解除 F10 的测试定位器问题（先补 pageerror 证据）
Phase 1  B/D 类（测试契约）
   ├── 0.5.2 fixture → 0.5.3 或显式迁移（F04/F09/F16/F19）
   ├── 旧 style history / source_ids / CLI 文案（F05/F08/F17）
   └── 旧项目守卫与 downloadNew 静态契约（F12/F20，需正式决定）
Phase 2  A 类（数据完整性）
   ├── F06 branch ID 全局作用域
   └── F11 删除未知数据阻断
Phase 3  TODO/API 设计
   ├── TODO-1 复制可见性比较
   ├── TODO-2 导航语义裁决
   ├── TODO-4 规则持久化
   └── replayPrefixForPlanning 边界
```

依赖理由：C 类会掩盖 8 个 suite 的真实结果；B/D 更新前不能判断 A 修复是否引入新失败；TODO/API 涉及协议或产品语义，不能与门禁修复混在同一批。

## 12. 可一次性实施的修复批次边界

【建议】

| 批次 | 范围 | 不应包含 | 验收 |
|---|---|---|---|
| Batch A 环境/换行 | `.gitattributes`/manifest 归一化、CI 证据目录、F10 定位器与 pageerror | 任何产品逻辑、测试断言放宽 | 8 个 C 类 suite 单跑通过；门禁失败降到 12 |
| Batch B 测试契约 | 0.5.3 fixture 迁移、旧 style history、source_ids、CLI 文案、F12/F20 正式决定 | 产品行为变更、删 TODO | B/D 10 项逐一有决定记录；失败降到 2 |
| Batch C 数据完整性 | `copy-selection.ts` branch ID 作用域、`relation-layer-deletion.ts` opaque 检查 | 导航规则、关系模型 | F06/F11 回归通过；全绿门禁 |
| Batch D TODO/API | TODO-1/2/4 设计、`replayPrefixForPlanning` 边界 | 与 A/B/C 混提 | 设计裁决 + 固定测试，不强行清零 TODO |

## 13. 交付与未完成事项

【事实】本轮完成：

- 干净 HEAD 的 core/web/Vite 构建；
- 完整门禁一次（872/848/20/4）与基线逐项对照；
- 20 个失败的逐项证据、分类和源码位置；
- 4 个 TODO 的定位、现状与归属；
- R1–R4 15 项矩阵 + 公开 API 边界；
- 两项 probe 的实测输出与永久测试设计；
- 两个已证实 A 类缺陷与修复建议；
- 原始日志、失败拆分、probe 脚本均保存在 `audit/p0-final-20261210/`。

【事实】本轮未执行/未修改：

- 未修改任何产品源码、测试断言、CI 配置或门禁脚本；
- 未删除 TODO，未把失败改为 skip；
- 未提交代码、未创建分支、未合并；
- 未重跑两份牛顿 `.mlproj` 案例（本轮任务未要求）；
- 未做 GUI 2D/3D 手工导航复验（本轮任务未要求）；
- 未对 F10 做带 pageerror 的最终闭合复跑（所需证据见 §10）；
- 未逐项重跑单独 suite 的“修后”结果；所有通过/失败均来自本次完整门禁或明确标注的隔离复跑。

【结论】当前 P0 跨层导航语义（R1–R4）没有发现新的语义回归；完整 CI 仍有 20 个既有失败，其中 2 个是必须修的产品数据完整性缺陷，18 个是环境/测试契约问题。下一步应先按 §11 的依赖顺序处理，再重新建立一次干净门禁，不能把本报告中的“专项通过”当作完整门禁通过。

## 14. P0-FINAL 收敛结果（2026-12-10 追加）

本节只追加结果，不修改前文的审计事实与分类。

- F01–F20 已全部按根因消除：A 类 F06/F11 修复；B/D 类按真实契约修正测试与 fixture；C 类通过 `.gitattributes`、worktree LF 规范化和门禁 evidence 目录解决。
- 四个 TODO 均转为永久测试或按现行结构诊断改写，没有新增 skip/TODO；详见 `P0_FINAL_REPORT.md` §4。
- `replayPrefixForPlanning` 已移至 `sw/packages/view-engine/src/planning.ts` 内部入口，普通 ViewEditor 实例 API 不再暴露跳过最终诊断的方法。
- 显式 transition 的候选/阅读路由新增 `relationEvidence`，仅用于来源与证据展示，不作导航资格；普通历史关系仍不产生导航。
- 最终完整门禁：**887 tests / 887 pass / 0 fail / 0 skipped / 0 TODO，exit 0**；原始日志 `sw/gate-final3.log`，构建日志 `sw/build-project.log`。
- 前文 §5.1 中“多 viewId 尚无固定测试”的审计建议，已由本轮永久测试覆盖；前文结论中的“仍有 20 个失败”是审计时点状态，已被本节取代。
- 未合并分支，未创建新分支，未修改 UI/MCP 契约。
