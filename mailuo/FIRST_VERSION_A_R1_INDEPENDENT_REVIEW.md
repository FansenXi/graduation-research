# First Version A R1 独立代码审查

- 仓库：FansenXi/graduation-research
- 分支：mailuo
- 审查基线：First Version A 实现 5a3c509
- 审查时间：2026-12-11
- 结论：R1 开发自测通过；独立验收暂不通过，需先处理下列两个实现缺口并补齐证据。

## 一、已确认的远端状态

当前 mailuo HEAD 为 2c7df36a35c1390641b8cf8ccd38001a66e77ca1。

R1 代码提交为 5a3c509，CLI/MCP Schema 断言提交为 7a75539。R1 报告已经位于 mailuo/FIRST_VERSION_A_R1_REPORT.md。

## 二、实现缺口 P1-1：selected 标签没有真正走同一 renderer placement 链路

文件：apps/web-react/src/spatial/interaction/AuthoredEdgeLabels.tsx。

函数组件 AuthoredEdgeLabels 的每帧处理把 pending 明确过滤为非 selected 标签：

pending.filter(item => !item.label.relationSelected)

因此 selected relation 或 selected curve 标签不会进入 placeEdgeLabels，也不会消费 preferred 的运行时候选。它们后续没有 placement 时被标记为 unresolved。

文件：apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx。

AuthoredEdgeFieldHandle.update 虽然用 layout t 计算 selected 曲线的初始 labelPoint，但 selectedLabelBoxes 逻辑随后会根据其他 selected 标签改写 y，并重新 unproject 到 world position。这样最终的标签世界位置可能不再对应 layout t；layoutPlacement 字段仍保留原 t，造成字段和真实位置不一致。

现有浏览器测试只覆盖未选中的 arrow 标签，没有覆盖 selected curve、selected role label、多个 selected 标签重叠和节点障碍。

### 必须修改

1. AuthoredEdgeFieldHandle.update：selected 曲线的最终 world position 必须保持 authoredCurvePoint(..., layoutT)；不能用 selectedLabelBoxes 改写世界坐标。
2. AuthoredEdgeLabels：selected 标签也必须有明确的 placement 来源。若不让它们进入直线 placeEdgeLabels，就必须让 field 的曲线点作为 layout-preferred 来源，并把多标签堆叠放到 DOM 偏移层，不能改变 field 的世界锚点。
3. 新增真实浏览器测试：选中同一 display 的多个 branch，断言每个标签最终位置仍对应同一个 layout t，并检查 data-placement-source 不是 unresolved。

## 三、实现缺口 P1-2：refineAuthoredLayout 的最终 edge placement 仍受 graph.edges 输入顺序影响

文件：packages/spatial-engine/src/authored-layout-refinement.ts。

函数 refineAuthoredLayout 已经创建按 renderId 排序的 orderedEdges，但最终发布 edgeLabelPlacements 的循环仍然是：

for (const edge of graph.edges) { ... }

该循环会读取此前累积的 edgeRects，并把已放置标签纳入后续 score。因此 graph.edges 顺序改变时，后续 edge 的候选可能改变。当前 authored-spatial.test.mjs 只反转手工构造的 placement Map，没有重新运行 refineAuthoredLayout，不能证明布局本身对输入数组顺序确定。

### 必须修改

把最终发布 edgeLabelPlacements 的循环改为按 renderId 排序的 orderedEdges。所有会读取此前 edgeRects 的稳定排序路径都必须使用同一个 orderedEdges。

新增测试：对同一 view、snapshot 和 labelMetrics，分别用原始 graph.edges、renderId 逆序和随机顺序运行 refineAuthoredLayout；断言每个 renderId 的 t/side 完全一致。

## 四、证据缺口 P1-3：报告声称的原子性断言没有全部落到测试

文件：tests/runtime/local-project-authority.test.mjs。

当前 manual→auto 拒绝测试断言了 workspace 和 revision，但没有深比较：

- history 的 past/future；
- external receipt；
- preview 对象是否仍存在且可以用 true 继续 commit；
- failed commit 前后 session 状态。

因此报告中“workspace/revision/history/receipt/preview 全不变”的说法超过了当前测试证据。代码的 guard 位置看起来正确，但独立验收不能把代码阅读当成已执行证据。

### 必须修改

在缺省确认和明确 false 两次失败后分别保存 authority snapshot，深比较 workspace、revision、history、receipt 和 preview；随后使用同一个 preview、同一个 requestId、confirmManualLayout=true 成功提交，证明失败没有消耗 preview。

## 五、边缘实现缺口 P1-4：legacy fixed-only 状态可绕过确认

文件：packages/view-engine/src/authored-layer-layout.ts 与 tools/local-project-authority.mjs。

authoredLayerLayoutMode 对没有显式 mailuoLayoutMode 的 legacy layer 只检查 position；如果节点只有 fixed:true 而没有 position，它会把图层判断为 auto。随后 planAuthoredLayerLayout(auto) 会删除 fixed，但 previewLayerAction 不返回 requiresConfirmation。

这与“根据实际是否删除作者状态确认”的规则不一致。现有测试只覆盖 legacy 有 position。

### 必须修改

确认条件不能只依赖 beforeMode === manual。只要 set-layout(auto) 会移除任一 node.position 或 node.fixed，就必须生成 requiresConfirmation；至少补 legacy fixed-only 回归测试。若产品决定 fixed-only 不属于作者状态，也必须先由模型校验拒绝该非法状态，不能静默删除。

## 六、字体证据强度不足

源码已经使用 authoredRelationLabelFont，但测试还不够强：浏览器只断言 computed font 以 11px 开头，runtime 字体测试只覆盖 canvas measurement，没有直接挂载 AuthoredEdgeLabels 并比较字体族。

补充精确断言：computed font-family 和 font-size 与 authoredRelationLabelFont 解析出的字体族和字号一致；或在真实 DOM 测试中直接读取 element.style.font 与 token 完全相等。

## 七、独立验收决定

R1 不能因为 920 passed、0 failed 就标记为独立通过。920 项门禁证明现有回归集通过，不覆盖上述输入顺序、selected curve、fixed-only 和 history/receipt/preview 原子性断言。

下一批固定顺序：

1. 先修 P1-1 selected 标签最终位置与 renderer 来源；
2. 修 P1-2 refineAuthoredLayout 输入顺序确定性；
3. 补 P1-3 authority 原子性和 preview 可复用测试；
4. 处理 P1-4 legacy fixed-only 确认；
5. 补字体族精确证据；
6. 重新构建 core/web/Vite，运行完整门禁和真实浏览器；
7. 重新进行独立 Review。

在这批修复完成前，状态只能写 R1 开发自测通过、独立验收待修复，不得写 First Version A 或 R1 独立验收通过。