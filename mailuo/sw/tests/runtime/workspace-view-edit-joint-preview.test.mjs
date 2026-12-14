import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareWorkspaceBatch,prepareWorkspaceBatchV3,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {importPack,importWorkspaceJson,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {ViewEditor,assertViewEditOperationOrder,isViewMoveOperation,modifiesAuthoredDisplay} from '../../dist/view-engine/src/index.js';
import {replayPrefixForPlanning} from '../../dist/view-engine/src/planning.js';
import {planNodeDisplayMoves} from '../../dist/view-engine/src/node-display-move-plan.js';

const fixture = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
const v3Fixture = JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json', import.meta.url), 'utf8'));
const clone = structuredClone;

function sample() {
  const workspace = clone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:third', name:'第三层', visible:true});
  return workspace;
}
function isolated() {
  const workspace = sample();
  workspace.views[0].authoredDisplay.relationDisplays = [];
  return workspace;
}
function move(id, targetLayerId, entityId, x = 300, y = 90) {
  return {type:'node-display.move', id, targetLayerId, x, y, expectedEntityId:entityId};
}
function edit(operations, viewId = 'view:layers') {
  return [{type:'view.edit', viewId, operations}];
}
function preview(workspace, operations, viewId = 'view:layers') {
  return prepareWorkspaceBatch(workspace, edit(operations, viewId), {preview:true});
}
function layers(workspace) {
  return new Map(workspace.views[0].authoredDisplay.nodeDisplays.map(node => [node.id, node.layerId]));
}
function normalizedAuthoredDisplay(view) {
  const display = clone(view.authoredDisplay);
  const byId = (left, right) => left.id.localeCompare(right.id);
  for (const key of ['layers', 'nodeDisplays', 'relationDisplays', 'transitions']) {
    if (Array.isArray(display[key])) display[key].sort(byId);
  }
  for (const relation of display.relationDisplays ?? []) {
    if (Array.isArray(relation.branches)) relation.branches.sort(byId);
  }
  return display;
}
function visibleSession(session) {
  return clone({revision:session.revision, workspace:session.workspace, canUndo:session.canUndo, canRedo:session.canRedo});
}

test('T-R4-01 one joint plan accepts two moves whose first intermediate state is a duplicate', () => {
  const workspace = isolated();
  const result = preview(workspace, [
    move('node:a:letters', 'layer:people', 'person:a'),
    move('node:a:people', 'layer:third', 'person:a')
  ]);
  assert.equal(result.blocked, undefined, JSON.stringify(result));
  assert.equal(result.viewEditPreviews.length, 1);
  const view = result.viewEditPreviews[0];
  assert.equal(view.canCommit, true);
  assert.deepEqual(view.conflicts, []);
  assert.equal(view.operations.length, 2);
  assert.deepEqual(view.operations.map(operation => operation.operationIndex), [0, 1]);
  assert.deepEqual(view.operations[0].nodes.map(node => [node.nodeDisplayId, node.beforeLayerId, node.afterLayerId]),
    [['node:a:letters', 'layer:letters', 'layer:people']]);
  assert.deepEqual(view.operations[1].nodes.map(node => [node.nodeDisplayId, node.beforeLayerId, node.afterLayerId]),
    [['node:a:people', 'layer:people', 'layer:third']]);

  const committed = prepareWorkspaceBatch(workspace, edit([
    move('node:a:letters', 'layer:people', 'person:a'),
    move('node:a:people', 'layer:third', 'person:a')
  ])).workspace;
  assert.deepEqual(layers(committed), new Map([...layers(workspace), ['node:a:letters', 'layer:people'], ['node:a:people', 'layer:third']]));
  assert.equal(committed.views[0].authoredDisplay.nodeDisplays.filter(node => node.entityId === 'person:a' && node.layerId === 'layer:people').length, 1);
});

test('T-R4-02 a single move and a batch move in one view.edit share one final-state plan', () => {
  const workspace = isolated();
  const result = preview(workspace, [
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'node-displays.move', items:[move('node:b:letters', 'layer:third', 'person:b', 320, 100)]}
  ]);
  assert.equal(result.blocked, undefined);
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  assert.equal(result.viewEditPreviews[0].operations.length, 2);
  assert.deepEqual(result.viewEditPreviews[0].operations.map(operation => operation.type), ['node-display.move', 'node-displays.move']);
  assert.deepEqual(result.viewEditPreviews[0].nodeDisplayIds, ['node:a:letters', 'node:b:letters']);
  assert.deepEqual(layers(prepareWorkspaceBatch(workspace, edit([
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'node-displays.move', items:[move('node:b:letters', 'layer:third', 'person:b', 320, 100)]}
  ])).workspace), new Map([...layers(workspace), ['node:a:letters', 'layer:third'], ['node:b:letters', 'layer:third']]));
});

test('T-R4-03 two individually legal moves that end as the same record in one layer are rejected together', () => {
  const workspace = isolated();
  const operations = [
    move('node:a:letters', 'layer:third', 'person:a'),
    move('node:a:people', 'layer:third', 'person:a')
  ];
  assert.equal(preview(workspace, [operations[0]]).blocked, undefined);
  assert.equal(preview(workspace, [operations[1]]).blocked, undefined);
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.equal(result.viewEditPreviews[0].canCommit, false);
  assert.ok(result.viewEditPreviews[0].conflicts.some(conflict => conflict.kind === 'duplicate-node-display'));
  assert.deepEqual(result.workspace, workspace);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /unresolved conflicts/);
});

test('T-R4-04 a relation conflict is reported once and names the relation and its moved branches', () => {
  const workspace = sample();
  workspace.records.push({id:'person:x', typeId:'fixture.person', schemaVersion:1, fields:{name:'X'}});
  workspace.views[0].authoredDisplay.nodeDisplays.push({id:'node:x:people', entityId:'person:x', layerId:'layer:people', position:{x:5, y:5}});
  const result = preview(workspace, [
    move('node:a:letters', 'layer:people', 'person:a'),
    move('node:x:people', 'layer:third', 'person:x')
  ]);
  assert.equal(result.blocked, true);
  const view = result.viewEditPreviews[0];
  const mismatches = view.conflicts.filter(conflict => conflict.kind === 'relation-display-layer-mismatch');
  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].displayId, 'display:letter:letters');
  assert.deepEqual(mismatches[0].affectedNodeDisplayIds, ['node:a:letters']);
  assert.deepEqual([...mismatches[0].affectedBranchIds].sort(), ['author', 'sender']);
  assert.equal(view.relations.filter(relation => relation.displayId === 'display:letter:letters').length, 1);

  const both = preview(workspace, [
    move('node:a:letters', 'layer:people', 'person:a'),
    move('node:b:letters', 'layer:people', 'person:b')
  ]);
  const repeated = both.viewEditPreviews[0].conflicts.filter(conflict => conflict.kind === 'relation-display-layer-mismatch');
  assert.equal(repeated.length, 1, 'one conflict per relation display, even when several branches move');
  assert.deepEqual([...repeated[0].affectedNodeDisplayIds].sort(), ['node:a:letters', 'node:b:letters']);
  assert.deepEqual([...repeated[0].affectedBranchIds].sort(), ['author', 'recipient', 'sender']);
  assert.equal(both.viewEditPreviews[0].relations.filter(relation => relation.displayId === 'display:letter:letters').length, 1);
});

test('T-R4-05 a legal final state reports the final layer changes instead of cleared conflicts', () => {
  const workspace = sample();
  const config = clone(workspace.views[0].authoredDisplay);
  config.relationDisplays = config.relationDisplays.filter(display => display.id === 'display:letter:letters');
  config.nodeDisplays = config.nodeDisplays.filter(node => node.id.endsWith(':letters'));
  config.relationDisplays[0].layerId = 'layer:people';
  const result = preview(workspace, [
    {type:'view.setting', key:'authoredDisplay', value:config},
    {type:'node-displays.move', items:[
      move('node:a:letters', 'layer:people', 'person:a'),
      move('node:b:letters', 'layer:people', 'person:b')
    ]}
  ]);
  assert.equal(result.blocked, undefined);
  const view = result.viewEditPreviews[0];
  assert.equal(view.canCommit, true);
  assert.deepEqual(view.conflicts, []);
  assert.deepEqual(view.nodeDisplayIds, ['node:a:letters', 'node:b:letters']);
  assert.ok(view.operations[0].nodes.every(node => node.afterLayerId === 'layer:people'));
  assert.equal(result.movePreviews.some(preview => preview.conflicts.length > 0), false);

  const committed = prepareWorkspaceBatch(workspace, edit([
    {type:'view.setting', key:'authoredDisplay', value:config},
    {type:'node-displays.move', items:[
      move('node:a:letters', 'layer:people', 'person:a'),
      move('node:b:letters', 'layer:people', 'person:b')
    ]}
  ])).workspace;
  const display = committed.views[0].authoredDisplay;
  assert.deepEqual(display.nodeDisplays.map(node => [node.id, node.layerId]).sort(),
    [['node:a:letters', 'layer:people'], ['node:b:letters', 'layer:people']]);
  assert.equal(display.relationDisplays.length, 1);
  assert.equal(display.relationDisplays[0].layerId, 'layer:people');
  for (const branch of display.relationDisplays[0].branches) {
    assert.equal(display.nodeDisplays.find(node => node.id === branch.nodeDisplayId).layerId, 'layer:people');
  }
  assert.deepEqual(display.nodeDisplays.map(node => [node.id, node.layerId]).sort(),
    view.operations[0].nodes.map(node => [node.nodeDisplayId, node.afterLayerId]).sort());
});

test('T-R4-06 a later view.edit does not rewrite the earlier preview', () => {
  const workspace = isolated();
  const firstEdit = edit([move('node:a:letters', 'layer:third', 'person:a')])[0];
  const secondEdit = edit([move('node:b:letters', 'layer:third', 'person:b')])[0];
  const alone = prepareWorkspaceBatch(workspace, [firstEdit], {preview:true});
  const combined = prepareWorkspaceBatch(workspace, [firstEdit, secondEdit], {preview:true});
  assert.equal(combined.blocked, undefined);
  assert.equal(combined.viewEditPreviews.length, 2);
  assert.deepEqual(combined.viewEditPreviews[0], alone.viewEditPreviews[0]);
  assert.deepEqual(combined.viewEditPreviews[1].nodeDisplayIds, ['node:b:letters']);
  assert.equal(combined.viewEditPreviews[0].operations[0].nodes[0].afterLayerId, 'layer:third');
});

test('T-R4-07 reversing the operation order keeps legality and the final arrangement', () => {
  const workspace = isolated();
  const first = move('node:a:letters', 'layer:third', 'person:a', 301, 91);
  const second = move('node:b:letters', 'layer:third', 'person:b', 302, 92);
  const forward = prepareWorkspaceBatch(workspace, edit([first, second])).workspace;
  const reverse = prepareWorkspaceBatch(workspace, edit([second, first])).workspace;
  assert.deepEqual(layers(forward), layers(reverse));
  for (const node of forward.views[0].authoredDisplay.nodeDisplays) {
    const other = reverse.views[0].authoredDisplay.nodeDisplays.find(item => item.id === node.id);
    assert.deepEqual(other.position, node.position);
  }
  assert.deepEqual(normalizedAuthoredDisplay(forward.views[0]), normalizedAuthoredDisplay(reverse.views[0]));
});

test('T-R4-08 an illegal final state is rejected by both preview and commit', async () => {
  const workspace = sample();
  const before = clone(workspace);
  const operations = [move('node:a:letters', 'layer:people', 'person:a')];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.equal(result.viewEditPreviews[0].canCommit, false);
  assert.ok(result.viewEditPreviews[0].conflicts.some(conflict => conflict.kind === 'relation-display-layer-mismatch'));
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /unresolved conflicts/);
  assert.deepEqual(workspace, before);

  const historyWorkspace = isolated();
  const api = createWorkspaceHistoryApi();
  let session = await api.startWorkspaceSession(historyWorkspace.id, historyWorkspace);
  const request = (requestId, action) => ({workspaceId:historyWorkspace.id, expectedRevision:session.revision, requestId, action});
  const commit = async (requestId, action) => {
    const plan = await api.prepareHistoryAction(session, request(requestId, action));
    session = (await api.commitHistoryAction(session, plan)).session;
  };
  await commit('r4-valid', {kind:'edit', operations:edit([move('node:a:letters', 'layer:third', 'person:a')])});
  const afterValid = visibleSession(session);
  assert.equal(afterValid.revision, 1);
  assert.equal(session.canUndo, true);
  await assert.rejects(
    api.prepareHistoryAction(session, request('r4-invalid', {kind:'edit', operations:edit([
      move('node:a:letters', 'layer:people', 'person:a')
    ])})),
    /unresolved conflicts/
  );
  assert.deepEqual(visibleSession(session), afterValid, 'failed history preview leaves revision, workspace, undo and redo untouched');
  await commit('r4-undo', {kind:'undo'});
  assert.deepEqual(session.workspace, historyWorkspace);
  assert.equal(session.canRedo, true);
  await commit('r4-redo', {kind:'redo'});
  assert.deepEqual(session.workspace, afterValid.workspace);
  assert.equal(session.canUndo, true);
  assert.equal(session.canRedo, false);
});

test('T-R4-09 a view.setting that changes authoredDisplay after a move is rejected by preview and commit', () => {
  const workspace = isolated();
  const before = clone(workspace);
  const setting = {type:'view.setting', key:'authoredDisplay', value:clone(workspace.views[0].authoredDisplay)};
  const operations = [move('node:a:letters', 'layer:third', 'person:a'), setting];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.viewEditPreviews, []);
  const {editor} = importWorkspaceJson(JSON.stringify(workspace), 'local.workspace');
  assert.throws(() => new ViewEditor(workspace.views[0]).transact(operations, editor.snapshot), /cannot follow the first move/);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /cannot follow the first move/);
  assert.deepEqual(workspace, before);
});

test('T-R4-10 node-displays.position between two moves is rejected even for the same node', () => {
  const workspace = isolated();
  const before = clone(workspace);
  const operations = [
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'node-displays.position', layerId:'layer:letters', items:[{id:'node:a:letters', position:{x:11, y:21}}]},
    move('node:b:letters', 'layer:third', 'person:b')
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.viewEditPreviews, []);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /cannot follow the first move/);
  assert.deepEqual(workspace, before);
});

test('T-R4-11 layer.move between two moves is rejected by preview and commit', () => {
  const workspace = isolated();
  const before = clone(workspace);
  const operations = [
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'layer.move', id:'layer:people', index:0},
    move('node:b:letters', 'layer:third', 'person:b')
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.viewEditPreviews, []);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /cannot follow the first move/);
  assert.deepEqual(workspace, before);
});

test('T-R4-12 a view.setting before every move is applied in order by preview and commit', () => {
  const workspace = isolated();
  const config = clone(workspace.views[0].authoredDisplay);
  config.layers.push({id:'layer:four', name:'第四层', visible:true});
  const operations = [
    {type:'view.setting', key:'authoredDisplay', value:config},
    move('node:a:letters', 'layer:third', 'person:a'),
    move('node:b:letters', 'layer:third', 'person:b')
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, undefined);
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace;
  const expected = clone(config);
  for (const item of operations.slice(1)) {
    const node = expected.nodeDisplays.find(candidate => candidate.id === item.id);
    node.layerId = item.targetLayerId;
    node.position = {x:item.x, y:item.y};
    node.fixed = true;
  }
  assert.deepEqual(normalizedAuthoredDisplay({authoredDisplay:result.workspace.views[0].authoredDisplay}), normalizedAuthoredDisplay({authoredDisplay:expected}));
  assert.deepEqual(normalizedAuthoredDisplay(committed.views[0]), normalizedAuthoredDisplay({authoredDisplay:expected}));
  assert.deepEqual(layers(committed), new Map([...layers(workspace), ['node:a:letters', 'layer:third'], ['node:b:letters', 'layer:third']]));
});

test('T-R4-13 a plain position.set after all moves is allowed', () => {
  const workspace = isolated();
  const operations = [
    move('node:a:letters', 'layer:third', 'person:a'),
    move('node:b:letters', 'layer:third', 'person:b'),
    {type:'position.set', id:'node:a:people', x:9, y:8}
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, undefined);
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace;
  assert.deepEqual(committed.views[0].positions['node:a:people'], {x:9, y:8});
  assert.deepEqual(layers(committed), new Map([...layers(workspace), ['node:a:letters', 'layer:third'], ['node:b:letters', 'layer:third']]));
});

test('T-R4-14 a post-move view.setting cannot repair a relation mismatch and bypass the order rule', () => {
  const workspace = sample();
  const before = clone(workspace);
  const fixed = clone(workspace.views[0].authoredDisplay);
  fixed.relationDisplays = fixed.relationDisplays.filter(display => display.id === 'display:letter:letters');
  fixed.relationDisplays[0].layerId = 'layer:people';
  fixed.nodeDisplays = fixed.nodeDisplays.filter(node => node.id === 'node:a:letters' || node.id === 'node:b:letters');
  const operations = [
    move('node:a:letters', 'layer:people', 'person:a'),
    {type:'view.setting', key:'authoredDisplay', value:fixed}
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.viewEditPreviews, []);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /cannot follow the first move/);
  assert.deepEqual(workspace, before);
});

test('T-R4.2-01 a position edit before the first move is replayed into the joint planning base', () => {
  const workspace = isolated();
  const operations = [
    {type:'node-displays.position', layerId:'layer:letters', items:[
      {id:'node:a:letters', position:{x:99, y:88}}
    ]},
    move('node:a:letters', 'layer:third', 'person:a', 3, 4)
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, undefined, JSON.stringify(result));
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  const before = result.movePreviews.find(item => item.operation.id === 'node:a:letters');
  assert.deepEqual(before.beforePosition, {x:99, y:88});
  const previewNode = result.workspace.views[0].authoredDisplay.nodeDisplays.find(node => node.id === 'node:a:letters');
  assert.deepEqual(previewNode.position, {x:3, y:4});
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace;
  const committedNode = committed.views[0].authoredDisplay.nodeDisplays.find(node => node.id === 'node:a:letters');
  assert.deepEqual(committedNode.position, previewNode.position);
});

test('T-R4.2-02 a node added before the first move is visible to the joint planner', () => {
  const workspace = isolated();
  workspace.views[0].authoredDisplay.layers.push({id:'layer:four', name:'第四层', visible:true});
  const operations = [
    {type:'node-display.add', id:'node:new:four', layerId:'layer:four', recordId:'person:a', position:{x:1, y:2}},
    move('node:new:four', 'layer:third', 'person:a', 3, 4)
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, undefined, JSON.stringify(result));
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  const previewNode = result.workspace.views[0].authoredDisplay.nodeDisplays.find(node => node.id === 'node:new:four');
  assert.equal(previewNode.entityId, 'person:a');
  assert.equal(previewNode.layerId, 'layer:third');
  assert.deepEqual(previewNode.position, {x:3, y:4});
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace;
  assert.deepEqual(committed.views[0].authoredDisplay.nodeDisplays.find(node => node.id === 'node:new:four'), previewNode);
  assert.equal(committed.views[0].authoredDisplay.nodeDisplays.filter(node => node.id === 'node:new:four').length, 1);
});

test('T-R4.2-03 a layer.move before the first move is replayed before planning', () => {
  const workspace = isolated();
  const operations = [
    {type:'layer.move', id:'layer:people', index:0},
    move('node:a:letters', 'layer:third', 'person:a', 3, 4)
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, undefined, JSON.stringify(result));
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  assert.deepEqual(result.workspace.views[0].authoredDisplay.layers.map(layer => layer.id),
    ['layer:people', 'layer:letters', 'layer:third']);
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace;
  assert.deepEqual(normalizedAuthoredDisplay(committed.views[0]),
    normalizedAuthoredDisplay({authoredDisplay:result.workspace.views[0].authoredDisplay}));
  assert.deepEqual(committed.views[0].authoredDisplay.layers.map(layer => layer.id),
    ['layer:people', 'layer:letters', 'layer:third']);
});

test('T-R4.2-04 a layer.depth.set before the first move is replayed before planning', async () => {
  const decoded = await decodeWorkspaceV3(JSON.stringify(v3Fixture));
  const view = clone(decoded.views[0]), graph = decoded.editor.snapshot;
  view.authoredDisplay.relationDisplays = [];
  const prefix = [
    {type:'layer.depth.set', id:'layer:first', depth:-4},
    {type:'layer.space.set', id:'layer:first', scale:2, originX:10, originY:20}
  ];
  const moveOp = move('node:b:first', 'layer:second', 'b', 7, 8);
  const depth = value => value.authoredDisplay.layers.find(layer => layer.id === 'layer:first').mailuoLayerDepth.depth;
  const space = value => value.authoredDisplay.layers.find(layer => layer.id === 'layer:first').mailuoLayerSpace;

  // The planning base is the isolated prefix replay, not a manually simulated layer table.
  const replayed = replayPrefixForPlanning(view, prefix, graph, {authoredLayerDepth:'v3'});
  assert.equal(depth(replayed), -4);
  assert.deepEqual({scale:space(replayed).scale, originX:space(replayed).originX, originY:space(replayed).originY}, {scale:2, originX:10, originY:20});
  const plan = planNodeDisplayMoves(replayed, graph, [moveOp]);
  assert.equal(plan.canCommit, true, JSON.stringify(plan.conflicts));
  assert.equal(plan.previews[0].targetLayerId, 'layer:second');

  const editor = new ViewEditor(view);
  editor.transact([...prefix, moveOp], graph, {authoredLayerDepth:'v3'});
  assert.equal(depth({authoredDisplay:editor.view.authoredDisplay}), -4);
  assert.deepEqual({scale:space({authoredDisplay:editor.view.authoredDisplay}).scale, originX:space({authoredDisplay:editor.view.authoredDisplay}).originX, originY:space({authoredDisplay:editor.view.authoredDisplay}).originY}, {scale:2, originX:10, originY:20});
  assert.deepEqual(editor.view.authoredDisplay.nodeDisplays.find(node => node.id === 'node:b:first').position, {x:7, y:8});
  assert.equal(editor.view.authoredDisplay.nodeDisplays.find(node => node.id === 'node:b:first').layerId, 'layer:second');
  const planning = new ViewEditor(replayed);
  planning.transact([moveOp], graph, {authoredLayerDepth:'v3'});
  assert.deepEqual(normalizedAuthoredDisplay(planning.view), normalizedAuthoredDisplay(editor.view));
});

test('T-R4.2-05 a relation display added before the first move is included in the conflict report', () => {
  const workspace = isolated();
  const before = clone(workspace);
  const operations = [
    {type:'relation-display.add', id:'display:new:letters', layerId:'layer:letters', relationId:'relation:letter',
      branches:[
        {id:'sender', role:'sender', nodeDisplayId:'node:a:letters'},
        {id:'recipient', role:'recipient', nodeDisplayId:'node:b:letters'},
        {id:'author', role:'author', nodeDisplayId:'node:a:letters'}
      ]},
    move('node:a:letters', 'layer:third', 'person:a'),
    move('node:b:letters', 'layer:third', 'person:b')
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.equal(result.viewEditPreviews[0].canCommit, false);
  const conflict = result.viewEditPreviews[0].conflicts.find(item =>
    item.kind === 'relation-display-layer-mismatch' && item.displayId === 'display:new:letters');
  assert.ok(conflict, JSON.stringify(result.viewEditPreviews[0]));
  assert.ok(conflict.affectedBranchIds.includes('sender'));
  assert.ok(conflict.affectedBranchIds.includes('recipient'));
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /unresolved conflicts/);
  assert.deepEqual(workspace, before);
});

test('T-R4.2-06 a combined authoredDisplay setting, node add and two moves share one planning base', () => {
  const workspace = isolated();
  const config = clone(workspace.views[0].authoredDisplay);
  config.layers.push({id:'layer:four', name:'第四层', visible:true});
  const operations = [
    {type:'view.setting', key:'authoredDisplay', value:config},
    {type:'node-display.add', id:'node:new:four', layerId:'layer:four', recordId:'person:a', position:{x:1, y:2}},
    move('node:new:four', 'layer:third', 'person:a', 3, 4),
    move('node:a:letters', 'layer:four', 'person:a', 5, 6)
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, undefined, JSON.stringify(result));
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  assert.equal(result.viewEditPreviews[0].operations.length, 2);
  assert.deepEqual(result.viewEditPreviews[0].operations.map(operation => operation.operationIndex), [2, 3]);
  const expected = clone(config);
  expected.nodeDisplays.push({id:'node:new:four', entityId:'person:a', layerId:'layer:four', position:{x:1, y:2}, fixed:true});
  for (const [id, targetLayerId, x, y] of [['node:new:four', 'layer:third', 3, 4], ['node:a:letters', 'layer:four', 5, 6]]) {
    const node = expected.nodeDisplays.find(item => item.id === id);
    node.layerId = targetLayerId;
    node.position = {x, y};
    node.fixed = true;
  }
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace;
  assert.deepEqual(normalizedAuthoredDisplay(committed.views[0]), normalizedAuthoredDisplay({authoredDisplay:expected}));
  assert.deepEqual(normalizedAuthoredDisplay({authoredDisplay:result.workspace.views[0].authoredDisplay}),
    normalizedAuthoredDisplay({authoredDisplay:expected}));
});

test('T-R4.2-07 a failing prefix blocks preview and commit without changing revision, undo or redo', async () => {
  const workspace = isolated();
  const before = clone(workspace);
  const invalidOperations = [
    {type:'relation-display.add', id:'display:bad', layerId:'layer:people', relationId:'relation:letter',
      branches:[{id:'sender', role:'sender', nodeDisplayId:'node:a:letters'}]},
    move('node:a:letters', 'layer:third', 'person:a')
  ];
  const result = preview(workspace, invalidOperations);
  assert.equal(result.blocked, true);
  assert.deepEqual(result.viewEditPreviews, []);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(invalidOperations)), /relation-display-layer-mismatch/);
  assert.deepEqual(workspace, before);

  const api = createWorkspaceHistoryApi();
  let session = await api.startWorkspaceSession(workspace.id, workspace);
  const request = (requestId, action) => ({workspaceId:workspace.id, expectedRevision:session.revision, requestId, action});
  const commit = async (requestId, action) => {
    const plan = await api.prepareHistoryAction(session, request(requestId, action));
    session = (await api.commitHistoryAction(session, plan)).session;
  };
  await commit('r42-valid', {kind:'edit', operations:edit([move('node:a:letters', 'layer:third', 'person:a')])});
  const afterValid = visibleSession(session);
  await assert.rejects(
    api.prepareHistoryAction(session, request('r42-invalid-prefix', {kind:'edit', operations:edit(invalidOperations)})),
    /relation-display-layer-mismatch/
  );
  assert.deepEqual(visibleSession(session), afterValid, 'failing prefix leaves revision, workspace, undo and redo untouched');
});

test('T-R4.2-09 a transition addition and empty layer removal before the first move are replayed', () => {
  const workspace = isolated();
  workspace.views[0].authoredDisplay.layers.push({id:'layer:temp', name:'临时层', visible:true});
  const operations = [
    {type:'layer.remove', id:'layer:temp'},
    {type:'layer-transition.add', id:'route:new', upperNodeDisplayId:'node:a:letters', lowerNodeDisplayId:'node:b:people'},
    move('node:a:letters', 'layer:third', 'person:a')
  ];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, undefined, JSON.stringify(result));
  assert.equal(result.viewEditPreviews[0].canCommit, true);
  const previewed = result.workspace.views[0].authoredDisplay;
  assert.equal(previewed.layers.some(layer => layer.id === 'layer:temp'), false);
  assert.ok(previewed.transitions.some(transition => transition.id === 'route:new'));
  assert.equal(previewed.nodeDisplays.find(node => node.id === 'node:a:letters').layerId, 'layer:third');
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace.views[0].authoredDisplay;
  assert.deepEqual(normalizedAuthoredDisplay({authoredDisplay:committed}), normalizedAuthoredDisplay({authoredDisplay:previewed}));
});

test('T-R4.2-08 the operation order rule still rejects authoredDisplay edits after a move', () => {
  const workspace = isolated();
  const config = clone(workspace.views[0].authoredDisplay);
  const allowed = preview(workspace, [
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'position.set', id:'node:a:people', x:9, y:8},
    {type:'view.setting', key:'label', value:'普通设置'}
  ]);
  assert.equal(allowed.blocked, undefined, JSON.stringify(allowed));
  assert.equal(allowed.viewEditPreviews[0].canCommit, true);
  const committed = prepareWorkspaceBatch(workspace, edit([
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'position.set', id:'node:a:people', x:9, y:8},
    {type:'view.setting', key:'label', value:'普通设置'}
  ])).workspace;
  assert.equal(committed.views[0].label, '普通设置');
  assert.deepEqual(committed.views[0].positions['node:a:people'], {x:9, y:8});

  const authored = preview(workspace, [
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'view.setting', key:'authoredDisplay', value:config}
  ]);
  assert.equal(authored.blocked, true);
  assert.deepEqual(authored.viewEditPreviews, []);

  const positioned = preview(workspace, [
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'node-displays.position', layerId:'layer:letters', items:[{id:'node:b:letters', position:{x:2, y:3}}]}
  ]);
  assert.equal(positioned.blocked, true);
  assert.deepEqual(positioned.viewEditPreviews, []);

  const between = preview(workspace, [
    move('node:a:letters', 'layer:third', 'person:a'),
    {type:'node-displays.position', layerId:'layer:letters', items:[{id:'node:b:letters', position:{x:2, y:3}}]},
    move('node:b:letters', 'layer:third', 'person:b')
  ]);
  assert.equal(between.blocked, true);
  assert.deepEqual(between.viewEditPreviews, []);
});

test('T-R4.2.1-01 planning replay defers the final authoredStyles diagnosis until the whole transaction ends', () => {
  const workspace = isolated(), view = workspace.views[0];
  const graph = importWorkspaceJson(JSON.stringify(workspace), 'local.workspace').editor.snapshot;
  const invalid = {format:'mailuo-authored-styles', version:1, node:{displays:[{nodeDisplayId:'node:missing', style:{shape:'square'}}]}};
  const valid = {format:'mailuo-authored-styles', version:1, node:{displays:[{nodeDisplayId:'node:a:letters', style:{shape:'square'}}]}};
  const operations = [
    {type:'view.setting', key:'authoredStyles', value:invalid},
    move('node:a:people', 'layer:third', 'person:a'),
    {type:'view.setting', key:'authoredStyles', value:valid}
  ];

  const prepared = preview(workspace, operations);
  assert.equal(prepared.blocked, undefined, JSON.stringify(prepared.viewEditPreviews));
  assert.deepEqual(prepared.workspace.views[0].authoredStyles, valid);
  const committed = prepareWorkspaceBatch(workspace, edit(operations)).workspace;
  assert.deepEqual(committed.views[0].authoredStyles, valid);
  assert.deepEqual(committed.views[0].authoredDisplay, prepared.workspace.views[0].authoredDisplay);

  const editor = new ViewEditor(view);
  editor.transact(operations, graph);
  assert.deepEqual(editor.view.authoredStyles, valid);
  assert.deepEqual(prepared.workspace.views[0], committed.views[0]);
  assert.deepEqual(committed.views[0], editor.view);

  const stillInvalid = [
    {type:'view.setting', key:'authoredStyles', value:invalid},
    move('node:a:people', 'layer:third', 'person:a'),
    {type:'view.setting', key:'authoredStyles', value:invalid}
  ];
  assert.throws(() => new ViewEditor(view).transact(stillInvalid, graph), /authoredStyles introduces invalid references/);
  assert.equal(preview(workspace, stillInvalid).blocked, true);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(stillInvalid)), /authoredStyles introduces invalid references/);
});

test('T-R4.2.1-02A real V3 workspace entry previews and commits depth/space before a move', async () => {
  const base = clone(v3Fixture), viewId = 'view:qa';
  const config = clone(base.views.find(view => view.id === viewId).authoredDisplay);
  const authoredLayer = config.layers.find(item => item.id === 'layer:first');
  authoredLayer.mailuoLayerSpace = {format:'mailuo-authored-layer-space', version:1, scale:2, originX:10, originY:20};
  const operations = [
    {type:'view.setting', key:'authoredDisplay', value:config},
    {type:'layer.depth.set', id:'layer:first', depth:-4},
    move('node:c:second', 'layer:first', 'c')
  ];
  const prepared = await prepareWorkspaceBatchV3(base, edit(operations, viewId), {preview:true});
  assert.equal(prepared.blocked, undefined, JSON.stringify(prepared.viewEditPreviews));
  assert.equal(prepared.viewEditPreviews?.[0]?.canCommit, true);
  const after = prepared.workspace;
  const layer = after.views[0].authoredDisplay.layers.find(item => item.id === 'layer:first');
  assert.equal(layer.mailuoLayerDepth.depth, -4);
  assert.deepEqual({scale:layer.mailuoLayerSpace.scale, originX:layer.mailuoLayerSpace.originX, originY:layer.mailuoLayerSpace.originY}, {scale:2, originX:10, originY:20});
  assert.equal(after.views[0].authoredDisplay.nodeDisplays.find(item => item.id === 'node:c:second').layerId, 'layer:first');

  const committed = await prepareWorkspaceBatchV3(base, edit(operations, viewId));
  assert.deepEqual(committed.workspace, after);
  assert.deepEqual(base, clone(v3Fixture));

  const api = createWorkspaceHistoryApi();
  let session = await api.startWorkspaceSession(base.id, base);
  const request = (requestId, action) => ({workspaceId:base.id, expectedRevision:session.revision, requestId, action});
  let plan = await api.prepareHistoryAction(session, request('r421-v3-edit', {kind:'edit', operations:edit(operations, viewId)}));
  session = (await api.commitHistoryAction(session, plan)).session;
  assert.deepEqual(session.workspace, after);
  plan = await api.prepareHistoryAction(session, request('r421-v3-undo', {kind:'undo'}));
  session = (await api.commitHistoryAction(session, plan)).session;
  assert.deepEqual(session.workspace, base);
  plan = await api.prepareHistoryAction(session, request('r421-v3-redo', {kind:'redo'}));
  session = (await api.commitHistoryAction(session, plan)).session;
  assert.deepEqual(session.workspace, after);
});

test('T-R4.2.1-02B ViewEditor replays layer.space.set into the planning base and commits it atomically', async () => {
  const decoded = await decodeWorkspaceV3(JSON.stringify(v3Fixture));
  const original = clone(decoded.raw.views.find(view => view.id === 'view:qa'));
  const graph = decoded.editor.snapshot, options = {authoredLayerDepth:'v3'};
  const prefix = [{type:'layer.space.set', id:'layer:first', scale:2, originX:10, originY:20}];

  const planning = replayPrefixForPlanning(original, prefix, graph, options);
  const planningLayer = planning.authoredDisplay.layers.find(item => item.id === 'layer:first');
  assert.deepEqual({scale:planningLayer.mailuoLayerSpace.scale, originX:planningLayer.mailuoLayerSpace.originX, originY:planningLayer.mailuoLayerSpace.originY}, {scale:2, originX:10, originY:20});
  assert.equal(planning.authoredDisplay.nodeDisplays.find(item => item.id === 'node:c:second').layerId, 'layer:second');

  const operations = [...prefix, move('node:c:second', 'layer:first', 'c')];
  const planned = planNodeDisplayMoves(planning, graph, [operations[1]]);
  assert.equal(planned.canCommit, true, JSON.stringify(planned.conflicts));
  assert.deepEqual(planned.conflicts, []);
  const expected = replayPrefixForPlanning(original, operations, graph, options);
  const editor = new ViewEditor(original);
  editor.transact(operations, graph, options);
  assert.deepEqual(editor.view, expected);
  const layer = editor.view.authoredDisplay.layers.find(item => item.id === 'layer:first');
  assert.equal(layer.mailuoLayerDepth.depth, decoded.raw.views.find(view => view.id === 'view:qa').authoredDisplay.layers.find(item => item.id === 'layer:first').mailuoLayerDepth.depth);
  assert.deepEqual({scale:layer.mailuoLayerSpace.scale, originX:layer.mailuoLayerSpace.originX, originY:layer.mailuoLayerSpace.originY}, {scale:2, originX:10, originY:20});
  assert.equal(editor.view.authoredDisplay.nodeDisplays.find(item => item.id === 'node:c:second').layerId, 'layer:first');
  assert.equal(editor.canUndo, true);
  editor.undo();
  assert.deepEqual(editor.view, original);
  editor.redo();
  assert.deepEqual(editor.view, expected);
});

test('T-R4.2.1-03 a prefix that fails while replaying blocks preview and commit without mutating the editor', async () => {
  const workspace = isolated(), view = workspace.views[0], before = clone(workspace);
  const graph = importWorkspaceJson(JSON.stringify(workspace), 'local.workspace').editor.snapshot;
  const prefix = [{type:'layer.depth.set', id:'layer:letters', depth:-2}];
  assert.throws(() => replayPrefixForPlanning(view, prefix, graph), /V3|validated/i);

  const operations = [...prefix, move('node:a:people', 'layer:third', 'person:a')];
  const prepared = preview(workspace, operations);
  assert.equal(prepared.blocked, true);
  assert.deepEqual(prepared.viewEditPreviews, []);
  assert.deepEqual(workspace, before);
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /V3|validated/i);

  const editor = new ViewEditor(view), session = editor.exportSession();
  assert.throws(() => editor.transact(operations, graph), /V3|validated/i);
  assert.deepEqual(editor.exportSession(), session);
  assert.equal(editor.canUndo, false);
  assert.equal(editor.canRedo, false);

  const api = createWorkspaceHistoryApi();
  let history = await api.startWorkspaceSession(workspace.id, workspace);
  const snapshot = visibleSession(history);
  await assert.rejects(api.prepareHistoryAction(history, {workspaceId:workspace.id, expectedRevision:history.revision,
    requestId:'r421-prefix-failure', action:{kind:'edit', operations:edit(operations)}}));
  assert.deepEqual(visibleSession(history), snapshot);
});

test('T-R4.2.1-04 every ViewOp type has one order and authoredDisplay classification', () => {
  const cases = [
    {op:{type:'position.set', id:'node:a:people', x:1, y:2}, move:false, modifies:false},
    {op:{type:'position.remove', id:'node:a:people'}, move:false, modifies:false},
    {op:{type:'view.setting', key:'authoredDisplay', value:{}}, move:false, modifies:true},
    {op:{type:'view.setting', key:'authoredStyles', value:{}}, move:false, modifies:false},
    {op:{type:'node-display.move', id:'node:a:people', targetLayerId:'layer:third', x:1, y:2}, move:true, modifies:false},
    {op:{type:'node-displays.move', items:[]}, move:true, modifies:false},
    {op:{type:'node-displays.position', layerId:'layer:letters', items:[]}, move:false, modifies:true},
    {op:{type:'layer.visibility.set', id:'layer:letters', visible:false}, move:false, modifies:true},
    {op:{type:'layer.depth.set', id:'layer:letters', depth:-1}, move:false, modifies:true},
    {op:{type:'layer.space.set', id:'layer:letters', scale:2, originX:0, originY:0}, move:false, modifies:true},
    {op:{type:'node-display.add', id:'node:new', layerId:'layer:letters', recordId:'person:new'}, move:false, modifies:true},
    {op:{type:'relation-display.add', id:'relation-display:new', layerId:'layer:letters', relationId:'relation:new',
      branches:[{id:'branch:new', role:'person', nodeDisplayId:'node:a:people'}]}, move:false, modifies:true},
    {op:{type:'layer-transition.add', id:'transition:new', upperNodeDisplayId:'node:a:people', lowerNodeDisplayId:'node:a:letters'}, move:false, modifies:true},
    {op:{type:'layer.move', id:'layer:letters', index:1}, move:false, modifies:true},
    {op:{type:'layer.remove', id:'layer:letters'}, move:false, modifies:true}
  ];
  const prefix = [move('node:a:people', 'layer:third', 'person:a')];
  for (const item of cases) {
    assert.equal(isViewMoveOperation(item.op), item.move, item.op.type);
    assert.equal(modifiesAuthoredDisplay(item.op), item.modifies, item.op.type);
    if (item.move || !item.modifies) assert.doesNotThrow(() => assertViewEditOperationOrder([...prefix, item.op]), item.op.type);
    else assert.throws(() => assertViewEditOperationOrder([...prefix, item.op]), /cannot follow the first move/, item.op.type);
  }
});

test('P0-FINAL multiple viewIds plan independently and a conflict never rewrites the other view',()=>{
  const base = clone(fixture);
  base.views.push({...clone(base.views[0]), id:'view:second'});
  const second = base.views.at(-1);
  for (const view of [base.views[0], second]) view.authoredDisplay.layers.push({id:'layer:third', name:'第三层', visible:true});
  second.authoredDisplay.relationDisplays = [];
  const moveEdit = viewId => ({type:'view.edit', viewId, operations:[{type:'node-display.move',
    id:'node:a:letters', targetLayerId:'layer:third', x:240, y:80}]});
  const valid = moveEdit('view:second'), invalid = moveEdit('view:layers');
  const preview = prepareWorkspaceBatch(base, [valid, invalid], {preview:true});
  assert.equal(preview.blocked, true);
  assert.deepEqual(preview.workspace, base, 'a blocked preview never rewrites the input workspace');
  assert.equal(preview.viewEditPreviews.find(item => item.viewId === 'view:second').canCommit, true);
  const blockedView = preview.viewEditPreviews.find(item => item.viewId === 'view:layers');
  assert.equal(blockedView.canCommit, false);
  assert.ok(blockedView.conflicts.some(item => item.kind === 'relation-display-layer-mismatch'));

  const legal = clone(base); legal.views[0].authoredDisplay.relationDisplays = [];
  const forward = prepareWorkspaceBatch(legal, [valid, invalid]).workspace;
  const reverse = prepareWorkspaceBatch(legal, [invalid, valid]).workspace;
  assert.deepEqual(forward, reverse, 'operation order does not change the final state');
  for (const viewId of ['view:layers', 'view:second']) {
    const view = forward.views.find(item => item.id === viewId);
    assert.equal(view.authoredDisplay.nodeDisplays.find(item => item.id === 'node:a:letters').layerId, 'layer:third');
  }
});
test('P0-FINAL a plain view.setting after a move is allowed and stays ordered',()=>{
  const workspace = clone(fixture);
  workspace.views[0].authoredDisplay.relationDisplays = [];
  workspace.views[0].authoredDisplay.layers.push({id:'layer:third', name:'第三层', visible:true});
  const view = workspace.views[0], graph = importPack(workspace).editor.snapshot, editor = new ViewEditor(view);
  const operations = [{type:'node-display.move', id:'node:a:letters', targetLayerId:'layer:third', x:5, y:6},
    {type:'view.setting', key:'labels', value:{fields:[], separator:' '}}];
  assert.doesNotThrow(() => assertViewEditOperationOrder(operations));
  editor.transact(operations, graph);
  assert.equal(editor.view.authoredDisplay.nodeDisplays.find(node => node.id === 'node:a:letters').layerId, 'layer:third');
  assert.deepEqual(editor.view.labels, {fields:[], separator:' '});
  assert.equal(editor.undo(), true);
  assert.equal(editor.view.authoredDisplay.nodeDisplays.find(node => node.id === 'node:a:letters').layerId, 'layer:letters');
  assert.equal(editor.redo(), true);
  assert.deepEqual(editor.view.labels, {fields:[], separator:' '});
});
test('planning replay is isolated from the ordinary ViewEditor API and never bypasses final diagnosis',()=>{
  const view = clone(fixture.views[0]);
  const before = clone(view);
  assert.equal(Object.hasOwn(ViewEditor, 'replayPrefixForPlanning'), false, 'ordinary API exposes no diagnosis bypass');
  const graph = importPack(clone(fixture)).editor.snapshot;
  const planned = replayPrefixForPlanning(view, [{type:'layer.depth.set', id:'layer:letters', depth:-1}], graph, {authoredLayerDepth:'v3'});
  assert.equal(planned.authoredDisplay.layers.find(layer => layer.id === 'layer:letters').mailuoLayerDepth.depth, -1);
  assert.deepEqual(view, before, 'planning never mutates its input view');
  const operations = [{type:'node-display.move', id:'node:a:people', targetLayerId:'layer:letters', x:1, y:2}];
  assert.throws(() => new ViewEditor(view).transact(operations, graph), /relation-display-layer-mismatch/,
    'the ordinary transaction still diagnoses the complete final state');
});

test('visibility changes only the intended flag and matches a complete replacement, including extensions',()=>{
  const base=sample(),display=base.views[0].authoredDisplay;
  display.custom={meta:['extra']};
  display.layers[0].custom={raw:1};
  const expected=clone(display);
  const layer=expected.layers[0];
  layer.visible=!layer.visible;
  const op={type:'layer.visibility.set',id:layer.id,visible:layer.visible};
  const full=prepareWorkspaceBatch(base,edit([{type:'view.setting',key:'authoredDisplay',value:expected}]));
  const compact=prepareWorkspaceBatch(base,edit([op]));
  assert.deepEqual(compact,full);
  assert.equal(JSON.stringify(compact.workspace),JSON.stringify(full.workspace));
  assert.notEqual(display.layers[0].visible,layer.visible);
  for(const invalid of [{...op,id:'absent'},{...op,visible:'false'},{...op,foo:1}]){
    assert.throws(()=>prepareWorkspaceBatch(base,edit([invalid])));
  }
});
