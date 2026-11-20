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

运行 `node tests/runtime/authored-node-styles-f09.test.mjs`，以及现有 `authored-styles.test.mjs`、`authored-styles-commands.test.mjs`。本切片只提供内核和命令；节点检查面板及二维、三维渲染消费由后续集成。

`ce6c99e` 先于版本化交换实现。集成时合并已有 V2 编辑与交换能力；`style explain` 读取 0.5.2 时需走 `decodeWorkspaceV2`，其他输入沿用原有读取器，不得先改写版本号再跳过校验。集成后以环境变量 `MAILUO_REQUIRE_V2=1` 运行 `node tests/runtime/authored-node-styles-v2.test.mjs`。该回归核对 V2 命令、样式解释、JSON/ZIP/目录重开和未知扩展，并在两份真实包的副本上核对原件恢复；源包保持原样。
