import {z} from 'zod/v4';
import {planKinds} from '../project-operation-routes.mjs';

const id = z.string().uuid();
const revision = z.number().int().nonnegative();
const connection = {sessionId: id, clientId: id};
const version = {expectedRevision: revision, requestId: z.string().min(1).describe('Use the same ID and body when retrying a submitted request.')};
const value = z.record(z.string(), z.unknown());
const sessionPath = ({sessionId}, suffix) => 'sessions/' + sessionId + '/' + suffix;
const operations = z.array(value).describe('Ordered domain operations, for example record.upsert with value and expectedRevision.');
const descriptor = (description, shape, run) => ({description, schema: z.strictObject(shape), run});
const post = (http, input, route, body) => http(sessionPath(input, route), {method: 'POST', clientId: input.clientId, body});

const identity = z.string().regex(/\S/);
const newId = z.string().regex(/^(?!__proto__$)[\s\S]*\S[\s\S]*$/);
const layerId = identity.describe('已有图层 ID，见 project_layer_targets 的 views[].layers[].id。');
const displayId = identity.describe('同一视图中的具体节点显示 ID，见 project_layer_targets 的 views[].nodeDisplays[].id，也可引用本批较早创建的显示。');
const layerEditExample = [
  {type:'node-display.add', id:'letter-overview', layerId:'overview', recordId:'letter'},
  {type:'node-display.add', id:'letter-detail', layerId:'detail', recordId:'letter'},
  {type:'relation-display.add', id:'correspondence-overview', layerId:'overview', relationId:'correspondence', branches:[
    {id:'letter-branch', role:'document', nodeDisplayId:'letter-overview'},
    {id:'sender-branch', role:'sender', nodeDisplayId:'sender-overview'},
  ]},
  {type:'layer-transition.add', id:'letter-route', upperNodeDisplayId:'letter-overview', lowerNodeDisplayId:'letter-detail'},
];
const layerOperations = z.array(z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('node-display.add'),
    id: newId.describe('本次新建的节点显示 ID，由调用者给出，在此视图内的节点显示中唯一。'),
    layerId,
    recordId: identity.describe('已有共享对象的 ID，见 project_layer_targets 的 records[].id；可用 nodeDisplays[].recordId 核对已有显示的对象。'),
    position: z.strictObject({x:z.number(), y:z.number()}).optional().describe('可选固定位置，有限数字 x/y。省略则自动布局。'),
  }),
  z.strictObject({
    type: z.literal('relation-display.add'),
    id: newId.describe('本次新建的关系显示 ID，由调用者给出，在此视图内的关系显示中唯一。'),
    layerId,
    relationId: identity.describe('已有实体关系的 ID，见 project_layer_targets 的 relations[].id。'),
    branches: z.array(z.strictObject({
      id: identity.describe('关系分支 ID，由调用者给出，在这一处关系显示内唯一。'),
      role: identity.describe('对应实体关系 roles 对象的键。所选节点显示的 recordId 必须在这一角色的参与者列表中。'),
      nodeDisplayId: displayId,
    })).min(1).describe('要呈现的角色及端点。仅展示部分角色时只列对应的分支，实体关系的完整参与者保持原样。'),
  }).describe('层内历史关系显示：每个分支节点显示必须与 layerId 属于同一图层，参与者身份由实体关系角色决定。'),
  z.strictObject({
    type: z.literal('layer-transition.add'),
    id: newId.describe('本次新建的跨层导航映射 ID，由调用者给出，在此视图内的层间对应中唯一。'),
    upperNodeDisplayId: displayId.describe('导航映射的上端显示 ID，通常为概览层；只要与下端属于不同图层即可。'),
    lowerNodeDisplayId: displayId.describe('导航映射的下端显示 ID，通常为详情层。起始与目标必须属于不同图层；可以是不同共享对象。此操作只建立导航映射，不建立历史关系。'),
  }).describe('跨层导航映射：两端必须属于不同图层，允许不同共享对象；它不构成历史事实、因果关系或普通关系。'),
])).min(1).meta({
  description: '按数组顺序应用。后续操作可引用本批先创建的显示。示例中 sender-overview 已在概览层，correspondence.roles.sender 包含其 recordId。请替换为项目实际 ID 和角色。',
  examples: [layerEditExample],
});

const layerEditDescription = '增量编辑已有视图的图层显示。先调用 project_layer_targets 获取修订、视图、图层、共享对象、实体关系的 roles 和已有显示 ID。mode=preview 只检查。确认时用 mode=commit，保留相同修订、requestId 和操作数组。批次产生一次历史，已提交请求可按原样重试。见 operations 示例。relation-display.add 只在同一图层内显示历史关系，所有分支节点必须属于该图层；layer-transition.add 只表达跨层导航，两端必须属于不同图层，允许连接不同共享对象，不要求存在普通关系，也不能替代关系显示。';

function actionCommand(route) {
  return descriptor(route === 'preview' ? '预览一次编辑事务的影响。' : '提交一次编辑事务。', {
    ...connection, ...version, operations,
  }, (http, input) => post(http, input, route, {
    expectedRevision: input.expectedRevision, requestId: input.requestId, action: {kind: 'edit', operations: input.operations},
  }));
}
function historyCommand(kind) {
  return descriptor(kind === 'undo' ? '撤销一次已提交的修改。' : '重做一次已撤销的修改。', {
    ...connection, ...version,
  }, (http, input) => post(http, input, 'commit', {
    expectedRevision: input.expectedRevision, requestId: input.requestId, action: {kind},
  }));
}
function planCommand(confirm) {
  const params = { ...connection, ...version, kind: z.enum(planKinds), parameters: value.describe(
    'Service parameters: copy {request}, cut {targets}, deletion {kind,intent}, other operations {intent}. For confirmation use {request} for copy and {intent} from the preview otherwise.'
  )};
  if (confirm) params.previewId = id;
  return descriptor(confirm ? '确认服务器预览并提交。' : '在服务端规划复制、粘贴、删除、连线、关系或对象融合。', params,
    (http, input) => post(http, input, (confirm ? 'commit-' : 'preview-') + input.kind, {
      ...input.parameters, expectedRevision: input.expectedRevision, requestId: input.requestId,
      ...(confirm ? {previewId: input.previewId} : {}),
    }));
}
export const commands = {
  list: descriptor('列出项目服务中可接续的会话。', {}, http => http('sessions')),
  create: descriptor('创建空项目，返回会话、客户端及快照。', {name: z.string().min(1)},
    (http, {name}) => http('sessions', {method: 'POST', body: {name}})),
  open: descriptor('打开一个当前格式项目，返回新的项目会话。', {bytesBase64: z.base64().min(1)},
    (http, {bytesBase64}) => http('sessions', {method: 'POST', bytes: Buffer.from(bytesBase64, 'base64')})),
  connect: descriptor('加入已有项目会话。各客户端共享同一份历史。', {sessionId: id},
    (http, input) => http(sessionPath(input, 'clients'), {method: 'POST'})),
  snapshot: descriptor('读取项目内容、修订和撤销/重做状态。', connection,
    (http, input) => http(sessionPath(input, 'snapshot'), {clientId: input.clientId})),
  layer_targets: descriptor('为 project_layer_edit 查找修订和身份。对象名称按视图的呈现设置解析。关系名称来自别名或关系类型，另有不同的名称字段时返回 storedName。relations[].roles 的每个键对应参与对象 ID 列表，views[].nodeDisplays 用 recordId 和 layerId 查找具体显示。', {
    ...connection, viewId: identity.optional().describe('用于解析对象名称的视图 ID。省略时使用项目的首个视图。'),
  }, (http, input) => {
    const suffix = input.viewId===undefined ? 'layer-targets' : 'layer-targets?' + new URLSearchParams({viewId:input.viewId});
    return http(sessionPath(input, suffix), {clientId:input.clientId});
  }),
  revision: descriptor('仅读取会话的当前修订，用于核对显示内容是否过期。', connection,
    (http, input) => http(sessionPath(input, 'revision'), {clientId: input.clientId})),
  preview: actionCommand('preview'),
  commit: actionCommand('commit'),
  layer_edit: descriptor(layerEditDescription, {
    ...connection, ...version,
    expectedRevision: revision.describe('project_layer_targets 返回的当前 revision。'),
    mode: z.enum(['preview','commit']).describe('预览或提交同一组操作。'),
    viewId: identity.describe('已有视图 ID，见 project_layer_targets 的 views[].id。'),
    operations: layerOperations,
  }, async (http, input) => {
    const result = await post(http, input, input.mode, {
      expectedRevision: input.expectedRevision, requestId: input.requestId,
      action: {kind:'edit', operations:[{type:'view.edit', viewId:input.viewId, operations:input.operations}]},
    });
    if (input.mode==='preview') return {revision:result.revision,changes:result.changes.map(({kind,id})=>({kind,id}))};
    const {workspace:_,...outcome}=result;
    return outcome;
  }),
  layer_layout: descriptor('创建图层或设置图层排布。先 preview，再用同一 requestId、修订、意图和返回的 previewId 提交；manual→auto 若会删除作者坐标，preview 返回 requiresConfirmation，提交必须传 confirmManualLayout=true。', {
    ...connection,...version,mode:z.enum(['preview','commit']),previewId:id.optional(),viewId:identity,
    action:z.discriminatedUnion('type',[
      z.strictObject({type:z.literal('add-layer'),id:newId,name:z.string().min(1),autoLayout:z.boolean().optional()}),
      z.strictObject({type:z.literal('set-layout'),id:identity,mode:z.enum(['auto','manual'])}),
    ]),confirmManualLayout:z.boolean().optional(),
  },(http,input)=>post(http,input,input.mode==='preview'?'preview-layer-action':'commit-layer-action',{
    expectedRevision:input.expectedRevision,requestId:input.requestId,intent:{viewId:input.viewId,action:input.action},
    ...(input.mode==='commit'?{previewId:input.previewId,confirmManualLayout:input.confirmManualLayout===true}:{}),
  })),
  layer_move: descriptor('移动具体节点显示。先 preview；若 requiresConfirmation 非空，确认本次移动后提交 confirmManualLayout=true。节点未变化不会产生历史。', {
    ...connection,...version,mode:z.enum(['preview','commit']),previewId:id.optional(),viewId:identity,
    nodeDisplayIds:z.array(identity).min(1),delta:z.strictObject({x:z.number(),y:z.number()}),confirmManualLayout:z.boolean().optional(),
  },(http,input)=>post(http,input,input.mode==='preview'?'preview-position-offset':'commit-position-offset',{
    expectedRevision:input.expectedRevision,requestId:input.requestId,
    intent:{viewId:input.viewId,items:input.nodeDisplayIds.map(nodeDisplayId=>({nodeDisplayId})),delta:input.delta},
    ...(input.mode==='commit'?{previewId:input.previewId,confirmManualLayout:input.confirmManualLayout===true}:{}),
  })),
  undo: historyCommand('undo'),
  redo: historyCommand('redo'),
  plan: planCommand(false),
  confirm: planCommand(true),
  mark_cut: descriptor('为当前客户端标记要剪切的具体显示。', {
    ...connection, expectedRevision: revision, viewId: z.string().min(1), displayIds: z.array(z.string().min(1)).min(1),
  }, (http, {sessionId, clientId, ...body}) => post(http, {sessionId, clientId}, 'mark-cut', body)),
  cancel_cut: descriptor('清除当前客户端的剪切标记。', connection, (http, input) => post(http, input, 'cancel-cut', {})),
  export: descriptor('导出指定修订的完整 .mlproj 字节，含附件。', {...connection, expectedRevision: revision},
    (http, input) => http(sessionPath(input, 'export'), {
      method: 'POST', clientId: input.clientId, body: {expectedRevision: input.expectedRevision}, exportRevision: input.expectedRevision,
    })),
};

export function runCommand(http, name, input) {
  if (!Object.hasOwn(commands, name)) throw Error('未知命令 ' + name);
  return commands[name].run(http, commands[name].schema.parse(input));
}
