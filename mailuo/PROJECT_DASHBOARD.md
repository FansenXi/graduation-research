# 脉络项目仪表盘

更新于 2026-11-20。v1.0 编辑展示器冻结候选在 [PR #36](https://github.com/FansenXi/graduation-research/pull/36) 集成。研发任务见[里程碑](https://github.com/FansenXi/graduation-research/milestone/1)和[集成看板 #2](https://github.com/FansenXi/graduation-research/issues/2)。选题报告第一阶段要验证可扩展的研究知识组织与连续探索，研究者与学习者的任务分别取证。

## 当前编辑器核查

本轮以两层样例核对用户对画布内容的疑问：两层各自的节点显示与关系分支均能绘制和选取，隐藏一层后另一层保留；来源可从关系详情读取。空工作区也已用记录表单创建两个节点，在画布上连线，新增图层，并验证刷新及 ZIP 导入恢复。[双层截图](docs/acceptance/evidence/two-layer-content/authored-layer-branch.png) · [空工作区截图](docs/acceptance/evidence/layer-content-current/blank-project-two-layers.png) · [两层画布测试](sw/tests/browser/authored-layer-canvas.cjs) · [空工作区测试](sw/tests/browser/layer-content-creation.cjs)。这些检查覆盖示例中的行为；真实层深和项目文件保存仍待完成。

图层列表候选现在区分当前编辑层和显隐，并可展开查看每层的节点及关系名称；独立验收在二维、三维检查了选层、显隐、跨层多选、各层相机恢复和显式映射。独立复验发现的排序失败已在 `16b3bf0` 修复，并核对了排序与撤销前后的显示实例、关系、来源和映射。同一对象在两层出现时，二维相机会对准实际选中的显示实例。列表中的内容暂为清单，项目索引与画布/检查器的同步选择仍待做。独立检查也发现初始画面有节点被搜索框遮挡，平移后可操作。[接线测试](sw/tests/browser/layer-list-integration.cjs) · [预览导航回归](sw/tests/browser/authored-layer-navigation.cjs) · [界面截图](docs/acceptance/evidence/layer-list-integrated/layer-list-3d.png) · [验收 PR #93](https://github.com/FansenXi/graduation-research/pull/93) · [后续范围 #98](https://github.com/FansenXi/graduation-research/issues/98)。

删除节点的预览内核、画布建点构件与项目容器分别经 [#90](https://github.com/FansenXi/graduation-research/pull/90)、[#95](https://github.com/FansenXi/graduation-research/pull/95)、[#94](https://github.com/FansenXi/graduation-research/pull/94) 合入 [#80](https://github.com/FansenXi/graduation-research/pull/80) 的候选分支。版本化待补全关系、新版工作区容器及直接引文清理的内核分别合入 [#99](https://github.com/FansenXi/graduation-research/pull/99)、[#102](https://github.com/FansenXi/graduation-research/pull/102)、[#105](https://github.com/FansenXi/graduation-research/pull/105)。相应删除界面和跨重开撤销仍需接线；V3 工作区中的剪切目前会被拒绝。

画布直接建点已通过二维、三维独立操作检查：从空工作区点击空白处创建默认类型节点，在第二层再创建，核对点击位置、取消、撤销重做及刷新恢复。独立检查发现首次建点撤销后会留下空视图；修复 `3d406a9` 后，隐式空视图和原有显式空视图均通过撤销、刷新和重做对照。当前作者图层仍处于深度 0 的平面。[二维截图](docs/acceptance/evidence/canvas-create-app/canvas-create-2d.png) · [三维截图](docs/acceptance/evidence/canvas-create-app/canvas-create-3d.png) · [用例](sw/tests/browser/canvas-create-main.cjs) · [独立验收 PR #93](https://github.com/FansenXi/graduation-research/pull/93)。

项目文件的独立检查确认容器资源往返和多种失败恢复；在 Node 文件适配器中已实际复现最终检查与替换之间的外部修改被覆盖，备份只有最初基线；浏览器句柄替身也复现了同类窗口。两种写回都只能标为乐观检查，App 需要提供保留原件的安全副本路径并说明风险；不能声称完整冲突保护通过。[验收 PR #93](https://github.com/FansenXi/graduation-research/pull/93) · [项目文件 #82](https://github.com/FansenXi/graduation-research/issues/82)。

当前主要未完成项：P1 图层深度、跨层落点及正式画布接线 [#81](https://github.com/FansenXi/graduation-research/issues/81)；P1 项目容器与保存界面 [#82](https://github.com/FansenXi/graduation-research/issues/82)；P1 节点删除与待补全关系的界面接线 [#85](https://github.com/FansenXi/graduation-research/issues/85)，以及 V3 工作区的剪切。旧版读取器会保留但忽略无版本门禁的层深字段，可能以错误深度打开；层深正与未冻结的 V3 协议统一，并验证真实旧项目的复制迁移。[#104](https://github.com/FansenXi/graduation-research/pull/104) 仍待调整。图层中节点与标签过小仍影响阅读。仓库提交钩子缺少 `tools/engineering_quality.py`，该工程检查没有运行；不能用提交成功代替构建和测试。

`fd55c9c` 的隔离工作树在配置本机 Edge 和 Playwright 后重跑编辑器运行时门禁：303 项通过、0 项失败、4 项 TODO，退出码为 2，门禁仍未通过。浏览器驱动已登记为开发依赖；本机没有 npm，尚未执行 `npm ci`。[完整记录](docs/acceptance/evidence/editor-gate-fd55c9c.txt)；该结果不覆盖后续合入的 #107 及尚未完成的主界面功能。

## 当前里程碑

实机反馈指出空工作区缺少可发现的连线入口、节点移动与画布拖动难以区分，以及首次添加图层会让原内容难以找回。下一批功能从空项目建点、连线、移动和切回图层0开始。画布工具、默认空类型、图层书签和分批验收已整理为[编辑器功能设计稿](docs/design/EDITOR_AUTHORING_DESIGN.md)。

项目容器与半三维场景进入属性设计。继续复用 V2 工作区载荷，补项目清单、每层深度及位置、节点和边的显示属性。现有表单的字段校验、按名称引用和事务作为图形编辑及 CLI 的共同基础。设计稿分别记录当前能力与待开发接口。[项目文件](docs/design/MLPROJ_PROJECT_FORMAT.md) · [场景属性](docs/design/EDITOR_SCENE_PROPERTIES.md)

本轮确认图层之间可以有表达历史含义的跨层边，并可沿边双向导航。同项目复制的节点引用同一对象，跨项目副本独立。复制多层子集时，每个来源层分别选择目标层，默认新建。编辑通过图层浮窗切层，文件只在显式保存时写回。旧项目共享关系及引文的迁移规则仍需设计及验收。[设计稿 PR #80](https://github.com/FansenXi/graduation-research/pull/80)

当前优先核对空项目中节点、边和图层的增删改查、选择、多选、移动、复制、剪切、粘贴、撤销与保存重开。复杂跨层和多角色组合排在基础操作之后。[基本操作设计](docs/design/EDITOR_BASIC_OPERATIONS.md)及[基础操作验收](docs/acceptance/EDITOR_BASIC_OPERATIONS_ACCEPTANCE.md)是待实现和验证的目标，不代表已通过实机验收。

首个闭环仍是“移动一个节点显示到另一图层”：先完成并验证跨层关系的呈现与导航依据、真实图层纵深和关系规则，再核对一次撤销、文件安全保存与新进程重开，最后按约定做界面操作验证。复制选区的现有代码作为后续工作保留；在移层依赖明确后继续扩展复制、删除和改接。具体未完成项见 [#81](https://github.com/FansenXi/graduation-research/issues/81) 和[操作契约](docs/architecture/EDITOR_OPERATION_CONTRACT.md)。

两层样例的节点、关系及隐藏后恢复通过浏览器检查。空项目通过记录表单以默认类型建点、画布连线、新增空图层、隐藏后重新显示图层0、刷新及 ZIP 导入新工作区的对照也已运行。画布直接建点的入口和行为尚待检查；该检查也没有切换当前编辑图层或验证相机聚焦。这些行为、`.mlproj` 保存和独立验收仍待完成。图层边界不清晰，节点与标签偏小。[检查记录与截图](docs/acceptance/LAYER_CONTENT_CHECK_20261120.md)。命名快照的 [P1 #79](https://github.com/FansenXi/graduation-research/issues/79) 仍打开，本轮未复测；快照导出恢复和冻结不能按已通过处理。另有历史集成流程状态不一致，见[集成记录核查](docs/acceptance/INTEGRATION_GOVERNANCE_AUDIT_20261120.md)。

现状走查发现空项目需先定义类型才能建点和建线，Ctrl 多选没有保留原选择，直接拖动节点会带动画布；添加第一个作者图层后，原节点可搜索但当前层不显示。删除参与者的现有命令会因关系引用而阻止删除。[实测与截图](docs/acceptance/EDITOR_BASIC_BASELINE_20261120.md)。接下来先定义接口、编写内核和 CLI 的独立预期测试，再实现基础操作；图形专项验收放在功能齐备后。

首个「移动节点的一次显示」的[接口契约](docs/architecture/EDITOR_OPERATION_CONTRACT.md)和独立预期测试已写出。测试先行阶段编译通过，目标命令未实现导致六项失败；两项文件和版本场景为待完成，范围断言对错误移动另一处显示的合成变异有效。[红灯记录](docs/acceptance/evidence/basic-operations-20261120/move-contract-red.txt)。这些结果不是功能验收结论。

本轮已接入显示实例移动的内核预览、CLI 和图层面板，并为默认节点、默认关系与首层内容保留增加实现。空项目首次建点会生成图层0；在已有图层中建点、建线会指定目标图层，数据和显示在一次操作中提交、撤销。图层投影和本地会话恢复已有代码测试，前端类型检查及构建通过，图形操作尚未重新实测。[基础任务 #64](https://github.com/FansenXi/graduation-research/issues/64)

已接入画布节点的 Ctrl 多选、选中数量提示、同层节点批量位移和移动工具；选择状态以显示实例区分同一对象在不同图层的出现。画布增加连线工具，依次点选同层的起点和终点可创建待分类关系。选择规则、指针输入、拖动取消、连线事务和批量位置命令已有单元测试，实际画布操作与反馈仍待验证。

复制选区已接入“复制到图层”面板及内核预览：同项目节点引用原对象，完整选中的关系产生独立副本，仅复制两端都选中的层间映射。新图层可复制已识别的样式；同一对象已在目标层时可选择复用显示或保留两次显示。不同对象同名并选择合并、关系带引文或样式未知时，旧面板暂时阻止提交。提交前检查原图、视图和引文是否变化；快捷键、跨项目复制和面板中的引文复制仍未完成。

[关系引文复制 #97](https://github.com/FansenXi/graduation-research/issues/97) 的工作区事务共用 0.5.2 和 0.5.3 版本分派：完整选中的普通或待补全关系复制时保留其角色缺额、来源版本、引文定位和证据，原关系与原引文不变。项目文件重开和单独保存的事务历史已做数据测试；事务尚未接入面板、CLI 或项目会话的统一历史。已有目标层复制继承目标层规则，保留可安全迁移的源显示及分支显式覆盖；未知样式仍阻止提交。跨项目复制需另行设计对象与来源身份、附件和跨文件事务。

当前旧格式将关系作为共享数据，局部关系编辑及其迁移仍需实现。`.mlproj` 安全保存与持久化跨层关系规则有两项待实现测试。移动工具的真实浏览器行为尚未验证，现有新建事务的撤销边界不代表所有操作已有统一历史，当前不能冻结。

独立复核发现 [P1 #81](https://github.com/FansenXi/graduation-research/issues/81)：移层后的关系分支可在投影中保持端点和来源，但尚不能据此确认跨层显示或沿关系导航；当前作者图层深度均为 0。预览已接入逐条图层变化和角色，界面待验。[复核证据](docs/acceptance/MOVE_LAYER_AUDIT_20261120.md)。

现有作者图层投影内核支持节点显示和关系分支，2026-11-20 重跑投影及作者图层命令测试分别为 14 项、13 项通过。它们不能证明完整的图形编辑流程已可用。基础门禁 B10 要求节点和关系在图层中可见、可选；新增图层后可选中原层并聚焦、继续编辑，保存重开后保持。显隐测试不能代替选层和聚焦验证。

已确认移动节点显示至其他层时预览并保留相关关系；删除多角色关系中的节点只清理与该节点直接关联的参与及分支，其他参与者和关系内容保留。若删除后必需角色不足，其不完整状态的持久化及校验仍需设计。

接续 DSH 阶段工作。作者图层与版本化交换已合入集成候选，两份真实领域包完成从 CLI 导入、浏览器编辑、保存到导出恢复的独立对账。[图层 PR #61](https://github.com/FansenXi/graduation-research/pull/61) · [交换 PR #63](https://github.com/FansenXi/graduation-research/pull/63)

候选首页提供新建、导入和继续编辑。画布可选中节点后编辑、删除或点选新位置，图层可创建、改名、调整顺序和删除。关系可按名称选择参与者及来源，可分别编辑共享关系和移除当前分支。内部 ID 随创建生成，引用和修改通过名称选择。位置与旧引用已经过独立浏览器对账，相关改动已合入集成候选。完整的导入与手工重建对照留到冻结前。[体验 #64](https://github.com/FansenXi/graduation-research/issues/64) · [合入 PR #67](https://github.com/FansenXi/graduation-research/pull/67) · [操作清单](docs/acceptance/EDITOR_HANDOFF_20261120.md) · [最终可用性验收](docs/acceptance/EDITOR_FINAL_USABILITY.md)

引文已合入集成候选。主画布可查旧版、核对新位置、按摘录登记及导出恢复。旧工作区可创建支持正文版本的副本，从首页按名称分别打开副本或原件。独立测试确认系统自动匹配与人工确认可区分。共享引文编辑和本地统一版本历史仍待验。[P05 #56](https://github.com/FansenXi/graduation-research/issues/56) · [引文 PR #68](https://github.com/FansenXi/graduation-research/pull/68) · [复现步骤](docs/acceptance/CITATION_V2_HANDOFF.md)

当前候选的通用层间对应可按名称设置。沿下层探索后，滚轮缩小按当前对应返回，“总体”只调整当前图面的观察范围。真实二维、三维复验覆盖落点及历史返回。重叠关系可用名称、图层与角色分别查询，诊断模式用于查看内部身份和运行参数。[层间导航 PR #70](https://github.com/FansenXi/graduation-research/pull/70) · [缩放 PR #73](https://github.com/FansenXi/graduation-research/pull/73) · [键盘查线 PR #74](https://github.com/FansenXi/graduation-research/pull/74) · [诊断 PR #75](https://github.com/FansenXi/graduation-research/pull/75)

普通浏览器工作区的命名快照通过独立操作验收。可预览差异、恢复到新工作区、撤销重做，并从首页继续原工作区；快照 ZIP 可通过菜单导入到独立工作区。Windows Edge 的桌面回归通过摆钟、望远镜与第谷入口、证据查看及跨尺度返回，含桌面视口的模拟双指。390 × 844 视口中未能在限定时间出现摆钟证据链接，手机验收保持在后续队列。[快照 PR #76](https://github.com/FansenXi/graduation-research/pull/76) · [浏览器验收](docs/acceptance/EDITOR_FREEZE_MATRIX.md)

快照预览在自动保存前后连续操作时可能重复提示过期。等待保存后可以继续，原件与草稿均可保留。该问题列为 P2。[#77](https://github.com/FansenXi/graduation-research/issues/77)

同名材料可以在概览显示名称，在细节或选中时加入日期、收信人、来源等字段。独立 Edge 验收确认同一对象的两次显示可分别调整，三维视口边缘标签可读，选中面板补充完整文字。[节点样式 PR #78](https://github.com/FansenXi/graduation-research/pull/78)

当前 P1 是命名快照的命令行完整性。通用编辑入口可能更新快照的正文却保留原有摘要，需要阻止产生无法恢复的输出。线条字段规则与抛物线手工重建终验仍待完成。[#79](https://github.com/FansenXi/graduation-research/issues/79)

关系线样式已在生产二维和三维通过独立选取、单分支加粗及 ZIP 重开，合并引文后的生产构建复跑通过。运行证据含同一端点重叠分支、单项覆盖、错误输入、撤销和共享数据对账。后续补节点字段标签、交叠线图形辨识及三维遮挡。[关系样式 PR #71](https://github.com/FansenXi/graduation-research/pull/71)

层间对应可按名称选择上下层显示，读者能从新的细节焦点回映，并通过历史返回。中心已在二维和三维跑通按钮路径，独立验收与滚轮行为逐项记录。[层间对应 #69](https://github.com/FansenXi/graduation-research/issues/69) · [导航 PR #70](https://github.com/FansenXi/graduation-research/pull/70)

首个冻结候选按[功能需求与原型清单](docs/roadmap/EDITOR_FREEZE_REQUIREMENTS.md)和[UI 与交互验收规范](docs/design/EDITOR_FREEZE_INTERACTION.md)验收。首要依赖是从空工作区建立任意类型的网络、GUI 与 CLI 的编辑等价及纯文本包恢复。当前画布候选已用摆钟和阿基米德论证跑通关系点选及来源核查的部分步骤。[草稿 PR #27](https://github.com/FansenXi/graduation-research/pull/27) 将共享关系、显示与分支的区分及五项补充场景纳入原型。F09 节点样式和标签、F10 局部固定布局已纳入冻结范围。各原型的实现和证据见[冻结验收记录](docs/acceptance/EDITOR_FREEZE_MATRIX.md)。

[P01 #28](https://github.com/FansenXi/graduation-research/issues/28) 已通过独立 Edge 验收。从空工作区建立自定义类型和多角色网，保存刷新，并在隔离工作区恢复。纯类型包和无预设视图的手写数据也可打开。切换数据时保留三维画布。[候选 PR #30](https://github.com/FansenXi/graduation-research/pull/30)。

[P02 #29](https://github.com/FansenXi/graduation-research/issues/29) 首切片已对账同一文本基线经 GUI 和 CLI 更新记录、关系与来源后的结果。[候选 PR #31](https://github.com/FansenXi/graduation-research/pull/31)。

[P02 #33](https://github.com/FansenXi/graduation-research/issues/33) 已复验类型发布和显式迁移的共享执行。GUI 与 CLI 从同一输入修改字段后，受影响记录及引用一致。CLI 失败批次保留原输入，GUI 的撤销、重做通过。[候选 PR #34](https://github.com/FansenXi/graduation-research/pull/34)。

[P02/P07 #32](https://github.com/FansenXi/graduation-research/issues/32) 独立 Edge 复验通过。一个包中的两份作者视图可分别打开，切换沿用三维画布，保存和反复导出恢复后顺序与坐标一致。此结果作为按视图 ID 修改布局及后续样式隔离的输入基线。[候选 PR #35](https://github.com/FansenXi/graduation-research/pull/35)。

[P02/F10 #37](https://github.com/FansenXi/graduation-research/issues/37) 现可固定当前作者视图的节点位置，导入新记录后保持原固定点，解除后可自动布局。独立三维和 GUI/CLI 对账通过，包括保存失败回退与撤销重做；实际摆钟专题的固定、刷新、ZIP 重开与撤销通过。[布局 PR #41](https://github.com/FansenXi/graduation-research/pull/41)。

[P02 #38](https://github.com/FansenXi/graduation-research/issues/38) 完成网页专题提交与 CLI 的独立对照。两端保存同一摆钟修改后，活动专题及档案一致，浏览器写入失败后可继续编辑。CLI 可查询操作参数并从标准输入读取工作区或命令。[专题 PR #48](https://github.com/FansenXi/graduation-research/pull/48) 与 [CLI PR #44](https://github.com/FansenXi/graduation-research/pull/44)。

[P06 #40](https://github.com/FansenXi/graduation-research/issues/40) 验证旧会话恢复、撤销后从旧节点继续编辑及反复重开均生成新的图版号。失败事务保留内容、历史与重做栈。跨进程提交和未保存草稿仍待集成。

[P07 #39](https://github.com/FansenXi/graduation-research/issues/39) 已独立复验含两份视图、来源和专题档案的 JSON 与 ZIP 往返，以及两份真实包的分片和索引审计。真实包的索引可在临时副本重建。转换拒绝悬空引用、校验和错误和有损输出。[交换 PR #47](https://github.com/FansenXi/graduation-research/pull/47)。

V0.4 仓库存档样本迁移在新目录保留原始字节和逐 ID 映射。E 对照 67 个对象、94 条关系和 7 项来源，既有目录保护通过。样本的生产出处仍待确认，旧工作区归档无法装入新增的原件附件。[迁移 PR #49](https://github.com/FansenXi/graduation-research/pull/49)。

[P06 #45](https://github.com/FansenXi/graduation-research/issues/45) 的共同目录通过双进程竞争、失败回退和幂等重试复验。E 在 Edge 三维验证同时保留 CLI 改动与网页草稿，同字段冲突须明确选择，较新的外部修改会使旧选择失效。普通工作区的 IndexedDB 保持原值。共享入口当前支持修订已有关系。[存储 PR #50](https://github.com/FansenXi/graduation-research/pull/50) · [网页 PR #52](https://github.com/FansenXi/graduation-research/pull/52)。

命名快照可从网页或 CLI 建立、预览和恢复。独立复验覆盖关系、两个作者视图、语境及其版本。并发提交使旧预览失效，重新预览后恢复成新版本，较新提交和原包均可查。[快照 PR #53](https://github.com/FansenXi/graduation-research/pull/53)。

关系显示的独立投影身份、三维汇合点和端点高亮已通过组合复验。作者图层的读写、画布点选一次显示、视图与分支样式隔离仍在开发。[关系身份 #46](https://github.com/FansenXi/graduation-research/issues/46)。

[P05 #56](https://github.com/FansenXi/graduation-research/issues/56) 的引文核对内核经独立复验。同页段落换序、重复候选及同版本的文本冲突均不会在目标页产生误导高亮。此测试使用合成文本，来源版本持久化和浏览器旧版阅读仍待接入。[引文 PR #58](https://github.com/FansenXi/graduation-research/pull/58)。

[P05 #54](https://github.com/FansenXi/graduation-research/issues/54) 在真实二维和三维画布复验搜索原因和临时定位。连续定位与退出保留选中、相机、专题、研究单元、视角和导航，IndexedDB 与导出资源保持原值。作者层隐藏随图层集成复验。[搜索 PR #60](https://github.com/FansenXi/graduation-research/pull/60)。

用户已批准 P07 版本化无损交换。工作线先用两份真实目录包核对来源资源和原件恢复，再接入浏览器完整保存与编辑后的重建。关系显示和分支身份的画布复验同步推进。[版本化交换决定](docs/decisions/002-versioned-workspace-exchange.md) · [关系显示 #46](https://github.com/FansenXi/graduation-research/issues/46) · [交换 #39](https://github.com/FansenXi/graduation-research/issues/39)。

基础编辑器候选已复验无预设坐标、单点覆盖与视图撤销，补充三类导入、关系与来源编辑及专题视角。两案使用独立工作区取证。[基础编辑器候选验收](docs/acceptance/BASE_EDITOR.md)。编辑器尚在开发和验收阶段。

摆钟与精密计时。由数学力学进入制造、工匠及航海测量，切换研究过程与人物视图，核查来源，并从当前活动回到对应宏观区域。

| 黄金体验路径 | 当前状态 |
| --- | --- |
| 摆钟与精密计时 | 桌面可新建、修订与恢复专题，并从摆钟进入合同证据，缩回航海与经度。真实触屏和最终冻结候选回归待验。 |
| 望远镜研究 | 浏览器回归覆盖进入专题、通信来源、缩回和返回。完整研究者编辑及桌面与触屏门禁待验。 |
| 第谷—开普勒 | Edge 二维和三维通过专题、参考书目、星表计算、对数落点及显式返回。导出资源不变，书目状态仍为待核查。逐条史料核对和编辑验收待补。[PR #57](https://github.com/FansenXi/graduation-research/pull/57) |

## 构建、数据与演示

[基线 PR #8](https://github.com/FansenXi/graduation-research/pull/8) 提供独立 worktree。Node 直接执行核心编译与 9 组运行测试，Web 类型检查与三入口构建通过。Python 10 项通过。原包审计 67 对象、94 关系、7 来源、8 分片。三专题迁移预检 135 对象、172 关系、15 来源、36 成员。依赖来自原工作目录，干净安装待验。

[独立验收 #5](https://github.com/FansenXi/graduation-research/issues/5) 在 Edge 生产预览验证三条调试接口回映。实际专题冒烟卡在片段标题或证据状态。演示版本用 PR #8 对应构建，以 Vite preview 打开 /?pack=history-seed。可分享部署、截图基线、录屏、真实双指和用户任务仍待验。

## 主线、阻碍与后续队列

- P1 契约依赖。#3 已有端点校验和回归测试草稿 [PR #10](https://github.com/FansenXi/graduation-research/pull/10)，待独立验收；#7 按相同引用契约交付首个活动、角色与来源。P1 为当前里程碑阻碍，未发现 P0。
- P1 产品验收。#4 接通按当前焦点回映和证据；E 在 #5 区分测试前置条件与实际行为，再按摆钟完整流程验收。冒烟的两次诊断未包含实质修复。
- P2 后续。大型图谱和 ELK 加载见 [#12](https://github.com/FansenXi/graduation-research/issues/12)。保留 V0.5 十一项和三个新增专项门禁各自的验证状态。
- P1 诊断基础设施 [#9](https://github.com/FansenXi/graduation-research/issues/9)。[PR #11](https://github.com/FansenXi/graduation-research/pull/11) 在 Edge 验证二维和三维节点及关联关系诊断。关系从节点面板选择，直接点选连线与截图权限尚待验证或实现。
- P3 后续。与任务无关的装饰及细部统一按批处理。#6 保留会影响活动层次、标签与方向感的视觉任务。

## 决策、下阶段与审批

先交付摆钟完整体验，其他两条路径先准备资料与回归用例。接口冻结按 C/D → B/A → F → E 执行。[研发与验收规范](docs/roadmap/R1.md) 记录交接及对照实验。

下阶段用同包比较常驻三维和二维为主过渡，再评估语境手填与候选结构的审阅成本。两项对照均待运行。等摆钟通过独立验收后再推广。当前没有待用户审批事项。若对照导向重大产品体验调整，或需要改变历史事实语义及核心协议，由 F 先提交选项与证据。

## 更新规则

F 在里程碑开始和结束、出现 P0/P1、关键延期、重要架构决定或待审批事项时关联 Issue、PR 和验收证据并更新本页。常规提交在 Issue 内跟踪。

## 产品路线补充

R1 以研究者在编辑器中完成摆钟资料导入、记录与语境建构、跨骨架连接、探索、版本修订、领域包导出与独立恢复为完整门禁。完整验收待执行。R2 用望远镜通信与制造争论检验编辑器通用性，R3 用第谷—开普勒检验 Agent 建议的净收益。见[长期产品路线](docs/roadmap/PRODUCT_DIRECTION.md)与[R1 七项验收](docs/roadmap/R1.md#摆钟案例构建与产品验收)。

## G1 切片审计

里程碑沿用原编号 1。[A 建立脉络](https://github.com/FansenXi/graduation-research/issues/15)先推进结构化编辑与摆钟史料。[B 探索](https://github.com/FansenXi/graduation-research/issues/13)复用已有分层投影和证据面板，真实宏观入口到证据仍待验。[C 扩展](https://github.com/FansenXi/graduation-research/issues/14)已有调试接口回映证据，完整领域包独立恢复及浏览器导航仍待验。

A 已在 Edge 通过修改摆钟标题、新增研究单元、保存并立即刷新，核对更改仍在。快速刷新暴露的延迟写入竞态已改为专题保存等待 IndexedDB 提交。指定版本恢复、成员与阅读路径表单、独立导出往返仍待实现或验证。模型继续使用现有语境与事实图分离契约。后续 G2 复用，G3 候选关联，G4 Agent 辅助构建。

[模块边界](docs/design/G1_BOUNDARIES.md)与[空间运动规范](docs/design/SPATIAL_INTERACTION_V0.1.md)已登记。Motion Lab 独立运行并经用户评审后再接入正式图谱。

摆钟种子现含科斯特承接乌得勒支塔钟改装、塔钟、参事会和合同文献。条款保留 source_claim。Edge 运行确认：打开既有摆钟专题，新增研究单元，引用改装活动，保存并刷新后仍可读取该引用。社区资料完整覆盖、指定版本恢复和新工作区往返仍待验。

G1-A 浏览器增量验收：Edge 中编辑摆钟专题、引用塔钟改装活动、保存刷新、导出 ZIP，再用默认公共骨架启动独立浏览器工作空间并导入。恢复了版本 3 的标题、第四研究单元及活动引用；导入显示 139 条对象。修正了应用启动异步加载可能覆盖用户刚导入工作空间的竞态，复验通过。仍需核对领域组织资源、逐项数据等价性及指定旧版本恢复。

G1-A/C 归档增量：领域组织加入 ZIP 和本地缓存，工作空间恢复优先使用归档中的组织；旧归档允许缺省此资源。归档契约测试逐项对照对象、关系、来源和组织。ZIP 中现有研究语境继续通过语境校验。指定版本恢复待实现。
G1-A 阅读组织：表单可新增路径、添加研究单元、调整或移除步骤。Edge 验证摆钟路径增补并重排，导出后在独立工作空间恢复顺序。
G1-B 入口：选中公共骨架的摆钟与精密计时节点后，可通过该节点的关联入口直接打开专题概览。Edge 二维和三维均通过概览检查，二维进一步验证放大后出现乌得勒支合同来源链接。实体触屏、三维证据及实际跨区回映仍待验。
G1-C 二维回映：Edge 中从摆钟骨架入口进入专题，选中航海计时与船体摇摆并缩回，落在航海与经度，状态栏保留回映轨迹。显式返回专题入口恢复摆钟与精密计时。三维实操和实体触屏待验。
G1-C 三维鼠标复验：从摆钟入口打开专题，滚轮进入证据层，查看乌得勒支合同链接，选航海计时与船体摇摆并反向滚动。原算法停在摆钟入口；现由两个渲染器共用语境宏区决策，三维返回航海与经度并保留摆钟→航海活动导航路径。实体触屏待独立验收。
G1-A 指定版本恢复：专题快照随 IndexedDB、JSON 和 ZIP 保存；历史快照导入时校验结构，恢复时再核对现有事实引用。Edge 在独立浏览器工作区导入摆钟 ZIP，把版本 2 恢复为 4，再把版本 3 恢复为 5，重排的阅读路径仍在。核心与 Web 类型检查、语境 8 项和归档等 33 项通过。
G1-A/C 创建和扩展：Edge 从空白创建乌得勒支塔钟改装专题，引用现有活动和合同出处，设置两个宏观锚点及制造单元的返回区域，保存刷新后验证阅读路径和来源。选改装活动缩小实际回到工匠制造。新增的关系为导航配置，历史记录保持原身份。
G1 独立桌面复验：E 复验创建与保存、ZIP 与指定版本恢复、二维和三维回映，四条均通过。仓库用例 sw/tests/browser/g1.cjs 需要本机 Edge 与可解析的 playwright-core；MAILUO_BASE_URL 指向开发服务，MAILUO_BROWSER_EVIDENCE 可保存四张真实截图。集成见 PR #18。实体触屏、目标 GPU、运动录屏和其他案例完整回归待验。
Motion Lab #16：独立 /motion-lab.html 首版有三层、14 节点、真实透视沿指针推进、连续反向、视场／速度／层距与镜头重置。Edge 已验证穿越与回退并保存实际截图。三固定场景、双指、录制重放、用户评审及正式接入待做。
Motion Lab #16：双指输入共用指针射线推进。Edge 通过 CDP 模拟双指向外、向内，验证偏离屏幕中心的锚点和反向位移。实体触屏仍待验。
Motion Lab #16：可记录指针输入及逐帧相机位置，导出版本化 JSON，重播按记录时间恢复设置与轨迹。Edge 核对输入和帧数量，并验证镜头复位后重播达到记录终点。重播采用已观察相机帧；跨会话导入、三套固定场景和用户评审待完成。
Motion Lab #16：Edge 新浏览器工作空间加载导出的轨迹 JSON，按原参数重播到相同终点。结构错误的归档被拒绝并保留此前有效轨迹。
Motion Lab #16：增加单一进入、多宏观锚点、微观移动后跨区返回三个固定场景。Edge 验证多锚点标示，选航海试验后反向滚轮返回航海与经度；轨迹帧随相机位置保存场景导航状态。目标设备、用户体验评审与正式接入仍待完成。
G1-C 模拟触屏：产品二维画布在 Edge 的双指缩小输入下，由航海活动回映航海与经度，显式返回恢复摆钟入口。用例加入浏览器套件。该证据为 CDP 模拟，实体触屏仍待验。Motion Lab 三场景已同步 PR #18。
Motion Lab #16：Edge 录制三维画布从宏观进入研究活动、切到航海试验并缩回航海与经度。sw/tests/browser/motion-lab.cjs 支持按与 G1 浏览器套件相同的环境变量生成 WebM 和终点截图。录屏供用户评审，实体触屏与目标 GPU 待验。
G1-C：Edge 三维 CDP 模拟双指张开进入证据层，查看乌得勒支合同链接，选中航海活动，再收拢回到航海与经度。已纳入可复跑套件并保存截图。二维和三维鼠标回归也通过；实体触屏未验。
G1 生产复验：发现首屏 3D 相机尚未就绪时进入专题会丢失推进，入口现等待空间画布就绪。已重新构建，Edge 生产预览下全部 G1 浏览器用例及 Motion Lab 录制通过。实体设备操作见 docs/acceptance/G1_DEVICE.md，结果仍待实机。
G1 生产性能基线：复跑发现相机首次稳定前仍存在重取景竞态，调试就绪信号改为等待相机完成取景，显式缩放保护用户动作。完整套件通过。Edge 157 无头、1440×900、Intel Iris Xe / ANGLE D3D11 上，三维滚轮和模拟捏合样本各为 49、78 帧，p95 帧间隔均 13.6 ms，均未观测到浏览器长任务。开始退出输入到宏区目标选定约 238／491 ms，包含输入序列与脚本观测，不等同端到端输入延迟或镜头完全停止。原始记录由浏览器套件可选输出。
G1 通用性生产回归：Edge 二维用同一入口从望远镜进入磨镜和观测专题，核对皇家学会 EL/A/5 馆藏来源，选择木星观测后缩小到望远镜天文观测，显式返回恢复望远镜。已加入 G1 浏览器套件；这项回归覆盖共享入口、证据与回映，G2 的完整案例重建另行验收。
G1 默认入口回归：原领域包工作台显示“打开摆钟等研究专题”，切换领域包保持用户显式选择的渲染器。Edge 从默认领域包进入摆钟专题再回映航海与经度，二维键盘和模拟双指均通过。原工作空间与种子包仍分别保存。
G1-A：研究者可通过表单给研究单元成员引用已有关系。Edge 新建塔钟专题并选用合同记录关系 seed:mb04:8，保存刷新后仍能读到同一关系 ID。正式专题引用经语境验证，历史关系保持原值。
G1-A 成员重组：表单可移动已有成员，保持成员 ID、历史对象、证据引用与阅读步骤；有原片段归属时提前显示移动影响。Edge 把合同活动移入履约核查，保存刷新后核对归属与关系引用，再缩小回到新单元所设工匠制造；全套浏览器回归通过。
Motion Lab #16：增加镜头阻尼和独立的前景、背景淡出参数。参数写入轨迹文件；Edge 在新工作空间导入并重播，确认阻尼 90 ms、前景 0.62、背景 0.31 均恢复且镜头终点一致。Web 类型检查通过。
Motion Lab #16：镜头倾角和朝向可调，滚轮射线使用当前相机投影及旋转。Edge 以倾角 6°、朝向 12° 检查推进方向并跨会话恢复角度和终点；类型检查通过。
Motion Lab #16：切层阈值和滞回可调，层级状态与连续透视和淡出分别更新并记录到轨迹。Edge 验证短反向在滞回带内保留专题，越过退出阈值后再回到宏观。跨会话重播和多锚点场景回归通过。
Motion Lab #16：独立调节焦平面距离和双指灵敏度。Edge 检查焦平面改变画布像素但相机坐标和语义标签保持稳定；轨迹跨会话恢复这两个参数。模拟捏合回归通过。焦平面以图层透明度表达，真实景深后处理仍未接入。
Motion Lab #16：增加默认关闭的 Three.js 景深后处理，强度与焦平面随轨迹；控件和层级文字位于画布外。Edge 检查开启后实际画布像素变化、层级标签清晰，并在新会话重播恢复景深值。正式图谱沿用当前渲染策略。
Motion Lab #16：生产浏览器用例现同时检验跨区录屏、景深改变画布、相机姿态与阈值等参数跨工作空间重播、损坏轨迹拒绝。Edge 生产预览与四入口构建均通过。
G1 移动视口生产复验：Edge 模拟 390×844 视口，三维面板打开时仍可双指进入合同证据、选航海活动并缩回航海与经度。截图发现宏观成员伽利略被展开为微观空间锚点，现投影适配只生成细节成员的空间锚点，共享历史对象仍在专题。全套复跑通过，三维视图无锚点警告。
G1-B 证据阅读：证据层显示主张的原文定位，并可展开已引用的关系类型及其角色对象。Edge 对照塔钟合同第 77 页说明与改装活动、合同文献两端，浏览器全套通过。
G1-B 摆钟补入“作坊协作与技术传播”单元。1657 年作坊合同抄录支持约翰·弗罗曼蒂尔与科斯特的缔约、工作地点和报酬约定。编者对“秘密”有多种解释，跨国传播路径仍待考证。两个领域包镜像审计一致，142 对象、179 关系、17 来源、27 分片。见[合同正文与编者注](https://www.dbnl.org/tekst/huyg003oeuv17_01/huyg003oeuv17_01_0004.php)。
G1-A/C 浏览器归档完整性：用产品 UI 导出原始、编辑后和版本恢复后的摆钟 ZIP，逐项核对 Schema、对象、关系与来源，确认专题确实改动。另将含非空领域组织的原领域包导入种子工作区并再次导出，组织结构逐字节一致。Edge 生产套件通过，运行归档用例前需构建 TypeScript 内核。
G1 A、B、C 的可复验证据及剩余门禁见[验收证据](docs/acceptance/G1_EVIDENCE.md)。
G1-A/B 渐进展开编排：表单可标记专题内的研究活动。Edge 新专题复验显示，塔钟改装活动在活动尺度出现，所引用合同对象到证据尺度才出现。设置经保存刷新保留，历史对象属性未写入。
G1-C 导入耐久性：工作空间验证并写入 IndexedDB 后才显示已导入。Edge 跨语料导入后立即刷新，再导出比较历史和非空组织，均一致；损坏 ZIP 导入被拒，当前数据保留。完整浏览器套件通过。
G1-C 异常恢复复验：保持 ZIP 容器及校验有效，仅把专题成员的历史对象改为不存在的 ID。Edge 拒绝导入并提示缺失记录；刷新后重新导出的历史、专题和版本快照仍逐项一致，完整生产浏览器套件通过。
G1-C 三维显式返回复验发现捏合后的画布点击抑制可能吞掉 HUD 返回按钮。现抑制仅适用于画布手势目标。Edge 生产套件验证滚轮、桌面模拟双指和手机视口双指均先回映航海与经度，显式返回后镜头落到原摆钟锚点。
G1-C 新对象扩展：独立 Edge 工作空间通过记录和关系表单创建测试活动与候选关系，再添加研究单元、设活动尺度和工匠制造锚点。实测缩小回到工匠制造，重新导出后候选关系仍为 inference。测试数据只在隔离工作空间生成。全套生产浏览器回归通过。
G1-C 扩展闭环：测试新建活动、候选关系和返回锚点从 UI 导出，在独立默认工作空间导入并刷新后再次导航回工匠制造。前后历史与专题逐项等价，完整生产套件通过。

G1-B/C 阅读路径（PR #18，0ec7cb8）：学习者可从专题阅读路径直接打开研究单元。Edge 开发服务运行完整 G1 浏览器套件通过，验证先显示活动后显示证据、二维及三维从航海焦点缩回航海与经度、显式返回摆钟入口，并覆盖望远镜导航回归。三维桌面用例按两个滚轮事件跨越语义退出阈值。新提交的独立复验已派发，实体触屏及运动体验评审待验。

G1-B/C 阅读路径已通过 E 独立桌面复验和中心 Agent 的生产构建回归，见 [G1 验收证据](docs/acceptance/G1_EVIDENCE.md)。实体触屏、目标设备性能与空间运动评审待验。

G1-A 来源导入已通过独立复验和生产浏览器回归。新来源保留链接和页码，以待核验状态进入来源目录，可引用于专题并随 ZIP 在独立工作区恢复。证据与设备复验构建见 docs/acceptance。

2026-11-19 恢复 G1 主线。手机真机验收进入后续队列。来源导入、专题编辑、ZIP 恢复与跨骨架导航已有桌面生产环境独立证据。当前集成评审关注二维和三维在同一摆钟路径上的方向感、证据阅读与返回反馈。
