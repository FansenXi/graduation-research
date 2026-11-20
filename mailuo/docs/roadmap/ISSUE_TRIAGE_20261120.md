# 编辑器问题分诊与测试取舍

更新于 2026-11-20。本页覆盖当前开放的脉络 Issues；状态以对应 Issue、PR 和独立验收为准，不因分类而自动关闭。先判断用户影响、真实材料及根因，再决定修改范围。真实材料需要保护原件；测试中不能解释的数据须明确报告，不能静默改写。

## 当前主线：用户明确要求或实际操作受阻

| 范围 | 关联 Issue | 处理 |
| --- | --- | --- |
| 空项目、图层内容与创建 | [#28](https://github.com/FansenXi/graduation-research/issues/28)、[#64](https://github.com/FansenXi/graduation-research/issues/64)、[#92](https://github.com/FansenXi/graduation-research/issues/92)、[#98](https://github.com/FansenXi/graduation-research/issues/98) | 验证新建、图层中的节点与连线、可见性和基本编辑入口；不同候选已通过的局部测试仍需在同一集成版本复验。 |
| 移动、自动布局与层操作 | [#24](https://github.com/FansenXi/graduation-research/issues/24)、[#83](https://github.com/FansenXi/graduation-research/issues/83)、[#84](https://github.com/FansenXi/graduation-research/issues/84)、[#81](https://github.com/FansenXi/graduation-research/issues/81) | 无预设坐标的合理排布、单个显示移动与可理解的图层切换均是常见场景。先核对现行版本，不因旧 Issue 保留 P1 标记就重复修已解决的问题。 |
| 记录、关系与撤销 | [#85](https://github.com/FansenXi/graduation-research/issues/85)、[#111](https://github.com/FansenXi/graduation-research/issues/111)、[#106](https://github.com/FansenXi/graduation-research/issues/106)、[#115](https://github.com/FansenXi/graduation-research/issues/115)、[#40](https://github.com/FansenXi/graduation-research/issues/40) | 删除与改接预览保留不相关对象和依据；画布、表单及复合操作按实际提交顺序撤销。优先接通可运行路径，再扩展剩余入口。 |
| 保存与项目恢复 | [#82](https://github.com/FansenXi/graduation-research/issues/82)、[#123](https://github.com/FansenXi/graduation-research/issues/123)、[#79](https://github.com/FansenXi/graduation-research/issues/79) | 保存副本、重开、来源与附件保留属于基本工作；现有快照的摘要与并发冲突应被检查。真实项目复制迁移保留身份和原件，不为未发布内部版本维护平行编辑器。 |
| 用户要求的操作覆盖 | [#86](https://github.com/FansenXi/graduation-research/issues/86)、[#29](https://github.com/FansenXi/graduation-research/issues/29)、[#43](https://github.com/FansenXi/graduation-research/issues/43) | 测试入口、GUI/CLI 共享命令与可复现验收服务于上述行为；测试数和代码覆盖不能替代操作体验。 |

## 已确认范围，按依赖接入或后续验证

- 复制关系与证据、剪切粘贴：[#97](https://github.com/FansenXi/graduation-research/issues/97)、[#96](https://github.com/FansenXi/graduation-research/issues/96)。先把同项目常用操作和统一历史接通，再验证跨层组合。
- 实例及跨项目导入：[#127](https://github.com/FansenXi/graduation-research/issues/127)、[#118](https://github.com/FansenXi/graduation-research/issues/118)。两个现有案例中确有大量重复 ID，默认批量分配目标身份并建立一次映射；相同 ID 或名称不会阻挡导入或自动合并。当前层相似对象的通用比较与融合另见 [#128](https://github.com/FansenXi/graduation-research/issues/128)。现有 [#122](https://github.com/FansenXi/graduation-research/pull/122) 保留作评审候选，先按[身份契约](../architecture/PROJECT_IMPORT_IDENTITY.md)整理，不继续围绕单个碰撞叠加补丁。
- 显示创建顺序、层间导航、关系显示身份：[#114](https://github.com/FansenXi/graduation-research/issues/114)、[#69](https://github.com/FansenXi/graduation-research/issues/69)、[#46](https://github.com/FansenXi/graduation-research/issues/46)。用户已确认导航和身份语义；先保证节点、连线、切层和保存可用。旧数据缺少可靠顺序时保留未知，不推测历史顺序。
- 可编辑属性、类型与语境：[#33](https://github.com/FansenXi/graduation-research/issues/33)、[#37](https://github.com/FansenXi/graduation-research/issues/37)、[#38](https://github.com/FansenXi/graduation-research/issues/38)、[#32](https://github.com/FansenXi/graduation-research/issues/32)。按用户实际操作和可配置属性逐项接入，避免先扩大通用架构。
- 来源与检索：[#56](https://github.com/FansenXi/graduation-research/issues/56)、[#54](https://github.com/FansenXi/graduation-research/issues/54)、[#45](https://github.com/FansenXi/graduation-research/issues/45)。保留版本化引文、隐藏原因和草稿冲突的要求，安排在基础编辑及保存稳定后的相应切片。
- 格式与导入：[#39](https://github.com/FansenXi/graduation-research/issues/39)。先检查真实项目及原件保留价值；可解释数据显式迁移到当前格式。不能安全解释的输入明确报告并保留原件。
- 有绕行方式的体验：[#117](https://github.com/FansenXi/graduation-research/issues/117)、[#77](https://github.com/FansenXi/graduation-research/issues/77)、[#12](https://github.com/FansenXi/graduation-research/issues/12)。按现有 P2 分诊和实测影响排期，不单独打断当前主线。

## 无效输入与合成边界

缺失必需类型、坏包、非法字段值、无效引用、未解决依赖和过期计划，应给出可理解的错误并保留原件或草稿。来源 ID 数组的对象元素目前没有真实案例支持，可以拒绝；已有合成反例保留为边界证据，不因此引入猜测式通用解析。未知扩展中的任意普通字符串不作为引用推断；如果不能确认如何安全迁入，应说明未处理内容或阻止该次操作。

已有测试失败时，先记录它覆盖的用户操作、实际输入、失败位置和历史数据风险。属于明确需求或真实典型数据的用例保留并修根因；不受支持的输入改为验证明确报错；与当前产品无关的合成情况暂缓或调整测试，并保留原始失败证据和原因。不得通过调整测试掩盖用户要求的功能缺口。

## 案例和长期工作

摆钟与希腊材料作为独立案例持续用于检验编辑器：[#7](https://github.com/FansenXi/graduation-research/issues/7)、[#20](https://github.com/FansenXi/graduation-research/issues/20)。研究路线、原始多 Agent 分工及历史 G1 记录 [#2](https://github.com/FansenXi/graduation-research/issues/2)、[#3](https://github.com/FansenXi/graduation-research/issues/3)、[#4](https://github.com/FansenXi/graduation-research/issues/4)、[#5](https://github.com/FansenXi/graduation-research/issues/5)、[#6](https://github.com/FansenXi/graduation-research/issues/6)、[#16](https://github.com/FansenXi/graduation-research/issues/16)、[#55](https://github.com/FansenXi/graduation-research/issues/55) 留作背景和后续产品验证，不并行重启完整专题研发。诊断模式 [#9](https://github.com/FansenXi/graduation-research/issues/9) 保留为研发工具，优先级服从当前基础编辑器与数据安全。
