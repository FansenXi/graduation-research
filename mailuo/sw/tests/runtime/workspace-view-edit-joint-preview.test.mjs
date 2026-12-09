import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const fixture = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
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
function edit(operations) {
  return [{type:'view.edit', viewId:'view:layers', operations}];
}
function preview(workspace, operations) {
  return prepareWorkspaceBatch(workspace, edit(operations), {preview:true});
}
function layers(workspace) {
  return new Map(workspace.views[0].authoredDisplay.nodeDisplays.map(node => [node.id, node.layerId]));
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
});

test('T-R4-08 an illegal final state is rejected by both preview and commit', () => {
  const workspace = sample();
  const before = clone(workspace);
  const operations = [move('node:a:letters', 'layer:people', 'person:a')];
  const result = preview(workspace, operations);
  assert.equal(result.blocked, true);
  assert.equal(result.viewEditPreviews[0].canCommit, false);
  assert.ok(result.viewEditPreviews[0].conflicts.some(conflict => conflict.kind === 'relation-display-layer-mismatch'));
  assert.throws(() => prepareWorkspaceBatch(workspace, edit(operations)), /unresolved conflicts/);
  assert.deepEqual(workspace, before);
});
