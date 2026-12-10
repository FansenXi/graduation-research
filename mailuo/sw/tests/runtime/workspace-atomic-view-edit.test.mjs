import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as viewEngine from '../../dist/view-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi, prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const fixture = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
const clone = structuredClone;
const displayId = 'display:letter:letters';

function sample() {
  const workspace = clone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:manuscript', name:'手稿', visible:true});
  workspace.citations = [{id:'citation:letter', target:{kind:'relation',id:'relation:letter'}, locator:{sourceId:'source:letter',page:'12'}}];
  return workspace;
}
function move(id, entityId) {
  return {type:'node-display.move', id, targetLayerId:'layer:manuscript', x:240, y:80, expectedEntityId:entityId};
}
function operations({layerId='layer:manuscript', moved=['node:a:letters','node:b:letters'], settingFirst=true}={}) {
  const workspace = sample();
  const config = clone(workspace.views[0].authoredDisplay);
  config.relationDisplays.find(display=>display.id===displayId).layerId=layerId;
  const setting = {type:'view.setting', key:'authoredDisplay', value:config};
  if (moved.length === 0) return {workspace, operations:[setting]};
  const batch = {type:'node-displays.move', items:moved.map(id=>move(id, id==='node:a:letters'?'person:a':'person:b'))};
  return {workspace, operations:settingFirst?[setting,batch]:[batch,setting]};
}
function edit(operations){return [{type:'view.edit', viewId:'view:layers', operations}];}
function request(session, requestId, operations, expectedRevision=session.revision) {
  return {workspaceId:session.workspaceId, expectedRevision, requestId, action:{kind:'edit', operations}};
}
async function open(workspace, id) {
  const api = createWorkspaceHistoryApi();
  const session = await api.startWorkspaceSession(id, workspace);
  return {api, session};
}
function assertRelationMoved(workspace) {
  const config = workspace.views[0].authoredDisplay;
  const display = config.relationDisplays.find(item=>item.id===displayId);
  assert.equal(display.layerId, 'layer:manuscript');
  assert.equal(display.relationId, 'relation:letter');
  assert.deepEqual(display.branches.map(branch=>branch.id), ['sender','recipient','author']);
  assert.deepEqual(display.branches.map(branch=>branch.participantId), ['person:a','person:b','person:a']);
  for (const branch of display.branches) {
    const node = config.nodeDisplays.find(item=>item.id===branch.nodeDisplayId);
    assert.equal(node.layerId, 'layer:manuscript', `${branch.nodeDisplayId} must move into the relation layer`);
  }
}
async function preview(api, session, operations, requestId) {
  return api.prepareHistoryAction(session, request(session, requestId, operations));
}
async function apply(api, session, operations, requestId) {
  const plan = await preview(api, session, operations, requestId);
  return (await api.commitHistoryAction(session, plan)).session;
}

test('T-ATOMIC-01 relation display and every endpoint migrate atomically in one view.edit', async () => {
  const {workspace, operations:ops} = operations();
  const before = clone(workspace);
  const {api, session} = await open(workspace, 'atomic-one');
  const plan = await preview(api, session, edit(ops), 'atomic-one-request');
  assert.ok(plan);
  assert.deepEqual(await api.loadWorkspaceSession('atomic-one').then(next=>next.workspace), before, 'preview does not write');
  const committed = (await api.commitHistoryAction(session, plan)).session;
  assertRelationMoved(committed.workspace);
  assert.deepEqual(committed.workspace.records, before.records);
  assert.deepEqual(committed.workspace.relations, before.relations);
  assert.deepEqual(committed.workspace.sources, before.sources);
  assert.deepEqual(committed.workspace.citations, before.citations);
  assert.deepEqual(committed.workspace.views[1], before.views[1]);
});

test('T-ATOMIC-02 moving only part of the relation is refused by preview and commit', async () => {
  const {workspace, operations:ops} = operations({moved:['node:a:letters']});
  const before = clone(workspace);
  const {api, session} = await open(workspace, 'atomic-two');
  const serialized = api.serializeWorkspaceSession(session);
  await assert.rejects(preview(api, session, edit(ops), 'atomic-two-request'), /relation-display-layer-mismatch/);
  assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession('atomic-two')), serialized);
  await assert.rejects(api.prepareHistoryAction(session, request(session, 'atomic-two-commit', edit(ops))), /relation-display-layer-mismatch/);
  assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession('atomic-two')), serialized);
  assert.deepEqual(session.workspace, before);
});

test('T-ATOMIC-03 changing only the relation layer without moving endpoints is refused', async () => {
  const {workspace, operations:ops} = operations({moved:[]});
  const before = clone(workspace);
  const {api, session} = await open(workspace, 'atomic-three');
  const serialized = api.serializeWorkspaceSession(session);
  await assert.rejects(preview(api, session, edit(ops), 'atomic-three-request'), /relation-display-layer-mismatch/);
  assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession('atomic-three')), serialized);
  assert.deepEqual(session.workspace, before);
});

test('T-ATOMIC-04 an intermediate illegal state is accepted when the complete final state is legal', async () => {
  const {workspace, operations:ops} = operations();
  const graph = importPack(workspace).editor.snapshot;
  assert.throws(()=>new viewEngine.ViewEditor(workspace.views[0]).transact([ops[0]], graph),
    /relation-display-layer-mismatch/, 'changing the relation layer alone is an illegal intermediate state');
  const {api, session} = await open(workspace, 'atomic-four');
  const plan = await preview(api, session, edit(ops), 'atomic-four-request');
  const committed = (await api.commitHistoryAction(session, plan)).session;
  assertRelationMoved(committed.workspace);
});

test('T-ATOMIC-05 an illegal final state is refused in either operation order', async () => {
  for (const settingFirst of [true, false]) {
    const {workspace, operations:ops} = operations({moved:['node:a:letters'], settingFirst});
    const before = clone(workspace);
    const {api, session} = await open(workspace, settingFirst?'atomic-five-a':'atomic-five-b');
    const serialized = api.serializeWorkspaceSession(session);
    await assert.rejects(preview(api, session, edit(ops), 'atomic-five-request'),
      /relation-display-layer-mismatch|cannot follow the first move/);
    assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession(settingFirst?'atomic-five-a':'atomic-five-b')), serialized);
    assert.deepEqual(session.workspace, before);
  }
});

test('T-ATOMIC-06 undo restores the complete original state', async () => {
  const {workspace, operations:ops} = operations();
  const before = clone(workspace);
  const {api, session} = await open(workspace, 'atomic-six');
  const committed = await apply(api, session, edit(ops), 'atomic-six-move');
  const undone = (await api.commitHistoryAction(committed, await api.prepareHistoryAction(committed,
    {workspaceId:committed.workspaceId, expectedRevision:committed.revision, requestId:'atomic-six-undo', action:{kind:'undo'}}))).session;
  assert.deepEqual(undone.workspace, before);
  assert.equal(undone.canUndo, false);
});

test('T-ATOMIC-07 redo restores the complete target state', async () => {
  const {workspace, operations:ops} = operations();
  const {api, session} = await open(workspace, 'atomic-seven');
  const committed = await apply(api, session, edit(ops), 'atomic-seven-move');
  const undoRequest = {workspaceId:committed.workspaceId, expectedRevision:committed.revision, requestId:'atomic-seven-undo', action:{kind:'undo'}};
  const undone = (await api.commitHistoryAction(committed, await api.prepareHistoryAction(committed, undoRequest))).session;
  const redoRequest = {workspaceId:undone.workspaceId, expectedRevision:undone.revision, requestId:'atomic-seven-redo', action:{kind:'redo'}};
  const redone = (await api.commitHistoryAction(undone, await api.prepareHistoryAction(undone, redoRequest))).session;
  assert.deepEqual(redone.workspace, committed.workspace);
  assertRelationMoved(redone.workspace);
});

test('T-ATOMIC-08 the same requestId produces exactly one history entry', async () => {
  const {workspace, operations:ops} = operations();
  const {api, session} = await open(workspace, 'atomic-eight');
  const firstRequest = request(session, 'atomic-eight-request', edit(ops));
  const firstPlan = await api.prepareHistoryAction(session, firstRequest);
  const first = (await api.commitHistoryAction(session, firstPlan)).session;
  assert.equal(first.revision, 1);
  const replayPlan = await api.prepareHistoryAction(first, firstRequest);
  const replay = await api.commitHistoryAction(first, replayPlan);
  assert.equal(replay.receipt.replayed, true);
  assert.equal(replay.session.revision, 1);
  const serialized = JSON.parse(api.serializeWorkspaceSession(replay.session));
  assert.equal(serialized.state.past.length, 1);
  assert.equal(serialized.state.receipts.length, 1);
  assert.deepEqual(replay.session.workspace, first.workspace);
});

test('T-ATOMIC-09 a preview is refused after the workspace revision changes', async () => {
  const {workspace, operations:ops} = operations();
  const {api, session} = await open(workspace, 'atomic-nine');
  const stalePlan = await preview(api, session, edit(ops), 'atomic-nine-stale');
  const other = await apply(api, session, edit([{type:'view.setting', key:'label', value:'changed'}]), 'atomic-nine-other');
  assert.equal(other.revision, 1);
  await assert.rejects(api.commitHistoryAction(other, stalePlan), /stale|changed/);
  const reloaded = await api.loadWorkspaceSession('atomic-nine');
  assert.equal(reloaded.workspace.views[0].authoredDisplay.relationDisplays.find(d=>d.id===displayId).layerId, 'layer:letters');
  assert.equal(reloaded.revision, 1);
});

test('T-ATOMIC-10 a refused transaction leaves sources, citations, records, relations and other views untouched', async () => {
  const {workspace, operations:ops} = operations({moved:['node:a:letters']});
  const before = clone(workspace);
  const {api, session} = await open(workspace, 'atomic-ten');
  const serialized = api.serializeWorkspaceSession(session);
  await assert.rejects(preview(api, session, edit(ops), 'atomic-ten-request'), /relation-display-layer-mismatch/);
  assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession('atomic-ten')), serialized);
  assert.deepEqual(session.workspace.sources, before.sources);
  assert.deepEqual(session.workspace.citations, before.citations);
  assert.deepEqual(session.workspace.records, before.records);
  assert.deepEqual(session.workspace.relations, before.relations);
  assert.deepEqual(session.workspace.views[1], before.views[1]);
  assert.deepEqual(session.workspace.views[0].authoredDisplay, before.views[0].authoredDisplay);
});

test('prepareWorkspaceBatch preview and history preview agree for the atomic batch', async () => {
  const {workspace, operations:ops} = operations();
  const {api, session} = await open(workspace, 'atomic-preview-consistency');
  const plan = await preview(api, session, edit(ops), 'atomic-preview-consistency-request');
  const committed = (await api.commitHistoryAction(session, plan)).session;
  const batch = prepareWorkspaceBatch(workspace, edit(ops), {preview:true});
  assert.equal(batch.blocked, undefined);
  assert.deepEqual(batch.workspace, committed.workspace);
});
