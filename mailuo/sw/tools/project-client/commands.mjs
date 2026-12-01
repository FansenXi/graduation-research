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
  revision: descriptor('仅读取会话的当前修订，用于核对显示内容是否过期。', connection,
    (http, input) => http(sessionPath(input, 'revision'), {clientId: input.clientId})),
  preview: actionCommand('preview'),
  commit: actionCommand('commit'),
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
