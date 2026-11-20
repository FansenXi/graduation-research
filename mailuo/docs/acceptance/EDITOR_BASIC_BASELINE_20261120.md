# 基础编辑操作现状：2026-11-20

这是接口设计前的现状记录，不是编辑器验收通过报告。走查使用独立端口和合成数据，没有打开或修改历史项目。应用源码取自 `6512f94`；它与当时集成候选 `3e38dd8` 的 `mailuo/sw` 没有文件差异。手工走查使用 Windows Chrome 157，自动选择检查使用 Edge 157、1440×900 视口。

| 项目 | 实际结果 | 证据与范围 |
| --- | --- | --- |
| 新建空工作区 | 首页可进入空工作区。既有自动化用例验证空工作区保存、刷新及导出后仍为空。 | [自动测试结果](evidence/basic-operations-20261120/empty-workspace-results.json)；这是旧行为回归，不代表 B01 通过。 |
| 无类型新建 | 空工作区点击「记录 → 创建新记录」，提示「先选择记录类型」。 | [节点截图](evidence/basic-operations-20261120/00-node-without-type.png)；先手工建类型后可以通过表单新建两个节点。 |
| 无类型建线 | 有两个节点但未创建关系类型时，「关系 → 建立关系」提示「先选择关系类型」。 | [关系截图](evidence/basic-operations-20261120/01-relationship-without-type.png)；未验证建线工具。 |
| 节点单选 | 用画布单击节点后，操作区显示该节点的名称和移动入口。 | [单选截图](evidence/basic-operations-20261120/06-single-select.png)；边和图层选择未在本轮逐项验证。 |
| 同层多选 | 用 `Ctrl` 点第二个节点后，界面只显示后点选的节点，原选择被替换。 | [多选截图](evidence/basic-operations-20261120/07-control-click.png) · [观察数据](evidence/basic-operations-20261120/selection-observation.json) · [复现脚本](evidence/basic-operations-20261120/basic-selection.cjs)。 |
| 节点移动 | 直接拖动画面中的已选节点时，两个节点随画布一起移动。通过「移动节点 → 在画布点选新位置」可以固定单个节点。 | [拖动前](evidence/basic-operations-20261120/02-before-drag.png) · [拖动后](evidence/basic-operations-20261120/03-after-drag.png)。 |
| 首次添加图层 | 保存新图层后画布显示零个节点，原节点可以搜索到，但搜索结果注明当前视图没有该对象的显示。 | [新图层](evidence/basic-operations-20261120/04-layer-created-nodes-not-visible.png) · [搜索原节点](evidence/basic-operations-20261120/05-node-found-but-not-in-layer.png)。未观察到数据被删除。 |
| 删除参与者 | 以合成多角色关系直接调用当前命令引擎删除一个参与者，报 `record referenced by relation relation:letter`。当前保护测试通过，但它验证的是阻止删除，尚未实现用户确认的“仅清理该参与者、保留其余关系内容”。 | [期望行为测试](evidence/basic-operations-20261120/delete-participant.mjs)目前失败；现有 `node tests/runtime/workspace-deletion.test.mjs` 通过。GUI 删除未做实机验收。 |
| 复制、剪切、粘贴 | 本轮在选中节点操作区没有看到这些入口。快捷键和图层复制行为尚未完成测试。 | 不推断其余入口或内核全部不存在；按基础验收 B07、B08 继续验证。 |

在 `mailuo-v1-named-node-styles/mailuo/sw` 运行 `node node_modules/typescript/bin/tsc -p tsconfig.build.json` 编译通过，再运行上述删除保护测试通过。预期行为测试使用的是编译后的同一命令引擎。合成数据的预期不以被测预览函数生成。复现脚本记录了当次 Windows 依赖路径和端口，换环境需调整路径。

后续以[基础操作验收表](EDITOR_BASIC_OPERATIONS_ACCEPTANCE.md)为准，先定义行为契约并写独立预期的测试，再实现相应操作。现有前端的后续专项测试等基础操作完成后开展；真实历史案例的手工重建仍留在冻结前。
