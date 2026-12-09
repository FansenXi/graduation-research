import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, mkdtemp, writeFile, realpath, rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import * as viewEngine from '../../dist/view-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';
import {executeViewBatch, prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';
import {createWorkspaceStore,previewWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';

const fixture = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
const clone = structuredClone;

function sample() {
  const workspace = clone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:manuscript', name:'手稿', visible:true});
  workspace.citations = [{id:'citation:letter', target:{kind:'relation',id:'relation:letter'}, locator:{sourceId:'source:letter',page:'12'}}];
  return workspace;
}

// P0: an ordinary relation display may only reference displays in its own layer.
// Mechanical move tests isolate the move itself; cross-layer relation handling is
// asserted explicitly by the navigation and authored-display diagnostics tests.
function withoutRelations(workspace) {
  workspace.views[0].authoredDisplay.relationDisplays = [];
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
  assert.equal(preview.entityLabel,'乙');
  assert.equal(preview.sourceLayerId,'layer:letters');
  assert.equal(preview.sourceLayerLabel,'通信');
  assert.equal(preview.targetLayerId,'layer:manuscript');
  assert.equal(preview.targetLayerLabel,'手稿');
  assert.deepEqual(preview.beforePosition,{x:110,y:20});
  assert.deepEqual(preview.afterPosition,{x:240,y:80});
  assert.deepEqual(preview.relations,[{displayId:'display:letter:letters',relationId:'relation:letter',
    relationTypeId:'fixture.correspondence',relationLabel:'通信别名',branchIds:['recipient'],
    beforeLayerIds:['layer:letters'],afterLayerIds:['layer:letters','layer:manuscript']}]);
  assert.deepEqual(preview.conflicts,[]);
  assert.equal(preview.canCommit,true);
  assert.deepEqual(workspace,before,'preview must not mutate the workspace');
});

test('move preview names every affected layer and distinguishes within-layer and cross-layer relationships',()=>{
  const workspace=sample(),graph=importPack(workspace).editor.snapshot;
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,move);
  assert.equal(typeof viewEngine.formatNodeDisplayMoveLayers,'function');
  assert.deepEqual(viewEngine.formatNodeDisplayMoveLayers(preview.relations[0],workspace.views[0].authoredDisplay.layers),{
    before:'通信（层内）',after:'通信、手稿（跨层）',
  });
  assert.deepEqual(viewEngine.formatNodeDisplayMoveLayers({beforeLayerIds:['layer:letters','layer:manuscript'],afterLayerIds:['layer:manuscript']},workspace.views[0].authoredDisplay.layers),{
    before:'通信、手稿（跨层）',after:'手稿（层内）',
  });
});

test('move affects one display only; one undo and redo restore the whole view',()=>{
  const workspace=withoutRelations(sample()),before=clone(workspace),graph=importPack(workspace).editor.snapshot;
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

test('a historical cross-layer relationship stays readable and projected while being diagnosed',async()=>{
  const workspace=sample(),graph=importPack(workspace).editor.snapshot;
  // The old project stored the recipient branch next to a display that was later moved.
  // P0 keeps that shape readable, reports it, and never uses it as navigation.
  const legacy=clone(workspace);
  const movedDisplay=legacy.views[0].authoredDisplay.nodeDisplays.find(display=>display.id==='node:b:letters');
  movedDisplay.layerId='layer:manuscript';
  const issues=viewEngine.diagnoseAuthoredDisplay(legacy.views[0].authoredDisplay);
  assert.ok(issues.some(issue=>issue.kind==='branch'&&issue.reason==='relation-display-layer-mismatch'
    &&issue.displayId==='display:letter:letters'&&issue.branchId==='recipient'&&issue.layerId==='layer:manuscript'));
  const projected=projectAuthoredView(legacy.views[0],graph);
  assert.equal(projected.status,'authored');
  const a=projected.projection.nodes.find(node=>node.kind==='record'&&node.nodeDisplayId==='node:a:letters');
  const b=projected.projection.nodes.find(node=>node.kind==='record'&&node.nodeDisplayId==='node:b:letters');
  assert.equal(a.layerId,'layer:letters');assert.equal(b.layerId,'layer:manuscript');
  const branch=projected.projection.edges.find(edge=>edge.displayId==='display:letter:letters'&&edge.branchId==='recipient');
  assert.equal(branch.relationId,'relation:letter');assert.equal(branch.role,'recipient');assert.equal(branch.participantId,'person:b');
  assert.ok([branch.source,branch.target].includes(b.renderId),'the historical appearance remains the endpoint of the recipient branch');
  const prepared=await prepareAuthoredSpatial({view:legacy.views[0],snapshot:graph});
  const spatial=composePreparedAuthoredSpatial(prepared);
  assert.equal(spatial.status,'authored');
  const spatialBranch=spatial.projection.edges.find(edge=>edge.displayId==='display:letter:letters'&&edge.branchId==='recipient');
  assert.equal(spatialBranch.relationId,'relation:letter');assert.ok(spatialBranch.endpointRenderIds.includes(b.renderId));
  assert.equal(graph.relations.get('relation:letter').fields.source_id,'source:letter');
  assert.deepEqual(viewEngine.authoredLayerDestinations(legacy.views[0].authoredDisplay,'node:b:letters','exit'),[],
    'a historical relationship branch is never turned into a navigation mapping');
  assert.deepEqual(workspace.views[0].authoredDisplay.nodeDisplays.find(display=>display.id==='node:b:letters').layerId,'layer:letters',
    'diagnosing and projecting historical data never mutates the source');
});

test('a new transaction may not introduce a cross-layer relation branch',()=>{
  const workspace=sample(),before=clone(workspace),graph=importPack(workspace).editor.snapshot;
  const editor=new viewEngine.ViewEditor(workspace.views[0]);
  assert.throws(()=>executeViewBatch(editor,[move],graph),/relation-display-layer-mismatch/);
  assert.deepEqual(editor.view,before.views[0],'a rejected move cannot leave a partial relation display');
});

test.todo('a moved cross-layer relationship supports source-aware navigation and reverse focus without changing its historical meaning');

test('target-layer duplicates and same-layer transitions are reported before commit',()=>{
  const workspace=withoutRelations(sample()),config=workspace.views[0].authoredDisplay;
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
  executeViewBatch(editor,[{...move,duplicate:'keep-both',removeTransitions:['transition:b']}],graph);
  assert.deepEqual(editor.view.authoredDisplay.transitions,[]);
  assert.equal(editor.view.authoredDisplay.nodeDisplays.find(item=>item.id==='node:b:manuscript').position.x,50);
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
  const workspace=withoutRelations(sample()),before=clone(workspace);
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
    const workspace=withoutRelations(sample()),inputBytes=JSON.stringify(workspace,null,2)+'\n';
    await writeFile(input,inputBytes);await writeFile(operations,JSON.stringify([wrapped(move)]));
    const preview=spawnSync(process.execPath,['tools/workspace-edit.mjs','preview','--workspace',input,'--operations',operations],{encoding:'utf8'});
    assert.equal(preview.status,0,preview.stderr);
    const details=JSON.parse(preview.stdout).movePreviews;
    assert.equal(details[0].entityLabel,'乙');
    assert.deepEqual(details[0].relations,[],'an isolated move has no relation display to preview');
    assert.equal(details[0].canCommit,true);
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

test('CLI reports an unresolved move conflict and preserves the original workspace',async()=>{
  const tempRoot=await realpath(tmpdir());
  const dir=await mkdtemp(join(tempRoot,'mailuo-move-contract-'));
  try {
    const input=join(dir,'input.json'),operations=join(dir,'operations.json');
    const workspace=sample();
    workspace.views[0].authoredDisplay.nodeDisplays.push({id:'node:b:manuscript',entityId:'person:b',layerId:'layer:manuscript'});
    const inputBytes=JSON.stringify(workspace,null,2)+'\n';
    await writeFile(input,inputBytes);await writeFile(operations,JSON.stringify([wrapped(move)]));
    const preview=spawnSync(process.execPath,['tools/workspace-edit.mjs','preview','--workspace',input,'--operations',operations],{encoding:'utf8'});
    assert.equal(preview.status,0,preview.stderr);
    const result=JSON.parse(preview.stdout);
    assert.equal(result.blocked,true);
    assert.ok(result.movePreviews[0].conflicts.some(item=>item.kind==='duplicate-node-display'));
    assert.deepEqual(result.changes,[]);
    assert.equal(await readFile(input,'utf8'),inputBytes);
  } finally {
    const target=await realpath(dir);
    assert.equal(dirname(target).toLowerCase(),tempRoot.toLowerCase());
    assert.ok(basename(target).startsWith('mailuo-move-contract-'));
    await rm(target,{recursive:true,force:true});
  }
});

test('mutating the actual move implementation to select by entity ID fails the identity-scope assertion',async()=>{
  const moduleUrl=new URL('../../dist/view-engine/src/node-display-move.js',import.meta.url);
  const source=await readFile(moduleUrl,'utf8');
  const needle='item.id === op.id';
  assert.equal(source.split(needle).length-1,1,'the mutation must target the real display-selection expression exactly once');
  const mutant=source.replace(needle,'item.entityId === preview.entityId')
    .replace("from './authored-display.js'",`from '${new URL('./authored-display.js',moduleUrl).href}'`);
  const mutantModule=await import(`data:text/javascript;base64,${Buffer.from(mutant).toString('base64')}`);
  const before=sample(),graph=importPack(before).editor.snapshot,after=clone(before);
  after.views[0].authoredDisplay=mutantModule.applyNodeDisplayMove(before.views[0],graph,move);
  assert.throws(()=>assertExactlyOneDisplayMoved(before,after),/node:b:people must retain/);
});

test('workspace store detects stale previews and retries the same request exactly once',async()=>{
  const tempRoot=await realpath(tmpdir()),dir=await mkdtemp(join(tempRoot,'mailuo-move-contract-'));
  try {
    const store=join(dir,'store'),workspace=withoutRelations(sample());
    await createWorkspaceStore(store,workspace);
    const first=await previewWorkspaceStore(store,{expectedRevision:0,operations:[wrapped(move)]});
    assert.equal(first.revision,0);
    assert.equal((await readWorkspaceStore(store)).revision,0,'preview must not create a new revision');
    const other={type:'view.edit',viewId:'view:layers',operations:[{type:'view.setting',key:'label',value:'外部修改'}]};
    await commitWorkspaceStore(store,{expectedRevision:0,requestId:'other',operations:[other]});
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'move',operations:[wrapped(move)]}),/expected revision 0, actual revision 1/);
    const before=(await readWorkspaceStore(store)).workspace;
    assert.deepEqual(before.views[0].authoredDisplay.nodeDisplays,workspace.views[0].authoredDisplay.nodeDisplays);
    const prepared=await previewWorkspaceStore(store,{expectedRevision:1,operations:[wrapped(move)]});
    assert.equal(prepared.revision,1);
    const firstCommit=await commitWorkspaceStore(store,{expectedRevision:1,requestId:'move',operations:[wrapped(move)]});
    const retry=await commitWorkspaceStore(store,{expectedRevision:1,requestId:'move',operations:[wrapped(move)]});
    assert.equal(firstCommit.revision,2);assert.equal(firstCommit.replayed,false);
    assert.equal(retry.revision,2);assert.equal(retry.replayed,true);
    const final=await readWorkspaceStore(store);
    assert.equal(final.revision,2);
    assertExactlyOneDisplayMoved(before,final.workspace);
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:1,requestId:'move',operations:[wrapped({...move,x:241})]}),/different operations/);
  } finally {
    const target=await realpath(dir);
    assert.equal(dirname(target).toLowerCase(),tempRoot.toLowerCase());
    assert.ok(basename(target).startsWith('mailuo-move-contract-'));
    await rm(target,{recursive:true,force:true});
  }
});
test.todo('a saved .mlproj survives write interruption, detects external changes and opens in a new process');
test.todo('persisted cross-layer relationship rules are enforced identically by preview and commit');
