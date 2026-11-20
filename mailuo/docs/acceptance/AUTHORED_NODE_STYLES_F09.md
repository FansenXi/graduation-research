# 节点样式与标签内核

节点样式沿用视图的 `authoredStyles` 扩展。每项属性依次由视图默认、图层默认、匹配的类型或字段规则、节点显示覆盖决定；规则按优先级升序执行，同优先级按作者顺序执行。节点显示指向共享记录，但这些设置不修改记录、关系或来源。旧视图没有该扩展时继续使用原有呈现规则。

## 命令

`view.style.rule.set` 创建或修改节点规则的选择条件和优先级，保留该规则已有的样式；`view.style.rule.remove` 删除规则。再使用现有 `view.style.set` 和 `view.style.clear` 调整形状、填充、描边及各阶段标签。例如：

```json
[
  {"type":"view.style.rule.set","viewId":"view:layers","kind":"node","ruleId":"dated","priority":10,
   "match":{"typeId":"fixture.person","field":{"fieldId":"year","equals":1664}}},
  {"type":"view.style.set","viewId":"view:layers","kind":"node","target":{"scope":"rule","ruleId":"dated"},
   "property":"shape","value":"diamond"},
  {"type":"view.style.set","viewId":"view:layers","kind":"node","target":{"scope":"view"},
   "property":"labels.detail","value":{"fields":[{"fieldId":"name"},{"fieldId":"year"},
   {"fieldId":"recipient","fallback":"收信人未记"}],"separator":" · ","fallback":"未命名"}}
]
```

使用 `workspace-edit.mjs preview/apply` 预览或写入新文件，使用 `style explain --workspace FILE --view VIEW_ID --node NODE_DISPLAY_ID --stage detail --json` 检查生效值和继承来源。`prepareAuthoredStyles(view, graph).resolveNode({nodeDisplayId, stage})` 提供相同解析结果。

`label.attempts` 按配置顺序列出每个字段的取值、回退或省略及原因；`label.fallbackUsed` 表明是否使用整条标签的回退值。字符串、有限数字和布尔值可直接显示，数字零和 `false` 不视为空。调用方传入 `{schema: editor.schema.toJSON()}` 后，解析器还按声明类型显示日期区间、数量和标量列表；CLI 解释命令自动提供 schema。未提供 schema 时沿用原有标量行为。普通对象、包含非标量元素的列表及无效值按配置回退或省略，解析器不改变字段本身。未单独设置的选中标签回退到细节、概览，未单独设置的细节标签回退到概览。

## 扩展和验证

更改标签或规则时保留可对应的未知扩展；如果删除或更换字段会丢失无法对应的扩展，命令报告具体位置并停止。清除最后一个样式属性时仍保留该图层或显示项上的未知数据。目标作用域与节点、关系样式种类不一致时拒绝写入。

运行 `node tests/runtime/authored-node-styles-f09.test.mjs`，以及现有 `authored-styles.test.mjs`、`authored-styles-commands.test.mjs`。

`ce6c99e` 先于版本化交换实现。集成时合并已有 V2 编辑与交换能力；`style explain` 读取 0.5.2 时需走 `decodeWorkspaceV2`，其他输入沿用原有读取器，不得先改写版本号再跳过校验。集成后以环境变量 `MAILUO_REQUIRE_V2=1` 运行 `node tests/runtime/authored-node-styles-v2.test.mjs`。该回归核对 V2 命令、样式解释、JSON/ZIP/目录重开和未知扩展，并在两份真实包的副本上核对原件恢复；源包保持原样。

## 画布与编辑入口

作者图层中可在一次节点显示上打开「编辑节点样式」。可编辑视图默认、图层默认、匹配规则及当前显示的形状、填充、描边和按阶段取值的标签。每个属性可独立恢复继承。面板用字段名称配置和试读，记录与来源引用按名称呈现在画布，导出的业务字段继续保存原有稳定引用。

二维和三维都消费已解析的标签和样式，分别按自身的相机尺度进入细节阶段。选中同一对象的一次显示时，只对该次显示应用选中阶段。用 [authored-node-style-app.cjs](../../sw/tests/browser/authored-node-style-app.cjs) 在真实 Edge 检查规则、重复显示、撤销重做、CLI 指令对账和 ZIP 重开。用 [authored-node-styles-performance.cjs](../../sw/tests/browser/authored-node-styles-performance.cjs) 复跑生成的 100 和 500 节点场景；帧时间受设备和渲染后端影响。

三维复验发现屏幕上沿的选中标签被裁切。三维标签改用布局已经算出的可见矩形，靠近上沿时放到锚点下方。长标签仍按画布空间缩略，选中节点的操作面板可读完整文字。浏览器脚本核对标签位置和面板文字，布局和相机继续使用原位置。
