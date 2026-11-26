# 脉络项目仪表盘

> 本文件保留 2026-11-23 的阶段记录；当前主线、运行版和验收状态以[项目状态](PROJECT_STATUS.md)为准。

更新于 2026-11-23。当前工作以可上手的多层网络编辑展示器为目标，完成基础操作、项目保存与独立验收后再冻结 v1.0。集成候选为 [PR #80](https://github.com/FansenXi/graduation-research/pull/80)，最终合入链还包括 [PR #36](https://github.com/FansenXi/graduation-research/pull/36)；当前没有正式冻结或发布。

本工作树从本地 `d72f90a` 继续，该提交包含 [#125](https://github.com/FansenXi/graduation-research/pull/125) 的项目迁移及 [#126](https://github.com/FansenXi/graduation-research/pull/126) 的部分统一历史候选。它们尚未完成独立整体验收；以下既有记录属于各自注明版本的证据，不代表本工作树的全部行为已通过。

[#129](https://github.com/FansenXi/graduation-research/issues/129) 的代码提交 `9b3f8f3` 已通过指定操作链的[独立验收](docs/acceptance/evidence/editor-depth-20261120/QA_REPORT.md)：从主页用画布创建节点、连接、切层、在第二层建点并在新浏览器上下文中重开项目；两层深度、相机和关系端点经核对。候选已提交草稿 [#130](https://github.com/FansenXi/graduation-research/pull/130)，使用临时基线供审阅，依赖的项目迁移和统一历史尚待验收及正式集成。连续快速建点可能需要等待图层布局准备，尚未评价等待时长。项目文件原地保存和编辑器其余基本操作仍待分别验收；本工作树尚未因此成为冻结基线。

[#85](https://github.com/FansenXi/graduation-research/issues/85) 的 V3 单节点删除预览、关联清理、撤销重做和过期预览保护已在代码提交 `d5ff68f` 通过[独立操作验收](docs/acceptance/evidence/editor-node-delete-cache-20261121/QA_REPORT.md)。批量删除、单次显示移除及关系单独删除另行推进。

导入工作区编辑后，统一历史缓存可能因项目外壳标记被误当成会话正文而无法重开；原始输入与缓存证据已保留。[#131](https://github.com/FansenXi/graduation-research/issues/131) 按[缓存恢复设计](docs/design/PROJECT_CACHE_REOPEN_20261121.md)在同一提交修复，普通编辑和撤销后重开、只读及来源缺失保护已通过独立复验。

[#132](https://github.com/FansenXi/graduation-research/issues/132) 的打开项目编辑后下载副本、资源和来源保护修复提交为 `4020b4a79489813ecce7b110651a5528b3814154`。[独立验收](docs/acceptance/evidence/project-copy-recovery-20261123/copy-4020/QA_REPORT.md)通过了指定的改名、删除、撤销重做、导入、跨标签冲突与只读场景；该版本连续保存后，刷新选择刚保存的项目恢复仍因来源摘要不匹配而失败，缓存保留，问题列为 [#136](https://github.com/FansenXi/graduation-research/issues/136)。

[#136](https://github.com/FansenXi/graduation-research/issues/136) 的修复提交为 `32a30dbf7d7aef96dda9d5f3d21f0f17f600a96f`。[独立验收](docs/acceptance/evidence/project-copy-recovery-20261123/saved-32a30/QA_REPORT.md)通过连续保存后以原件、已保存版本和备份恢复，以及普通下载版本、导入副本恢复、错误来源拒绝、只读、外部冲突和写入结果未知等所测场景；项目附件及其他资源保留。两次验收的保存均使用浏览器 OPFS 模拟句柄和文件选择测试夹具，系统原生选择器与真实磁盘权限尚未验收。已准备摘要只证明输出经过登记，不代表保存或下载成功。

[#134](https://github.com/FansenXi/graduation-research/issues/134) 的关系引用分两批完成所选场景：第一批 `0ac2ec1` 支持创建时选择引用已有关系或新建独立关系；引用后关系内容同步，各图层的显示位置与线条样式独立，系统不自动在其他图层创建关系显示。[第一批独立验收](docs/acceptance/evidence/relation-reference-20261123/reference/QA_REPORT.md)核对了二维和三维引用、候选选择、共享编辑、局部样式、历史及项目副本重开。第一批对已有显示参与者的修改采用临时阻止，第二批已按下述方式接续。

第二批 `d0fe478` 支持修改共享关系参与者：各层有唯一对应显示时改接原分支；缺失或有多处显示时由作者逐项选择或暂不显示。关系和受影响的视图作为一次操作撤销重做，过期预览拒绝提交。[第二批独立验收](docs/acceptance/evidence/relation-reference-20261123/participants/QA_REPORT.md)通过了所列改接、选择、移除、并发和引用回归；浏览器操作基于开发专项扩充断言，另有独立编写的命令层检查。旧 `relation-reconnect.test.mjs` 完整运行结果为 19/20：开发报告称同一失败在基线存在，独立验收未复跑基线。系统原生文件选择器尚未验收。[设计及证据索引](docs/acceptance/evidence/relation-reference-20261123/README.md)。

该关系候选依赖项目副本草稿 [#137](https://github.com/FansenXi/graduation-research/pull/137) 及其上游 #133、#130、#125 和 #126；这些候选尚未正式集成。所测场景的独立验收不代表完整编辑器已验收。

## 当前已验证的操作

- 两层样例的节点和关系均能在实际画布上显示、选中并查看关系来源。隐藏一层不会删除另一层的内容，重新显示后仍可操作。[双层截图](docs/acceptance/evidence/two-layer-content/authored-layer-branch.png) · [画布测试](sw/tests/browser/authored-layer-canvas.cjs)。
- 空工作区可以通过记录表单创建两个节点，在画布上连接，增加空图层，隐藏并恢复第一层；刷新及 ZIP 导入后的样例数据经过对账。[操作截图](docs/acceptance/evidence/layer-content-current/blank-project-two-layers.png) · [测试](sw/tests/browser/layer-content-creation.cjs)。
- 图层列表能选择当前编辑层、分别控制显隐、调整顺序、改名和展开层内内容清单。二维、三维分别复验了选层、相机位置恢复和已有显式导航映射；清单中的条目尚不能直接同步选中画布对象。[集成测试](sw/tests/browser/layer-list-integration.cjs) · [独立验收 #93](https://github.com/FansenXi/graduation-research/pull/93)。
- 画布建点支持点击空白输入名称、自动生成内部身份、在选中层创建、取消及撤销重做；二维、三维测试核对了位置、切层与刷新。首次建点撤销后保留原空视图状态的修复也已独立复验。[二维截图](docs/acceptance/evidence/canvas-create-app/canvas-create-2d.png) · [三维截图](docs/acceptance/evidence/canvas-create-app/canvas-create-3d.png) · [测试](sw/tests/browser/canvas-create-main.cjs)。
- 二维与三维中启用移动工具后可拖动指定显示；同一对象在另一图层中的显示、关系和来源在测试中保持不变，取消下一次拖动不产生部分修改。顶部撤销未能用于此次拖动，见下方 P1。[拖动测试与截图 #116](https://github.com/FansenXi/graduation-research/pull/116)。

这些证据分别覆盖所述场景。节点、关系和图层的所有基础操作、统一撤销、项目保存重开及完整可用性仍需联合验收。

关系选区复制内核现已共用 0.5.2 与 0.5.3 工作区事务：普通和待补全关系的角色缺额、来源版本及引文可在复制中保留。项目文件重开与独立保存的事务历史已有数据测试；面板、CLI 和项目会话统一历史仍待接线。跨项目复制还需明确对象与来源身份及附件处理。[复制事务 #109](https://github.com/FansenXi/graduation-research/pull/109)。

## 当前阻碍与主线

| 优先级 | 问题与处理 |
| --- | --- |
| P1 | 本候选主画布两层实际深度与切层操作已通过 #129 独立验收；草稿 #130 的依赖尚待验收集成。显示创建顺序、项目控件及其他画布操作仍须分别验证。 |
| P1 | 主界面项目打开、独立缓存、附件恢复和模拟句柄保存已在上述指定场景独立验收；系统原生文件选择器、真实磁盘权限和完整集成仍待验证。早期 [#112](https://github.com/FansenXi/graduation-research/pull/112) 测试宿主的只读问题见[验收记录](https://github.com/FansenXi/graduation-research/blob/fdb96225d07d5d9a4a7f48eb7c69f4f20ace96a2/mailuo/docs/acceptance/independent-pr112-3aca59c/README.md)。 |
| P1 | 单节点删除的主界面预览和统一历史在 `d5ff68f` 的指定场景已通过独立复验；多选删除内核候选 [#108](https://github.com/FansenXi/graduation-research/pull/108) 的界面接线另行推进。 |
| P1 | [#132](https://github.com/FansenXi/graduation-research/issues/132) 和 [#136](https://github.com/FansenXi/graduation-research/issues/136) 的指定项目副本与恢复场景已在各自提交独立验收；候选依赖集成与系统原生文件选择器仍待验证。 |
| P1 | 二维和三维中拖动节点后顶部撤销仍禁用；二维进一步证实先改名再拖动时，顶部撤销会撤掉较早的改名并保留新位置。图记录与视图历史需要按实际操作顺序统一，重做和跨重开边界仍待验证。[#115](https://github.com/FansenXi/graduation-research/issues/115) · [红灯测试 #116](https://github.com/FansenXi/graduation-research/pull/116)。 |
| P1 | 移动显示、复制、剪切、改接等操作需要统一版本化工作区事务，并完成 GUI、CLI、撤销及文件恢复的联合验证。图层深度实现不得覆盖统一复制事务或待补全关系。 |
| P2 | 初始画面中节点与标签偏小，搜索控件可能遮挡节点，可先平移操作。搜索选中并编辑共享节点后直接拖动会误报不可见，重新单击具体显示可绕行 [#117](https://github.com/FansenXi/graduation-research/issues/117)。按批次改善这些体验；真实手机、实体双指和目标设备性能留待后续。 |

普通文件写回的最终检查与替换之间已经在测试中复现外部写入被覆盖的窗口；现有机制属于乐观检查。主界面需要清楚提示并提供保留原件的安全副本路径，不能声称已具备完整的并发保护。[项目文件 #82](https://github.com/FansenXi/graduation-research/issues/82) · [独立验收 #93](https://github.com/FansenXi/graduation-research/pull/93)。

## 构建与验收

隔离工作树在提交 `fd55c9c` 上配置 Edge 和 Playwright 后运行完整编辑器运行时门禁：303 项通过、0 项失败、4 项 TODO，退出码 2，门禁尚未通过。[完整记录](docs/acceptance/evidence/editor-gate-fd55c9c.txt)。该结果不覆盖此后合入的 #107、#108 或尚未接线的界面。

候选 `ea39ad2` 重跑得到 328 项通过、1 项失败、4 项 TODO；失败时并行运行的测试触发 Windows `R6016` 线程资源不足。将失败的 `workspace-pack.test.mjs` 单独低负载重跑后通过；完整门禁仍保留失败结果，后续集成稳定后错峰复跑。[原始日志](docs/acceptance/evidence/editor-gate-ea39ad2.txt)。

[#110](https://github.com/FansenXi/graduation-research/pull/110) 的精确头 `5fe499a` 完整门禁得到 354 项通过、1 项失败、4 项 TODO，失败同样出现 Windows `R6016`，失败项单独重跑通过；完整门禁仍未通过。[完整门禁](docs/acceptance/evidence/editor-gate-pr110-5fe499a.txt) · [单项复测](docs/acceptance/evidence/editor-gate-pr110-5fe499a-workspace-pack.txt)。

浏览器驱动已登记为开发依赖；本机没有 npm，尚未执行干净安装。仓库提交钩子因当前工作树缺少 `tools/engineering_quality.py` 而未运行。系统原生文件选择器、真实触屏和断电或网络文件系统上的保存行为尚未实测。

冻结前保留一次完整可用性验收：导入同一主题的项目，观察画面；再从空项目用图形操作重建，比较项目数据并记录操作成本。该测试按用户要求在基础功能具备后执行，不作为反复回归用例。[最终验收](docs/acceptance/EDITOR_FINAL_USABILITY.md)。

## 产品与数据边界

项目、历史知识、研究组织和交互呈现分别维护；同一项目中对象可在多个图层出现，每次显示和关系分支具有可区分的身份。图层内的网络和跨层语义映射都需要可见、可选、可追溯；编辑态由图层列表切层，预览态才沿有效映射跨层。自动布局可分配坐标，人工位置可覆盖。

现有希腊材料与钟表材料分别作为案例工作，不能把两者强行组合成默认项目。历史主张、来源和研究组织可以继续演化，不以现有材料固定模型。编辑器、真实案例及后续 Agent 辅助能力共享数据契约并持续联合验证。[产品路线](docs/roadmap/PRODUCT_DIRECTION.md) · [基础操作设计](docs/design/EDITOR_BASIC_OPERATIONS.md)。

旧工作区和真实史料文件保留原件；项目格式变更经显式版本化迁移并验证可恢复性。用户已批准版本化无损交换，未发布的内部快照不作为无限兼容承诺。

## 后续与决定

当前按依赖集成项目打开与缓存隔离、统一复制事务、层深和节点删除界面，继续验证系统原生文件操作与关系引用等操作。需要改变研究方向、历史数据语义、不可逆协议或公开未授权资料时提交用户决定；当前没有额外待批准事项。

旧仪表盘中的阶段记录完整保存在[历史记录](docs/roadmap/PROJECT_DASHBOARD_HISTORY_20261120.md)；其中状态反映记录时点，不能代替本页的当前状态。
