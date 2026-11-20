# V3 图层深度和导航接线

## 格式与迁移

本分支将图层深度和 `mailuoRelationCompletion` 一同纳入尚未发布的工作区 `0.5.3`。图层的 `mailuoLayerDepth` 是 `{format:'mailuo-authored-layer-depth', version:1, depth:number}`；数值以世界坐标表示，必须为可由 JSON 保留的有限数值。没有该字段的图层维持深度 0。读取 V3 时校验已占用字段，未知版本或错误数值报错并保留原件。

0.5.1 和 0.5.2 项目通过明确的复制流程迁移；不调整旧图层的位置。0.5.1 可先调用项目容器转换，容器保留原始输入字节，再将生成的 0.5.2 工作区显式迁移到 V3。迁移遇到旧数据中已经占用 `mailuoLayerDepth` 或 `mailuoRelationCompletion` 的字段时停止，由使用者先解决冲突。带深度字段的 V3 工作区不能无提示降级为 V2，即使该字段的数值为 0；待补全关系同样阻止降级。保存、转存应写入新位置并保留原件。

已检查的摆钟和希腊几何两个案例均为 0.5.1，已在临时副本上完成项目容器转换、V3 ZIP 导出和重开，原文件及项目中保存的原始字节保持不变。这个检查范围不包括浏览器 IndexedDB 或其他未找到的项目。

| 原始案例文件 | SHA-256 |
| --- | --- |
| `_work/integration/case-review-20261119/timekeeping/clock-workspace.json` | `3eed27b59b1d569de5acbe2dd7e3b0bd985011f2a1d1f5aae49fd54a3fe24d7f` |
| `_work/integration/case-review-20261119/greek/quadrature-workspace.json` | `ab1b774dbfb4022285bb20ab95f93b673dcd862e3d6b2346dd2675a7b5977ee3` |

旧构建 `8b9167f` 和 `2ba7bd1` 遇到 0.5.2 中的同名未知字段时会原样保留，但投影仍为零；它们拒绝 0.5.3。内部早期 V3 构建 `90c2082` 接受 0.5.3 且忽略该字段。它是未发布开发快照，不具备最终 V3 的层深能力，必须换用实现最终协议的构建；不能把这些快照当成已经发布且能够安全读取层深的客户端。

`migrateWorkspaceV2ToV3`、`migrateWorkspaceV3ToV2` 和 V3 归档与 `#99` 的待补全关系实现共用一个版本边界；项目容器读写依赖 `#102`。此前批准的版本化无损交换原则仍适用：显式迁移、旧版拒绝新版本、原始输入可恢复。本分支没有增加 0.5.4。

## 图层和投影

- `createEmptyV3Workspace(id)` 创建新的空工作区。`createAuthoredLayerWithDepth(config, layer, {spacing?})` 只规划一个新图层。默认间距为 5.5 世界单位：首层为 0，以后从现有最小深度再减少 5.5；已有层和侧栏顺序不变。`planNewWorkspaceLayer` 支持从空视图创建首层，并保存当前完整会话基线，GUI 再通过 `stageNewWorkspaceLayer` 在基线未变化时暂存操作；持久化方仍需对跨标签页或跨进程的并发写入做原子版本检查。用户仍可显式设置相同深度。
- 在透视相机垂直视角 40°、1920×1080、相机距离 30、点位 x=10 的数值样例中，5.5 的深度差约对应 76.6 像素的水平投影差；视轴上的点重合。这个数值用于审查默认尺度，实际可辨识度仍随相机位置、缩放、节点布局和遮挡变化，不能视为所有场景都不重叠。
- `layer.depth.set` 和含新深度的 `view.setting` 只在调用方确认当前会话来自已校验 V3 时启用，旧工作区的同名未知字段不被解释或改写。旧工作区仍可操作原有图层。V3 新层的 GUI 接线需要使用上述规划器，而不是直接向数组追加未带深度的图层。
- `captureWorkspaceProjection` 同步冻结编辑会话后验证其可保存的工作区，返回该会话的图、视图、格式版本、呈现配置和工作区原始资源。`useVersionedAuthoredCanvas(scope, workspace, revision, selectedId, revealLayerId?)` 使用同一次冻结结果并对异步布局做过期检查；调用方传入编辑修订，使原地修改图的事件也能触发新捕获。仅 V3 投影读取持久深度，临时 `layerDepths` 仍可按图层 ID 覆盖；显示、隐藏和侧栏重排不改变深度。
- `parseWorkspace`、`parseWorkspaceArchive`、本地缓存、命名快照、`materializeWorkspace` 和 `encodeWorkspaceArchive` 保留 V3 版本、待补全关系、来源及引文。`createV3WorkspaceCopy` 是 V2 到 V3 的显式副本入口。来源与引文编辑先校验真实 V3，再调用资源命令并重新校验 V3。
- 统一的 `planWorkspaceSelectionCopy`、`commitWorkspaceSelectionCopy`、`restoreWorkspaceSelectionCopy` 在校验 V3 后传递层深能力，将新图层、完整或待补全关系、显示、样式和引文一同暂存。复制到新 V3 图层前，调用方须用 `createAuthoredLayerWithDepth` 或显式指定深度；缺失或损坏时预览返回冲突。复制引文保留其自身核验状态，该状态不代表整条关系或全部来源均已核验；参与者尚未全部选中的关系仍留在原处。

主界面尚需切换到版本化 hook，接入新层规划、项目副本和 V3 图事务入口。当前 `serializeWorkspace` 仍是供现有编辑路径使用的 V1 投影；不能把含待补全关系的投影交给只接受 V1 的 `prepareWorkspaceBatch`。项目控件和 App 接线不属于本分支修改。

## 目标选择与显示创建顺序契约

`resolveAuthoredLayerNavigation` 根据当前显示、显式映射和有效关系分支查找另一层；关系本身不自动提供上下语义。调用方仅在图、schema 和证据来自同一已验证 V3 快照时传入 `allowIncompleteRelations:true`；通过 marker 和角色校验的待补全关系，可沿实际保留的跨层分支双向导航。目标层存在编辑相机缓存时由 `planAuthoredEditingLayerSwitch` 优先恢复缓存。首次进入存在多个候选时，调用方提供每个候选已记录的 `creationOrder`，函数选择最小序号。序号缺失或重复时返回待选择；历史返回由 `AuthoredLayerNavigationHistory` 恢复实际访问点。

创建序号的完整记录机制尚待实现，应由统一工作区事务拥有，覆盖以下入口：

| 入口 | 分配规则 |
| --- | --- |
| 表单和画布新建 | 用户确认创建时，为新显示分配新的序号；草稿、预览和取消不占用已提交顺序。 |
| 复制 | 每个新显示取得新序号，不能继承源显示的序号。批量复制若没有真实的逐项先后，应返回待选择，或在提交前由明确的批量创建规则赋予顺序，不能读取原数组顺序冒充历史。当前 `copy-selection.ts` 克隆原显示的未知字段，接入序号前必须专门剔除来源序号。 |
| 剪切和移层 | 当前剪切是移动同一个显示的身份，保留其原序号；若未来支持跨工作区新建副本，则按新显示分配。 |
| CLI、文件导入与迁移 | 原有真实序号通过校验后保留；没有序号的旧显示继续未知，不由位置、侧栏顺序、UUID 或导入数组反推。跨工作区复制需明确分配新身份及顺序，原始文件保留。 |
| 显式视图编辑 | 不允许调用者凭覆盖整个视图伪造、复用或改写已有显示的序号；新增显示须走同一创建契约。未知顺序的既有显示仍可编辑。 |

序号分配与显示、图数据及工作区修订必须一次性提交。事务比较完整基线和目标视图，冲突时重新读取并规划；两个并发创建不能基于相同基线同时得到已提交的相同序号。撤销、重做、删除、复制、失败重试和跨进程重开均需验证唯一性及相对先后。持久计数和撤销历史的边界仍需与现有“首次建点撤销后恢复原有空视图”契约共同设计，不能为补序号静默修改旧数据。

## 验证

运行 `node node_modules/typescript/bin/tsc -p tsconfig.build.json` 后，运行：

```text
node --test tests/runtime/authored-v3-layer-depth.test.mjs tests/runtime/authored-v3-web-workspace.test.mjs tests/runtime/authored-v3-camera-spacing.test.mjs tests/runtime/authored-layer-navigation.test.mjs tests/runtime/clipboard-cut.test.mjs tests/runtime/layer-workspace-session.test.mjs
```

`tests/runtime/authored-v3-real-compat.mjs` 接收 `MAILUO_OLD_8B_SW`、`MAILUO_OLD_2BA_SW`、`MAILUO_OLD_V3_SW` 和两个 `MAILUO_REAL_CASE_*` 路径，运行真实旧读取器和案例副本检查。浏览器测试 `tests/browser/authored-v3-session.cjs` 使用独立 Vite 端口、Playwright 和 Edge，检查 V3 图层投影、缓存、来源引文及快照。自动测试未替代最终主界面的交互验收。
