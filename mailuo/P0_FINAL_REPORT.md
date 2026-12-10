# P0-FINAL 实施报告：跨层导航收敛与完整门禁

- 仓库：`FansenXi/graduation-research`
- 分支：`p0/cross-layer-navigation`
- 基线：`d9d2475bb56fbfe4bddce99400882682ec4366f1`
- 增量基线（P0-FINAL.1）：`dbc03192a638a0c4e2f5688985ba709319502e1d`
- 增量实现提交：`daae4a9`（`P0-FINAL.1: preserve display-scoped branch identity`）
- 审计依据：`P0_FINAL_AUDIT_REPORT.md`（2026-12-10，872 tests / 848 pass / 20 fail / 4 TODO）
- 实施日期：2026-12-10

## 1. 结论

本轮按 `P0_FINAL_AUDIT_REPORT.md` 的逐项根因，在同一分支完成 20 个既有失败的消除、4 个 TODO 的永久化或正式关闭，并完成 F06/F11 两个数据完整性缺陷修复。

最终结果：

- `node tools/test-editor.mjs`：**891 passed / 0 failed / 0 cancelled / 0 skipped / 0 TODO**，exit **0**。
- 增量 P0-FINAL.1（基线 `dbc0319`）：修正 Copy branch identity 为 display-scoped；新增/更新 F06 永久测试，完整门禁仍为 0 失败、0 skip、0 TODO。
- 构建：core TypeScript、web TypeScript、Vite production 全部成功；命令与日志见 §11。
- 未新增 skip、TODO、兼容性豁免；未删除或降低既有断言。
- 未扩大 CLI/MCP 共享 Schema。

## 2. 修改文件清单

源码：

- `sw/packages/view-engine/src/authored-display.ts`
- `sw/packages/view-engine/src/authored-layer-navigation.ts`
- `sw/packages/view-engine/src/authored-reading-routes.ts`
- `sw/packages/view-engine/src/index.ts`
- `sw/packages/view-engine/src/planning.ts`（新增，内部规划入口）
- `sw/packages/workspace-commands/src/index.ts`
- `sw/packages/workspace-commands/src/copy-selection.ts`
- `sw/packages/workspace-commands/src/copy-citation-transaction.ts`
- `sw/packages/workspace-commands/src/relation-layer-deletion.ts`

测试与门禁：

- `sw/tests/runtime/authored-layer-navigation.test.mjs`
- `sw/tests/runtime/citation-persistence-v2.test.mjs`
- `sw/tests/runtime/copy-existing-target-styles.test.mjs`
- `sw/tests/runtime/copy-selection.test.mjs`
- `sw/tests/runtime/copy-versioned-workspace.test.mjs`
- `sw/tests/runtime/move-evidence-preview.test.mjs`
- `sw/tests/runtime/named-snapshot-cli.test.mjs`
- `sw/tests/runtime/node-display-move.test.mjs`
- `sw/tests/runtime/project-writeback-browser.test.mjs`
- `sw/tests/runtime/relation-layer-delete.test.mjs`
- `sw/tests/runtime/relation-reconnect.test.mjs`
- `sw/tests/runtime/workspace-edit-v2.test.mjs`
- `sw/tests/runtime/workspace-exchange-cli.test.mjs`
- `sw/tests/runtime/workspace-store.test.mjs`
- `sw/tests/runtime/workspace-view-edit-joint-preview.test.mjs`
- `sw/tests/runtime/workspace-write-gate.test.mjs`
- `sw/tools/test-editor.mjs`
- `.gitattributes`（仓库根新增，固定 `sw/domain-packs/**/*.jsonl` 的 LF 字节）
- `sw/domain-packs/**/*.jsonl`：仅规范化行尾，规范字节与 HEAD 一致（`git diff` 无内容差异）。

文档：

- `P0_FINAL_REPORT.md`
- `P0_FINAL_AUDIT_REPORT.md`（追加本轮结果）
- `DECISIONS.md`
- `AGENTS.md`

## 3. 20 个既有失败逐项结果

| ID | 测试 | 根因归类 | 处理 | 结果 |
|---|---|---|---|---|
| F01 | `archive-entry-metadata.test.mjs` | C 环境 | `test-editor.mjs` 为每个证据测试建立隔离临时目录并注入 `MAILUO_ARCHIVE_FIX_EVIDENCE` | 通过 |
| F02 | `archive-limits.test.mjs` | C 环境 | 同上，独立 `MAILUO_ARCHIVE_EVIDENCE`；失败时保留证据 | 通过 |
| F03 | `authored-node-styles-v2.test.mjs` | C 行尾 | `.gitattributes` 对 `sw/domain-packs/**/*.jsonl` 关闭文本转换；工作树规范化为 LF | 通过 |
| F04 | `citation-persistence-v2.test.mjs` | B 契约 | store 段改用真实 V3 迁移副本；旧版本原字节与直接 V2 读取断言保留 | 通过 |
| F05 | `copy-existing-target-styles.test.mjs` 旧 serialized history | B fixture | 历史计划改为合法的 version 1（无 `styleEffects`）序列化；不跳过 `verifyPlan` | 通过 |
| F06 | `identity` branch 冲突 | A 缺陷 | branch ID 按 display 作用域检查，style-only branch、新 display 内连续分配、跨 display 身份域分开处理 | 通过 |
| F07 | `core.test.mjs` | C 行尾 | 同 F03 | 通过 |
| F08 | `move-evidence-preview.test.mjs` | B fixture | fixture 真实声明 `relation.source_ids`；不按名称猜来源 | 通过 |
| F09 | `named-snapshot-cli.test.mjs` | B 契约 | 0.5.2 旧 store 的 `show/preview/restore` 断言改为明确拒绝；初始化仍验证 0.5.3 store；旧文件字节不变 | 通过 |
| F10 | `project-writeback-browser.test.mjs` | B 定位器 | 以稳定语义前缀定位快照按钮，记录 pageerror、locator count、实际 aria-label、click 与 download；保留内容断言 | 通过 |
| F11 | `relation-layer-delete.test.mjs` opaque 数据 | A 缺陷 | 删除 relationDisplay、branch、edge display style、edge branch style 的未知字段均纳入 `opaque-resource` blocker | 通过 |
| F12 | `relation-reconnect.test.mjs` | D 旧契约 | 按显式 `migrate-project` 流程：旧项目拒绝编辑 → 迁移副本 → preview/commit → 新进程重开 → undo/redo；原文件不变 | 通过 |
| F13 | `spatial.test.mjs` | C 行尾 | 同 F03；重新生成受行尾影响的 pack view 后 `build_spatial_policy --check` 通过 | 通过 |
| F14 | `v05_completion.test.mjs` | C 行尾 | 同 F03 | 通过 |
| F15 | `workspace-context-commands.test.mjs` | C 行尾 | 同 F03 | 通过 |
| F16 | `workspace-edit-v2.test.mjs` | B 契约 | store 段使用 V3 迁移副本；旧版本读取、并发初始化与 legacy store 行为继续断言 | 通过 |
| F17 | `workspace-exchange-cli.test.mjs` | B 文案 | 断言结构化拒绝与本地化错误，不再要求英文 `dangling` 文案；失败不写 workspace 的断言保留 | 通过 |
| F18 | `workspace-pack.test.mjs` | C 行尾 | 同 F03；pack 成功路径恢复 `records` 计数 | 通过 |
| F19 | `workspace-store.test.mjs` | B 契约 | 基线改为合法 0.5.3 workspace；store 初始化、并发、checkpoint、restore 全部在 V3 路径验证 | 通过 |
| F20 | `workspace-write-gate.test.mjs` | D 旧 API | 静态断言改为当前 `ProjectFileService` 的 `download/downloadBackup/restoreCheckpoint` 与私有字段；禁止已退休的 `downloadNew/downloadRecovery` 回归 | 通过 |

## 4. 四个 TODO 的最终状态

| TODO | 原位置 | 最终处理 | 永久测试 |
|---|---|---|---|
| TODO-1 复制可见性 | `copy-selection.test.mjs:225` | `copyBaselineView()` 归一化纯图层可见性；真实内容/身份/关系/style 变化仍 stale；staging 时保留当前可见性 | `clipboard rejects a changed selection without treating layer visibility as a content edit` 转正 |
| TODO-2 source-aware navigation | `node-display-move.test.mjs:141` | 导航资格仍只来自显式 transition；候选和阅读路由增加 `relationEvidence`（关系身份、来源、citation 状态），不改历史关系 | `a moved cross-layer relationship supports source-aware navigation and reverse focus without changing its historical meaning` |
| TODO-3 `.mlproj` 可靠性 | `node-display-move.test.mjs:413` | 以真实 `.mlproj` 覆盖写入中断、外部修改检测、新进程重开；复用 project-file 服务 | `a saved .mlproj survives write interruption, detects external changes and opens in a new process` |
| TODO-4 persisted 规则 | `node-display-move.test.mjs:414` | 不新增持久化 Schema；改为现有结构诊断的 preview/commit 一致性要求 | `cross-layer structural invariants are enforced identically by preview and commit` |

## 5. F06：Copy branch ID 作用域

### 5.1 P0-FINAL 初版

修改 `copy-selection.ts`：branch 使用 display-scoped `branchScopes`，并在分配时同时写入全局 `used.branch`。初版另外维护了跨 display 的 `styleOnlyBranches` 全局集合，用于阻止新 branch 复用任一 display 的 style-only branch ID。

### 5.2 P0-FINAL.1 修正：branch identity 是 `(displayId, branchId)`

设计层确认上述全局检查违反现有数据契约（`parseAuthoredDisplay()` 在每个 relationDisplay 内检查 branch ID 唯一性；`parseAuthoredStyles()` 在每个 edge display 内检查 branch style ID 唯一性）。因此：

- 删除跨 display 的 `styleOnlyBranches` 全局冲突判断；不再用 branchId 单独判定冲突。
- 保留 `branchScopes`，按新 relationDisplayId 管理；分配时以该 display 的 style-only branch ID 作为种子。
- 同一 display 内重复 branch ID、或与同 display 的 style-only branch ID 冲突，仍拒绝。
- 不同 display 允许相同 branchId；live branch 在其他 display 复用不再被误拒绝。
- `used.branch` 只记录已分配值，不参与跨 display 冲突判断；node/relation/transition/relation-display 的身份约束不变。

测试：

- 原 F06 五种身份域用例通过（branch 用例可能先在 relation-display 身份预留处拒绝，因为 typed style entry 的 displayId 本身也是保留身份）。
- 更新原 `style-only branch IDs...` 测试为 display-scoped 语义：其他 display 的 style-only branch 不再阻塞新 display 分配，同一新 display 内重复仍拒绝，live branch 跨 display 复用仍通过。
- 新增 `F06-01`：不同 display 复用 style-only branch ID，preview/commit 通过，目标 display 原 style 不变。
- 新增 `F06-02`：同一新 display 内重复 branch ID 仍拒绝，输入不变。
- 新增 `F06-03`：两个 display 使用相同 live branchId、不同 style，解析与 undo/redo 各自独立。
- 新增 `F06-04`：typed style reference 精确绑定新 display 身份时仍拒绝，输入不变。
- `copy-existing-target-styles.test.mjs` 16/16；`copy-selection` 15/15；`identity-reservations` 11/11；`relation-layer-delete` 21/21；copy-versioned 10/10；copy-citation 16/16；copy-citation-cut 1/1；clipboard-cut 20/20。

## 6. F11：删除关系层不丢未知数据

修改 `relation-layer-deletion.ts`：

- 在 identity 引用之外，遍历被删 relationDisplay 自身未知字段。
- 遍历每个 branch 的未知字段。
- 遍历 `authoredStyles.edge.displays[].style` 与 `.branches[].style` 的未知扩展。
- 任一无法解释的字段生成精确 blocker：对象、路径、原因；`canCommit=false`。
- 不修改输入；preview/commit/CLI/store 均在写入前阻断。

测试扩展 `relation-layer-delete.test.mjs`：

- relationDisplay `vendor`。
- relationDisplay branch `vendor`。
- edge display `style.vendor`。
- edge branch `style.vendor`。
- 上述每种均断言 blocker、stage 拒绝、输入深比较不变。
- 既有成功删除、undo/redo、跨视图隔离测试保持通过。

## 7. C 类环境与门禁修复

### 7.1 JSONL 行尾与 SHA256

- 新增仓库根 `.gitattributes`：`sw/domain-packs/**/*.jsonl -text`。
- 将 domain-pack 下 JSONL 工作树规范化为 LF；规范字节与 pack manifest 的 LF SHA256 一致。
- 不修改 manifest、不修改数据内容。
- 验证：`git diff` 对 JSONL 无内容差异；`build_spatial_policy --check` 通过；两个 pack 的 ShardedPackReader 均成功读取。
- 说明：没有使用 `git add --renormalize` 作为完成证据，而是属性 + 工作树字节 + reader 实证。

### 7.2 archive evidence

`tools/test-editor.mjs`：

- 每次门禁创建独立 `mailuo-editor-evidence-*` 临时目录。
- 为 F01/F02 分别设置 `MAILUO_ARCHIVE_FIX_EVIDENCE`、`MAILUO_ARCHIVE_EVIDENCE`。
- 测试失败时保留目录并打印路径；成功后清理。
- 在清空开发者同名环境变量的情况下通过完整门禁。

### 7.3 浏览器下载

`project-writeback-browser.test.mjs`：

- 捕获 `pageerror`。
- 按 `导出快照 <name> ·` 语义前缀定位，不再用易变完整 aria-label。
- 断言 locator count=1，并记录实际 aria-label、click 与 download。
- 仍验证下载字节、manifest、workspace 与附件；未延长 timeout。

## 8. B/D 类测试与 fixture 修复

- F04/F16/F19：通过 `migrateWorkspaceV2ToV3` 生成真实 V3 副本；旧版本原字节、直接读取、拒绝路径继续断言。没有绕过 0.5.3 守卫。
- F09：0.5.2 store 只验证可初始化与旧命令明确拒绝；snapshot 导出在 0.5.3 路径验证。
- F05：历史计划改为真实合法的 version 1；当前新计划的 `styleEffects` 校验强度未降低。
- F08：fixture 声明 `source_ids`；citation 与 source 身份仍分开。
- F17：断言本地化拒绝与结构化错误；不修改产品中文文案。
- F12：旧项目 → `migrate-project` 副本 → 编辑；原文件字节不变，迁移副本 undo/redo 与新进程重开通过。
- F20：静态断言对齐当前统一项目服务，并额外断言服务方法签名与禁止退休 API。

## 9. 导航证据与内部 API

### 9.1 source-aware evidence

`authored-layer-navigation.ts` / `authored-reading-routes.ts`：

- 候选资格仍只来自显式 transition。
- 对每个端点，调用 `transitionEvidence()` 汇总 `relationDisplayId`、branch 及其 `relation.source_ids`、citation id/status。
- 结果写入 `relationEvidence`（导航候选）与阅读路由的 `evidence`。
- 不复制、改写历史关系，不作为导航资格。
- 普通历史关系没有 transition 时仍为 `unmapped`。

### 9.2 replayPrefixForPlanning

- 从 `ViewEditor` 公开静态方法移除。
- 新增 `packages/view-engine/src/planning.ts`：`PlanningViewEditor` 子类只在隔离实例上调用 `apply(..., diagnose=false)`。
- workspace 规划通过该内部入口回放首个 move 之前的前缀；最终 `ViewEditor.transact()` 仍诊断完整状态。
- 测试 `planning replay is isolated from the ordinary ViewEditor API and never bypasses final diagnosis`：普通 API 无该方法、规划不修改输入、普通事务仍拒绝非法最终状态。

## 10. 新增永久回归测试

- `T-R4-01`…`T-R4-08`（联合移动）。
- `T-R4.2.1-01`、`02A`、`02B`、`04`（规划基座、V3 space、完整 ViewOp 分类矩阵）。
- `T-SOURCE-01`（显式 transition 的来源证据与反向焦点）。
- `T-MOVE-08`（原子关系迁移：同一 `view.edit` 中 `view.setting` 先改关系层，再移动全部端点；preview 通过、commit 通过、undo/redo 恢复）。
- 多 viewId 独立规划与普通 `view.setting` 回归。
- `F06-01`…`F06-04`（display-scoped branch identity：跨 display 复用、同 display 拒绝、style 独立、typed stale reference 拒绝）、F11 四种未知数据扩展。
- 原 `style-only branch IDs...` 测试已按新契约更新并保留；F06 原测试、identity 37 项、T-DUP 五组、T-DIR 六组、T-ATOMIC 十组均保留。

## 11. 构建与完整门禁

构建（均使用本轮源码与重新生成的 `dist`）：

- `node pnpm run build:project` → exit 0；日志 `sw/build-final1.log`。
- core TypeScript、web TypeScript、Vite production build 全部通过。
- 门禁前已重新构建；未使用旧 dist 结果。

完整门禁：

- 命令：`node tools/test-editor.mjs`
- 原始日志：`sw/gate-final5.log`
- 计数：**891 tests / 891 pass / 0 fail / 0 skipped / 0 TODO**
- exit：**0**
- 失败集：空
- TODO：0
- skip：0

对照：

- 审计基线 `gate-p0-final-audit-20261210.log`：872 / 848 / 20 / 4，exit 1。
- P0-FINAL 基线 `gate-final3.log`：887 / 887 / 0 / 0 / 0，exit 0。
- 本轮 P0-FINAL.1：891 / 891 / 0 / 0 / 0；新增/更新 F06 测试后仍无失败、skip、TODO。

## 12. 未处理与边界

- 本轮没有新增持久化跨层规则 Schema；TODO-4 改为现有结构诊断的 preview/commit 一致性要求。
- `layer.space.set` 仍是 ViewEditor 内部 ViewOp，未注册到 CLI/MCP；V3 workspace 测试用 `view.setting` 覆盖 space 元数据，独立 ViewEditor 测试覆盖原生操作。
- GUI 2D/3D 手工导航复验沿用上一轮 P0 证据；本轮验收以完整 CI 与本轮运行测试为准，未重复手工录屏。
- 未合并分支，未推送运行版，未修改其他 view 或无关产品功能。
