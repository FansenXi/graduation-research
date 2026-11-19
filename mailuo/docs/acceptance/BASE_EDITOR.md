# 基础编辑器候选验收

候选基于 [画布选点 PR #22](https://github.com/FansenXi/graduation-research/pull/22)。使用现有知识事务、视图事务及 ZIP 协议。历史数据、领域包和核心 Schema 保持原样。

| 测试 | 操作与结果 |
| --- | --- |
| 无预设坐标 | 分别复制《抛物线求积》和钟表工作区，删除 16 和 14 个细节坐标，保留宏观骨架。独立 Edge 在二维和三维验证各节点位置互异，实际点击可选中代表节点。 |
| 自动排布与人工覆盖 | 固定位置在视图中单独记录，自动邻居避开固定点。独立浏览器检查四组场景的保存、刷新、ZIP 回读、撤销及知识数据逐项等价。二维另验证 ELK 重排、解除单点固定、重做。 |
| 编辑与导入 | 验证 JSON Schema 预览后发布新类型，无法映射的约束报告字段位置。原有类型走显式迁移。实例导入可预览记录、来源及带角色关系，悬空引用整批拒绝。验证普通表单的记录、来源和关系编辑、撤销及 ZIP 往返。 |
| 专题视角 | 新建、重命名、选择研究单元及移除视角。推荐路径随视角筛选，全部视角可恢复完整专题。Edge 二维复验保存、刷新和知识快照等价。 |

## 复跑与问题定位

在 `sw` 编译内核并启动候选应用，然后运行 `node tests/browser/basic-editor.cjs` 和 `node tests/browser/g1.cjs`。设置 `MAILUO_BASE_URL` 指向应用，并安装可用的 Edge 与 `playwright-core`。核心回归包含 `context.test.mjs`、`local-layout.test.mjs`、`spatial.test.mjs` 与 `schema-import.test.mjs`。两个独立案例的输入生成与浏览器用例分别在 [希腊 PR #23](https://github.com/FansenXi/graduation-research/pull/23) 和 [钟表 PR #25](https://github.com/FansenXi/graduation-research/pull/25)。

[原点重叠 #24](https://github.com/FansenXi/graduation-research/issues/24) 来自既有三维适配按视图坐标筛细节记录。缺位置的记录能进语义投影，却未参加布局。修复使布局按稳定 ID、专题成员、语义锚点及分层策略分配位置。二维兼容画布同样为无位置节点分配坐标。作者固定坐标先占位，恢复自动位置由视图事务处理。三维选点复验等待节点层级展开到位，避免拿运动途中上一帧的位置点击。

本记录覆盖桌面对照与测试设备。实体触屏、密集网络的性能与构图、统一 MotionLab 主画布以及两条案例的完整主线验收仍需另外取证。通过后再决定编辑器冻结提交。
