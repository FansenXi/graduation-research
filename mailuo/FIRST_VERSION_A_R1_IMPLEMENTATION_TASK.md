# First Version A R1 实现任务：关系标签契约与布局切换确认

- 日期：2026-12-11
- 基线：9ff2d2e6f7db6d7ba419e731887625c270a52a5a
- 分支：mailuo
- 状态：已决定执行；本任务是 First Version A 收口的唯一下一批代码范围。
- 前置决定：FIRST_VERSION_A_REPORT.md 第 9 节
- 禁止：本批不增加新的布局算法、不改阅读导航、不改关系语义、不扩展其他 UI 功能。

## 一、目标

本批只解决两个实现契约和一个直接相关的测量问题：

1. 布局产生的关系标签位置必须传到实际 renderer，并成为 renderer 的首选位置；
2. manual → auto 删除作者坐标前，UI、CLI、MCP 都必须经过服务端统一确认；
3. 布局测量字体与实际关系标签字体必须完全一致。

完成后，才进入 A/B/C/D 的完整独立验收。

## 二、关系标签：布局输出必须进入渲染

当前链路已经有：

- packages/layout-engine/src/authored-layout.ts
  - AuthoredDisplayLayout.edgeLabelPlacements
  - EdgeLabelPlacement { t, side }
- packages/spatial-engine/src/authored-layout-refinement.ts
  - 关系标签候选和遮挡评分
- apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx
  - 实际生成 DOM 标签的世界坐标
- apps/web-react/src/spatial/interaction/AuthoredEdgeLabels.tsx
  - 实际生成关系标签 DOM

当前断点是：布局结果停在 AuthoredDisplayLayout，AuthoredEdgeField 仍固定使用 t=.7，AuthoredEdgeLabels 再单独调用运行时避让算法。

### 2.1 类型链路

修改：

- packages/spatial-engine/src/types.ts
- packages/spatial-engine/src/authored-spatial.ts
- apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx

在 AuthoredSpatialEdge 增加布局结果：

~~~ts
import type {EdgeLabelPlacement} from '../../layout-engine/src/index.js';

export interface AuthoredSpatialEdge extends SpatialEdge {
  viewId:string;
  layerId:string;
  displayId:string;
  branchId:string;
  role:string;
  participantId:ID;
  nodeDisplayId:string;
  partial?:{missing:{role:string;participantId:ID}[]};
  edgeLabelPlacement?:EdgeLabelPlacement;
}
~~~

在 composePreparedAuthoredSpatial 的 edge 映射中，按同一个 edge.renderId 传递：

~~~ts
const placement=prepared.layout.edgeLabelPlacements?.get(edge.renderId);

return {
  ...,
  ...(placement ? {edgeLabelPlacement:structuredClone(placement)} : {}),
};
~~~

不得根据数组下标、关系 ID 或实体 ID 重新匹配。唯一键必须是稳定的 edge.renderId。

### 2.2 AuthoredEdgeField 使用布局锚点

修改 apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx。

扩展 AuthoredEdgeLabel：

~~~ts
export interface AuthoredEdgeLabel {
  renderId:string;
  text:string;
  opacity:number;
  position:Vec3;
  endpointRenderIds:string[];
  relationSelected:boolean;
  displayId?:string;
  captionScope:'relation'|'branch';
  layoutPlacement?:{t:number;side:'above'|'below'};
}
~~~

实际生成标签时：

~~~ts
const layoutPlacement='edgeLabelPlacement' in edge
  ? edge.edgeLabelPlacement
  : undefined;

const t=layoutPlacement
  ? Math.max(0,Math.min(1,layoutPlacement.t))
  : .7;
~~~

所有普通直线标签的位置都由这个 t 计算。关系被选中、需要绘制二次曲线时，曲线上的标签同样使用这个 t，不能再次写死 .7。

标签结果必须携带：

~~~ts
layoutPlacement:layoutPlacement
  ? {t,side:layoutPlacement.side}
  : undefined
~~~

没有布局结果的旧调用可以使用 .7 作为兼容回退，但只允许在 headless/旧非 authored 路径出现；当前 authored 路径必须有布局结果或明确记录缺失。

### 2.3 运行时避让必须优先使用布局决定

修改：

- packages/layout-engine/src/edge-label-placement.ts
- apps/web-react/src/spatial/interaction/AuthoredEdgeLabels.tsx

给 EdgeLabelRequest 增加首选布局位置：

~~~ts
export interface EdgeLabelRequest {
  renderId:string;
  relationId:string;
  displayId?:string;
  scope?:'relation'|'branch';
  width:number;
  height:number;
  preferred?:{t:number;side:'above'|'below'};
}
~~~

placeEdgeLabels 的候选生成必须把 preferred 放在候选列表第一位，候选仍需经过：

- 画布边界检查；
- 节点文字障碍检查；
- 关系线穿字检查；
- 已放置标签重叠检查。

如果布局首选位置在当前相机下不可用，才按固定顺序使用备用候选：

~~~ts
preferred,
{t:.5,side:'above'},
{t:.5,side:'below'},
{t:1/3,side:'above'},
{t:1/3,side:'below'},
{t:2/3,side:'above'},
{t:2/3,side:'below'},
~~~

不得删除布局首选位置，也不得让运行时算法重新随机或按当前数组顺序决定首选位置。

在 AuthoredEdgeLabels 中把 field 返回的 layoutPlacement 传给 request：

~~~ts
preferred:label.layoutPlacement,
~~~

DOM 标签增加可审计属性：

~~~ts
element.dataset.layoutPlacement = label.layoutPlacement
  ? JSON.stringify(label.layoutPlacement)
  : 'fallback';
element.dataset.placementSource = placement
  ? label.layoutPlacement ? 'layout-preferred' : 'runtime-fallback'
  : 'unresolved';
~~~

这不是把数据写给用户看，而是给浏览器验收脚本确认真实 renderer 消费了布局结果。

### 2.4 关系标签字体统一

修改：

- apps/web-react/src/authored-layout-measurement.ts
- apps/web-react/src/spatial/interaction/AuthoredEdgeLabels.tsx
- 如有必要，补充 spatial/visual-tokens.ts 的 label font token

定义唯一字体 token，测量和 DOM 样式共同使用：

~~~ts
export const authoredRelationLabelFont =
  '11px ' + visualTokens.typography.family;
~~~

布局测量：

~~~ts
ctx.font=authoredRelationLabelFont;
~~~

DOM：

~~~ts
font:authoredRelationLabelFont;
~~~

禁止继续出现 font:'11px system-ui'。节点标签和关系标签都必须能从同一个 token 追溯到字体族、字号、行高和 padding。

## 三、manual → auto：服务端成为唯一确认闸门

修改：

- tools/local-project-authority.mjs
- apps/web-react/src/project-service.ts
- apps/web-react/src/App.tsx
- apps/web-react/src/AuthoredLayerEditor.tsx
- tools/project-client/commands.mjs

### 3.1 预览返回确认要求

扩展 ProjectLayerActionPreview：

~~~ts
export type ProjectLayerActionPreview = {
  previewId:string;
  revision:number;
  requestId:string;
  intent:{
    viewId:string;
    initialPreviewId?:string;
    groupId?:string;
    action:LayerEditorAction;
  };
  requiresConfirmation:{id:string;name:string}[];
};
~~~

在 previewLayerAction 中计算：

~~~ts
const layer=before.layers.find(item=>item.id===action.id);
const nodes=before.nodeDisplays.filter(item=>item.layerId===action.id);
const beforeMode=layer
  ? authoredLayerLayoutMode(layer,nodes)
  : undefined;

const removesAuthorPositions =
  action.type==='set-layout' &&
  action.mode==='auto' &&
  beforeMode==='manual' &&
  nodes.some(node=>node.position!==undefined || node.fixed===true);

const requiresConfirmation=removesAuthorPositions && layer
  ? [{id:layer.id,name:layer.name}]
  : [];
~~~

确认条件必须基于“实际会删除作者坐标”，不能只看 UI 当前 checkbox 状态。

预览保存：

~~~ts
session.previews.set(previewId,{
  kind:'layer-action',
  clientId,
  revision:current.revision,
  requestId:input.requestId,
  intent,
  action:historyAction,
  canCommit:true,
  requiresConfirmation,
});
~~~

预览返回必须包含 requiresConfirmation，即使它为空数组。

### 3.2 提交强制确认

在 #commitPlanned() 中，把 layer-action 纳入确认闸门：

~~~ts
const confirmationKinds=new Set([
  'position-offset',
  'display-move',
  'cut',
  'layer-action',
]);

if(
  confirmationKinds.has(kind) &&
  preview.requiresConfirmation?.length &&
  input.confirmManualLayout!==true
){
  throw Error('启用自动排布会删除作者坐标，请先确认。');
}
~~~

提交前后都必须保持现有的 revision、preview、requestId 和 history 校验。

确认字段必须进入外部请求摘要和幂等摘要，避免同一个 requestId 用不同确认状态重试：

~~~ts
const externalAction={
  kind:receiptKind,
  intent:clone(input.intent),
  ...(confirmationKinds.has(kind)
    ? {confirmManualLayout:input.confirmManualLayout===true}
    : {}),
};
~~~

失败时不得写入：

- workspace；
- revision；
- history；
- external receipt；
- preview 结果。

### 3.3 Service、CLI、MCP 传递确认字段

project-service.ts：

~~~ts
async commitLayerAction(
  preview:ProjectLayerActionPreview,
  confirmManualLayout=false,
){
  return this.#commitRemotePlan(
    'commit-layer-action',
    {
      previewId:preview.previewId,
      expectedRevision:preview.revision,
      requestId:preview.requestId,
      intent:preview.intent,
      confirmManualLayout,
    },
    preview.revision,
  );
}
~~~

project-client/commands.mjs 的 layer_layout 增加：

~~~ts
confirmManualLayout:z.boolean().optional()
~~~

commit 请求传递：

~~~ts
confirmManualLayout:input.confirmManualLayout===true
~~~

preview 请求不需要确认字段；确认只属于同一个 preview 的 commit。

### 3.4 UI 只保留一套确认流程

当前 AuthoredLayerEditor 自己有一套“启用自动排布”确认框，而服务端预览还需要一套确认。两套确认会导致重复询问，也不能保证确认内容绑定到服务端 preview。

决定采用服务端预览后的单一确认流程：

1. AuthoredLayerEditor 发出 set-layout(auto)；
2. App.commitLayerAction() 调用服务端 preview；
3. 若 plan.requiresConfirmation.length>0，调用现有 confirmManualLayout()；
4. 用户取消则不调用 commit；
5. 用户确认则调用 projectService.commitLayerAction(plan,true)；
6. 服务端再次强制校验 confirmManualLayout===true。

删除 AuthoredLayerEditor 中仅用于 manual→auto 的前置确认状态和重复对话框；保留图层删除确认。移动节点的确认流程继续复用同一个服务端确认机制。

## 四、必须新增的测试

### 4.1 关系标签

新增或扩展 runtime 测试：

- 布局结果中的 edgeLabelPlacements[edge.renderId] 被复制到 composed authored edge；
- 同一输入、反转节点/关系数组后，t/side 完全一致；
- renderer field label 的 layoutPlacement.t 等于布局输出；
- 选中关系曲线也使用同一个 t；
- 字体 token 与测量函数、DOM style 使用同一值；
- preferred 候选被遮挡时，按固定备用顺序选择；
- preferred 候选可用时，不能被备用候选抢先。

### 4.2 服务端确认

新增 local-project-authority.test.mjs 专项：

1. manual→auto preview 返回 requiresConfirmation；
2. commit 缺省确认字段失败；
3. commit 明确传 false 失败；
4. 两次失败前后 workspace 深比较一致；
5. 两次失败前后 revision、history、preview receipt 一致；
6. commit true 成功；
7. 一次 undo 恢复 manual、全部坐标和 fixed 字段；
8. redo 恢复 auto、全部坐标删除；
9. explicit auto→auto 不要求确认；
10. manual→manual 不要求确认；
11. legacy 有坐标、没有 mailuoLayoutMode 时仍按 manual 要求确认；
12. CLI/MCP 请求与 UI 使用相同服务端结果。

### 4.3 浏览器

真实浏览器至少验证：

- 关系标签 DOM 上存在 data-placement-source="layout-preferred"；
- 关系标签字体 computed style 与布局 token 一致；
- 长关系名和多角色标签不穿节点文字；
- 取消 manual→auto 后原坐标和模式不变；
- 确认 manual→auto 后模式为 auto、坐标消失；
- 刷新/保存重开后状态一致；
- undo/redo 恢复一致；
- 失败请求不产生部分写入。

## 五、门禁

本批交付必须同时提供：

1. core TypeScript build；
2. web TypeScript build；
3. Vite production build；
4. 完整编辑器门禁，失败为 0，跳过和 TODO 为 0；
5. 新增 runtime 专项全部通过；
6. 至少一组真实浏览器证据；
7. 更新 FIRST_VERSION_A_REPORT.md、PROJECT_STATUS.md、TASKS.md。

在本任务全部通过前，不得声称 First Version A 通过，不得合并到产品发布主线。
