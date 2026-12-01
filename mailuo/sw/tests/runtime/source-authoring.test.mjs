import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspaceHistoryApi } from '../../dist/workspace-commands/src/workspace-history.js';
import { planFieldLiterature, planSourceImport } from '../../dist/workspace-commands/src/source-authoring.js';

const links = fields => ({format: 'mailuo-field-sources', version: 1, fields});
const workspace = {
  format: 'mailuo-workspace', formatVersion: '0.5.3', id: 'source-authoring', exchange: {format: 'mailuo-exchange', version: 1},
  schema: {recordTypes: [{id: 'person', version: 1, fields: [{id: 'name', dataType: 'string'}, {id: 'reading', dataType: 'source-reference-list'}]}], relationTypes: []},
  records: [{id: 'a', typeId: 'person', schemaVersion: 1, fields: {name: '甲', reading: ['first']},
    mailuoFieldSources: links([{fieldId: 'name', sourceIds: ['first']}, {fieldId: 'reading', sourceIds: ['lost']}])}],
  sources: [{id: 'first', title: '同名文献'}, {id: 'second', title: '同名文献'}], relations: [], views: [],
};
const intent = (fieldId, action) => ({recordId: 'a', fieldId, action});
async function apply(api, session, action) {
  const request = {workspaceId: session.workspaceId, expectedRevision: session.revision, requestId: crypto.randomUUID(), action};
  return (await api.commitHistoryAction(session, await api.prepareHistoryAction(session, request))).session;
}

test('field evidence follows source identities and create + link is one reversible edit', async () => {
  const api = createWorkspaceHistoryApi();
  let session = await api.startWorkspaceSession(workspace.id, structuredClone(workspace));
  const add = planFieldLiterature(session.workspace, intent('name', {kind: 'add', sourceId: 'second'}));
  assert.deepEqual(add.summary, {recordId: 'a', fieldId: 'name', created: false, sourceId: 'second', sourceIds: ['first', 'second']});
  session = await apply(api, session, {kind: 'edit', operations: add.operations});
  const before = structuredClone(session.workspace);
  const create = intent('reading', {kind: 'create', title: '  同名文献  '});
  const plan = planFieldLiterature(session.workspace, create, 'source:new');
  assert.deepEqual(planFieldLiterature(session.workspace, create, 'source:new'), plan);
  assert.deepEqual(session.workspace, before);
  assert.deepEqual(plan.summary, {recordId: 'a', fieldId: 'reading', sourceId: 'source:new', created: true, sourceIds: ['lost', 'source:new']});
  session = await apply(api, session, {kind: 'edit', operations: plan.operations});
  const published = structuredClone(session.workspace);
  assert.deepEqual(published.records[0].fields, workspace.records[0].fields);
  assert.deepEqual(published.records[0].mailuoFieldSources.fields, [
    {fieldId: 'name', sourceIds: ['first', 'second']}, {fieldId: 'reading', sourceIds: ['lost', 'source:new']},
  ]);
  assert.deepEqual(published.sources.find(s => s.id === 'source:new'), {id: 'source:new', title: '同名文献', reviewStatus: 'unverified'});
  session = await apply(api, session, {kind: 'undo'});
  assert.deepEqual(session.workspace, before);
  session = await apply(api, session, {kind: 'redo'});
  assert.deepEqual(session.workspace, published);
  for (const sourceId of ['lost', 'source:new']) {
    const remove = planFieldLiterature(session.workspace, intent('reading', {kind: 'remove', sourceId}));
    session = await apply(api, session, {kind: 'edit', operations: remove.operations});
  }
  assert.deepEqual(session.workspace.records[0].mailuoFieldSources.fields, [{fieldId: 'name', sourceIds: ['first', 'second']}]);
  assert.deepEqual(session.workspace.records[0].fields.reading, ['first']);
  assert.deepEqual(session.workspace.sources, published.sources);
});

test('field evidence rejects missing targets, duplicate links, reused source identities and opaque extensions', () => {
  const before = structuredClone(workspace);
  const add = (sourceId, fieldId = 'name') => intent(fieldId, {kind: 'add', sourceId});
  assert.throws(() => planFieldLiterature(workspace, add('first')), /已关联/);
  assert.throws(() => planFieldLiterature(workspace, add('missing')), /已不存在/);
  assert.throws(() => planFieldLiterature(workspace, add('second', 'absent')), /字段/);
  assert.throws(() => planFieldLiterature(workspace, {...add('second'), recordId: 'absent'}), /资料/);
  assert.throws(() => planFieldLiterature(workspace, intent('name', {kind: 'remove', sourceId: 'second'})), /关联已变化/);
  assert.throws(() => planFieldLiterature(workspace, intent('name', {kind: 'create', title: '有标题'}), 'first'), /标识冲突/);
  assert.throws(() => planFieldLiterature(workspace, intent('name', {kind: 'create', title: '   '}), 'unused'), /标题/);
  assert.deepEqual(workspace, before);
  const opaque = structuredClone(workspace);
  opaque.records[0].mailuoFieldSources = {format: 'external', data: '保留'};
  assert.throws(() => planFieldLiterature(opaque, add('second')), /无法识别/);
  assert.deepEqual(opaque.records[0].mailuoFieldSources, {format: 'external', data: '保留'});
});

test('JSONL import preserves explicit source identities and extensions and publishes all rows in one history entry', async () => {
  const rows = [
    {id: ' imported:first ', title: ' 同名文献 ', reviewStatus: 'verified', locator: '第 3 页', catalog: {volume: 4}},
    {id: 'imported:second', title: '同名文献'},
  ];
  const jsonl = rows.map(row => JSON.stringify(row)).join('\r\n\r\n');
  const api = createWorkspaceHistoryApi();
  let session = await api.startWorkspaceSession(workspace.id, structuredClone(workspace));
  const plan = planSourceImport(session.workspace, {jsonl});
  assert.deepEqual(plan.summary, {count: 2, sourceIds: ['imported:first', 'imported:second']});
  session = await apply(api, session, {kind: 'edit', operations: plan.operations});
  const published = structuredClone(session.workspace);
  assert.deepEqual(published.sources.slice(-2), [
    {...rows[0], id: 'imported:first', reviewStatus: 'unverified'}, {...rows[1], reviewStatus: 'unverified'},
  ]);
  session = await apply(api, session, {kind: 'undo'});
  assert.deepEqual(session.workspace, workspace);
  assert.equal(session.canUndo, false);
  for (const [extra, err] of [
    ['{', /第 3 行无法解析/], ['{"id":"new"}', /第 3 行需要/], ['{"id":"first","title":"其他"}', /第 3 行来源 ID 已存在/],
    [JSON.stringify({...rows[0], id:'imported:first'}), /第 3 行来源 ID 已存在/],
  ]) {
    assert.throws(() => planSourceImport(session.workspace, {jsonl: JSON.stringify(rows[0]) + '\n\n' + extra}), err);
  }
  assert.throws(() => planSourceImport(session.workspace, {jsonl: '\n\r\n'}), /粘贴来源/);
  const unchanged = await api.loadWorkspaceSession(workspace.id);
  assert.deepEqual(unchanged.workspace, workspace);
  assert.equal(unchanged.revision, session.revision);
  assert.equal(unchanged.canRedo, true);
  assert.deepEqual((await apply(api, unchanged, {kind: 'redo'})).workspace, published);
});
