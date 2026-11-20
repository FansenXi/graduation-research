import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, writeFile, realpath, rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import * as viewEngine from '../../dist/view-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';
import {executeViewBatch, prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const fixture = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
const clone = structuredClone;

function sample() {
  const workspace = clone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:manuscript', name:'手稿', visible:true});
  workspace.citations = [{id:'citation:letter', target:{kind:'relation',id:'relation:letter'}, locator:{sourceId:'source:letter',page:'12'}}];
  return workspace;
}

const move = {type:'node-display.move',id:'node:b:letters',targetLayerId:'layer:manuscript',x:240,y:80,expectedEntityId:'person:b'};
const wrapped = op => ({type:'view.edit',viewId:'view:layers',operations:[op]});

function assertExactlyOneDisplayMoved(before, after) {
  const original = before.views[0].authoredDisplay;
  const changed = after.views[0].authoredDisplay;
  assert.deepEqual(changed.nodeDisplays.find(item=>item.id==='node:b:letters'),
    {...original.nodeDisplays.find(item=>item.id==='node:b:letters'),layerId:'layer:manuscript',position:{x:240,y:80},fixed:true},
    'the selected display must move to the requested layer and coordinates');
  assert.deepEqual(changed.nodeDisplays.find(item=>item.id==='node:b:people'),
    original.nodeDisplays.find(item=>item.id==='node:b:people'),
    'node:b:people must retain its original layer, coordinates and metadata');
  for (const id of ['node:a:letters','node:a:people'])
    assert.deepEqual(changed.nodeDisplays.find(item=>item.id===id),original.nodeDisplays.find(item=>item.id===id),`${id} must remain unchanged`);
  assert.deepEqual(changed.relationDisplays,original.relationDisplays,'relation displays, branches and roles must retain their IDs');
  assert.deepEqual(after.records,before.records,'shared node data must not change');
  assert.deepEqual(after.relations,before.relations,'historical relation fields and participants must not change');
  assert.deepEqual(after.sources,before.sources,'sources must not change');
  assert.deepEqual(after.citations,before.citations,'citations must not change');
  assert.deepEqual(after.views[1],before.views[1],'other views must not change');
}

test('preview reports the exact display and its relationship without changing the input',()=>{
  const workspace=sample(),before=clone(workspace),graph=importPack(workspace).editor.snapshot;
  assert.equal(typeof viewEngine.previewNodeDisplayMove,'function','a shared preview function must be exported');
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,move);
  assert.equal(preview.entityId,'person:b');
  assert.equal(preview.sourceLayerId,'layer:letters');
  assert.equal(preview.targetLayerId,'layer:manuscript');
  assert.deepEqual(preview.beforePosition,{x:110,y:20});
  assert.deepEqual(preview.afterPosition,{x:240,y:80});
  assert.deepEqual(preview.relations,[{displayId:'display:letter:letters',relationId:'relation:letter',
    relationTypeId:'fixture.correspondence',branchIds:['recipient'],
    beforeLayerIds:['layer:letters'],afterLayerIds:['layer:letters','layer:manuscript']}]);
  assert.deepEqual(preview.conflicts,[]);
  assert.equal(preview.canCommit,true);
  assert.deepEqual(workspace,before,'preview must not mutate the workspace');
});

test('move affects one display only; one undo and redo restore the whole view',()=>{
  const workspace=sample(),before=clone(workspace),graph=importPack(workspace).editor.snapshot;
  const editor=new viewEngine.ViewEditor(workspace.views[0]);
  executeViewBatch(editor,[move],graph);
  const updated={...workspace,views:[editor.view,workspace.views[1]]};
  assertExactlyOneDisplayMoved(before,updated);
  assert.equal(editor.undo(),true);
  assert.deepEqual(editor.view,before.views[0],'one undo must restore the complete prior view');
  assert.equal(editor.redo(),true);
  assert.deepEqual(editor.view,updated.views[0],'redo must restore the exact moved view');
  assert.deepEqual(workspace,before);
});

test('target-layer duplicates and same-layer transitions are reported before commit',()=>{
  const workspace=sample(),config=workspace.views[0].authoredDisplay;
  config.nodeDisplays.push({id:'node:b:manuscript',entityId:'person:b',layerId:'layer:manuscript',position:{x:50,y:60}});
  config.transitions=[{id:'transition:b',upperNodeDisplayId:'node:b:letters',lowerNodeDisplayId:'node:b:manuscript'}];
  const graph=importPack(workspace).editor.snapshot;
  assert.equal(typeof viewEngine.previewNodeDisplayMove,'function','a shared preview function must be exported');
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,move);
  assert.equal(preview.canCommit,false);
  assert.ok(preview.conflicts.some(item=>item.kind==='duplicate-node-display'&&item.existingDisplayIds.includes('node:b:manuscript')));
  assert.ok(preview.conflicts.some(item=>item.kind==='transition-same-layer'&&item.transitionId==='transition:b'));
  const editor=new viewEngine.ViewEditor(workspace.views[0]),before=editor.exportSession();
  assert.throws(()=>executeViewBatch(editor,[move],graph));
  assert.deepEqual(editor.exportSession(),before,'unresolved conflicts cannot add history or partially edit the view');
});

test('a layer-pair policy can block the relationship without changing its type or evidence',()=>{
  const workspace=sample(),before=clone(workspace),graph=importPack(workspace).editor.snapshot;
  assert.equal(typeof viewEngine.previewNodeDisplayMove,'function','a shared preview function must be exported');
  const policy={allowedRelationTypes:()=>['fixture.writing']};
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,move,policy);
  assert.equal(preview.canCommit,false);
  assert.ok(preview.conflicts.some(item=>item.kind==='relation-type-not-permitted'&&item.relationId==='relation:letter'));
  assert.deepEqual(workspace,before);
});

test('workspace command applies the same operation and CLI discovery exposes it',async()=>{
  const workspace=sample(),before=clone(workspace);
  const prepared=prepareWorkspaceBatch(workspace,[wrapped(move)]);
  assertExactlyOneDisplayMoved(before,prepared.workspace);
  assert.deepEqual(workspace,before);
  const cli=spawnSync(process.execPath,['tools/workspace-edit.mjs','operations','describe','view.edit','--json'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);
  const contract=JSON.parse(cli.stdout);
  const variants=contract.operation.input.properties.operations.items.oneOf;
  assert.ok(variants.some(item=>item.properties.type.const==='node-display.move'),'CLI must describe the nested move command');
});

test('CLI preview does not modify its input; CLI apply writes only the intended display',async()=>{
  const tempRoot=await realpath(tmpdir());
  const dir=await mkdtemp(join(tempRoot,'mailuo-move-contract-'));
  try {
    const input=join(dir,'input.json'),operations=join(dir,'operations.json'),output=join(dir,'output.json');
    const workspace=sample(),inputBytes=JSON.stringify(workspace,null,2)+'\n';
    await writeFile(input,inputBytes);await writeFile(operations,JSON.stringify([wrapped(move)]));
    const preview=spawnSync(process.execPath,['tools/workspace-edit.mjs','preview','--workspace',input,'--operations',operations],{encoding:'utf8'});
    assert.equal(preview.status,0,preview.stderr);
    assert.equal(await readFile(input,'utf8'),inputBytes,'preview must leave the source bytes unchanged');
    const apply=spawnSync(process.execPath,['tools/workspace-edit.mjs','apply','--workspace',input,'--operations',operations,'--output',output],{encoding:'utf8'});
    assert.equal(apply.status,0,apply.stderr);
    assertExactlyOneDisplayMoved(workspace,JSON.parse(await readFile(output,'utf8')));
    assert.equal(await readFile(input,'utf8'),inputBytes,'CLI apply must not overwrite the source');
  } finally {
    const target=await realpath(dir);
    assert.equal(dirname(target).toLowerCase(),tempRoot.toLowerCase(),'temporary cleanup must stay inside the temp directory');
    assert.ok(basename(target).startsWith('mailuo-move-contract-'),'temporary cleanup must use this test directory');
    await rm(target,{recursive:true,force:true});
  }
});

test('a faulty implementation that moves both displays fails the identity-scope assertion',()=>{
  const before=sample(),mutant=clone(before);
  for(const display of mutant.views[0].authoredDisplay.nodeDisplays.filter(item=>item.entityId==='person:b')) {
    display.layerId='layer:manuscript';display.position={x:240,y:80};display.fixed=true;
  }
  assert.throws(()=>assertExactlyOneDisplayMoved(before,mutant),/node:b:people must retain/);
});

test.todo('cached workspace revision conflicts and request-id retries use the move command without duplication');
test.todo('a saved .mlproj survives write interruption, detects external changes and opens in a new process');
