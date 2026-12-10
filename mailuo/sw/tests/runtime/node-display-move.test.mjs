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
import {executeViewBatch, prepareWorkspaceBatch, createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {createWorkspaceStore,previewWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';
import {convertWorkspaceToProject,decodeProject,encodeProject,openProjectSession,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
import {projectFileTarget} from '../../tools/project-file-io.mjs';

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
  assert.deepEqual(preview.conflicts,[{kind:'relation-display-layer-mismatch',
    id:'relation-display-layer-mismatch:display:letter:letters',
    displayId:'display:letter:letters',relationId:'relation:letter',
    affectedNodeDisplayIds:['node:b:letters'],affectedBranchIds:['recipient'],
    beforeLayerIds:['layer:letters'],afterLayerIds:['layer:letters','layer:manuscript'],choices:['cancel']}],
  'the preview must report the structural conflict that commit would reject');
  assert.equal(preview.canCommit,false);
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

test('a moved cross-layer relationship supports source-aware navigation and reverse focus without changing its historical meaning',()=>{
  const workspace=withoutRelations(sample()),config=workspace.views[0].authoredDisplay;
  const imported=importPack(workspace),editor=new viewEngine.ViewEditor(workspace.views[0]);
  const relationBefore=clone([...imported.editor.snapshot.relations.values()]);
  const citationsBefore=clone(workspace.citations);
  executeViewBatch(editor,[move],imported.editor.snapshot);
  editor.transact([{type:'layer-transition.add',id:'transition:moved-a-b',
    upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:letters'}],imported.editor.snapshot);
  const current=editor.view.authoredDisplay,graph=imported.editor.snapshot,schema=imported.editor.schema;
  assert.equal(current.nodeDisplays.find(node=>node.id==='node:b:letters').layerId,'layer:manuscript');
  assert.deepEqual(current.relationDisplays,[],'the test removes the invalid cross-layer display, not the historical relation');
  const query=nodeDisplayId=>({viewId:'view:layers',config:current,graph,schema,nodeDisplayId,
    targetLayerId:nodeDisplayId==='node:a:letters'?'layer:manuscript':'layer:letters',citationIndex:workspace.citations});
  const forward=viewEngine.resolveAuthoredLayerNavigation(query('node:a:letters'));
  assert.equal(forward.kind,'target');assert.equal(forward.target.nodeDisplayId,'node:b:letters');
  assert.deepEqual(forward.target.mappingIds,['transition:moved-a-b']);
  const expectedEvidence=[{relationId:'relation:letter',relationTypeId:'fixture.correspondence',sourceIds:['source:letter'],
    citationState:'available',citations:[{id:'citation:letter',status:'unknown',sourceId:'source:letter'}]}];
  assert.deepEqual(forward.target.evidence,expectedEvidence);
  const reverse=viewEngine.resolveAuthoredLayerNavigation(query('node:b:letters'));
  assert.equal(reverse.kind,'target');assert.equal(reverse.target.nodeDisplayId,'node:a:letters');
  assert.deepEqual(reverse.target.evidence,expectedEvidence,'reverse focus uses the same explicit mapping and evidence');
  assert.deepEqual([...imported.editor.snapshot.relations.values()],relationBefore,'the move and navigation never rewrite history');
  assert.deepEqual(workspace.citations,citationsBefore);
  const rolesAfter=imported.editor.snapshot.relations.get('relation:letter').roles;
  assert.deepEqual(rolesAfter,{sender:['person:a'],recipient:['person:b'],author:['person:a']});
});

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
  const mutant=source.replace(needle,'item.entityId === op.expectedEntityId')
    .replace(/from '\.\/([^']+)'/g,(_,file)=>`from '${new URL(`./${file}`,moduleUrl).href}'`);
  const mutantModule=await import(`data:text/javascript;base64,${Buffer.from(mutant).toString('base64')}`);
  const before=sample(),graph=importPack(before).editor.snapshot;
  const within={...move,targetLayerId:'layer:letters',x:55,y:65};
  const changedIds=config=>config.nodeDisplays.filter(node=>node.position.x===55&&node.position.y===65).map(node=>node.id);
  const real=viewEngine.applyNodeDisplayMove(before.views[0],graph,within);
  assert.deepEqual(changedIds(real),['node:b:letters'],'the real implementation moves only the selected display');
  const mutated=mutantModule.applyNodeDisplayMove(before.views[0],graph,within);
  assert.deepEqual(changedIds(mutated),['node:b:letters','node:b:people'],
    'selecting by entity ID must move the other display of the same record');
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
test('T-MOVE-01 preview and commit agree on rejecting a cross-layer relation display',()=>{
  const workspace=sample(),before=clone(workspace),graph=importPack(workspace).editor.snapshot;
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,move);
  assert.equal(preview.canCommit,false);
  assert.equal(preview.conflicts.length,1);
  const conflict=preview.conflicts[0];
  assert.equal(conflict.kind,'relation-display-layer-mismatch');
  assert.equal(conflict.displayId,'display:letter:letters');
  assert.equal(conflict.relationId,'relation:letter');
  assert.deepEqual(conflict.affectedNodeDisplayIds,['node:b:letters']);
  assert.deepEqual(conflict.affectedBranchIds,['recipient']);
  assert.deepEqual(conflict.beforeLayerIds,['layer:letters']);
  assert.deepEqual(conflict.afterLayerIds,['layer:letters','layer:manuscript']);
  assert.deepEqual(conflict.choices,['cancel']);
  const batch=viewEngine.previewNodeDisplayBatchMove(workspace.views[0],graph,{type:'node-displays.move',items:[
    {...move,id:'node:a:letters',expectedEntityId:'person:a',x:240,y:80},move]});
  assert.equal(batch.conflicts.length,1,'one relation display owns one conflict, not one per moved node');
  assert.deepEqual(batch.nodes.map(node=>node.conflictIds),[[conflict.id],[conflict.id]]);
  assert.equal(batch.nodes[0].conflicts[0],batch.conflicts[0],'previews reference the shared conflict object');
  const editor=new viewEngine.ViewEditor(workspace.views[0]);
  assert.throws(()=>executeViewBatch(editor,[move],graph),/relation-display-layer-mismatch/);
  assert.deepEqual(editor.view,before.views[0]);
  assert.deepEqual(workspace,before);
});

test('T-MOVE-02 a within-layer move of a relation participant stays allowed',()=>{
  const workspace=sample(),graph=importPack(workspace).editor.snapshot;
  const within={...move,targetLayerId:'layer:letters',x:55,y:65};
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,within);
  assert.equal(preview.canCommit,true);assert.deepEqual(preview.conflicts,[]);
  const editor=new viewEngine.ViewEditor(workspace.views[0]);
  executeViewBatch(editor,[within],graph);
  assert.equal(editor.view.authoredDisplay.relationDisplays[0].layerId,'layer:letters');
  assert.deepEqual(editor.view.authoredDisplay.relationDisplays,workspace.views[0].authoredDisplay.relationDisplays);
});

test('T-MOVE-03 moving every branch into the relation display layer is allowed',()=>{
  const workspace=sample(),config=workspace.views[0].authoredDisplay;
  config.relationDisplays[0].layerId='layer:manuscript';
  const graph=importPack(workspace).editor.snapshot;
  const items=[move,{...move,id:'node:a:letters',expectedEntityId:'person:a',x:240,y:80}];
  const plan=viewEngine.previewNodeDisplayBatchMove(workspace.views[0],graph,{type:'node-displays.move',items});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  assert.deepEqual(plan.conflicts,[]);
  assert.deepEqual(plan.nodes.flatMap(node=>node.conflicts),[]);
});

test('T-MOVE-04 an old cross-layer relation is diagnosed but never repaired by a move preview',()=>{
  const workspace=sample(),graph=importPack(workspace).editor.snapshot,legacy=clone(workspace),
    config=legacy.views[0].authoredDisplay;
  config.nodeDisplays.find(node=>node.id==='node:a:letters').layerId='layer:manuscript';
  const issues=viewEngine.diagnoseAuthoredDisplay(config);
  assert.ok(issues.some(issue=>issue.reason==='relation-display-layer-mismatch'&&issue.nodeDisplayId==='node:a:letters'));
  const preview=viewEngine.previewNodeDisplayMove(legacy.views[0],graph,move);
  assert.equal(preview.canCommit,false,'moving the other endpoint cannot silently repair the legacy relation');
  assert.equal(legacy.views[0].authoredDisplay.relationDisplays[0].layerId,'layer:letters');
  assert.equal(legacy.views[0].authoredDisplay.relationDisplays[0].branches.length,3);
});

test('T-MOVE-05 a batch is judged by its final state, not by intermediate steps',()=>{
  const workspace=sample(),config=workspace.views[0].authoredDisplay;
  config.relationDisplays[0].layerId='layer:manuscript';
  const graph=importPack(workspace).editor.snapshot;
  const final=viewEngine.previewNodeDisplayBatchMove(workspace.views[0],graph,{type:'node-displays.move',items:[
    {...move,id:'node:a:letters',expectedEntityId:'person:a',x:240,y:80},move]});
  assert.equal(final.canCommit,true,JSON.stringify(final.conflicts));
  const partial=viewEngine.previewNodeDisplayBatchMove(workspace.views[0],graph,{type:'node-displays.move',items:[
    {...move,id:'node:a:letters',expectedEntityId:'person:a',x:240,y:80}]});
  assert.equal(partial.canCommit,false,'a final state that leaves one branch behind must be rejected');
  assert.ok(partial.nodes[0].conflicts.some(item=>item.kind==='relation-display-layer-mismatch'));
});

test('T-MOVE-06 the conflict owns only the moved display branches, not every branch',()=>{
  const workspace=sample(),graph=importPack(workspace).editor.snapshot;
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,
    {...move,id:'node:a:letters',expectedEntityId:'person:a'});
  const conflict=preview.conflicts.find(item=>item.kind==='relation-display-layer-mismatch');
  assert.deepEqual(conflict.affectedNodeDisplayIds,['node:a:letters']);
  assert.deepEqual(conflict.affectedBranchIds,['sender','author']);
  assert.ok(!conflict.affectedBranchIds.includes('recipient'),'recipient is on another display and is not moved');
  assert.deepEqual([...conflict.beforeLayerIds].sort(),['layer:letters']);
  assert.deepEqual([...conflict.afterLayerIds].sort(),['layer:letters','layer:manuscript'],
    'unmoved branches remain queryable through the complete layer lists');
});

test('T-MOVE-07 a policy conflict is additive and never replaces the structural rule',()=>{
  const workspace=sample(),graph=importPack(workspace).editor.snapshot;
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,move,{allowedRelationTypes:()=>[]});
  assert.equal(preview.canCommit,false);
  assert.ok(preview.conflicts.some(item=>item.kind==='relation-display-layer-mismatch'));
  assert.ok(preview.conflicts.some(item=>item.kind==='relation-type-not-permitted'));
});

test('T-MOVE-08 a relation display moves with all of its branch displays in one workspace transaction', async () => {
  const workspace=sample(),before=clone(workspace);
  const config=structuredClone(workspace.views[0].authoredDisplay);
  const relationDisplay=config.relationDisplays.find(display=>display.id==='display:letter:letters');
  relationDisplay.layerId='layer:manuscript';
  const batch={type:'node-displays.move',items:[
    {...move,id:'node:a:letters',expectedEntityId:'person:a',x:240,y:80},move]};
  const operations=[{type:'view.setting',key:'authoredDisplay',value:config},batch];
  // Workspace preview must accept the complete final state even though the first operation alone
  // (new relation layer, old node layers) is not yet legal. Commit consumes that same preview.
  const api=createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession('move-eight',workspace);
  const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'move-eight-request',
    action:{kind:'edit',operations:[{type:'view.edit',viewId:'view:layers',operations}]}};
  const preview=await api.prepareHistoryAction(session,request);
  assert.deepEqual(workspace,before,'a workspace preview writes nothing');
  session=(await api.commitHistoryAction(session,preview)).session;
  const committed=structuredClone(session.workspace),after=committed.views[0].authoredDisplay;
  const committedRelation=after.relationDisplays.find(display=>display.id==='display:letter:letters');
  assert.equal(committedRelation.id,'display:letter:letters');
  assert.equal(committedRelation.relationId,'relation:letter');
  assert.deepEqual(committedRelation.branches.map(branch=>branch.id),
    before.views[0].authoredDisplay.relationDisplays.find(display=>display.id==='display:letter:letters').branches.map(branch=>branch.id));
  assert.equal(committedRelation.layerId,'layer:manuscript');
  for(const branch of committedRelation.branches){
    const node=after.nodeDisplays.find(display=>display.id===branch.nodeDisplayId);
    assert.equal(node.layerId,'layer:manuscript',`${branch.nodeDisplayId} must move into the relation layer`);
  }
  assert.deepEqual(committedRelation.branches.map(branch=>branch.participantId),
    before.views[0].authoredDisplay.relationDisplays.find(display=>display.id==='display:letter:letters').branches.map(branch=>branch.participantId));
  const undoRequest={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'move-eight-undo',action:{kind:'undo'}};
  const undone=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,undoRequest))).session;
  assert.deepEqual(undone.workspace,before);
  const redoRequest={workspaceId:undone.workspaceId,expectedRevision:undone.revision,requestId:'move-eight-redo',action:{kind:'redo'}};
  const redone=(await api.commitHistoryAction(undone,await api.prepareHistoryAction(undone,redoRequest))).session;
  assert.deepEqual(redone.workspace,committed);
  assert.deepEqual(workspace,before,'relation identity, sources and citations are not rewritten');
});

test('a saved .mlproj survives write interruption, detects external changes and opens in a new process',async()=>{
  const temp=await realpath(await mkdtemp(join(await realpath(tmpdir()),'mailuo-mlproj-')));
  try{
    const workspace=sample(),path=join(temp,'todo.mlproj');
    const original=await convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(workspace)),{name:'todo',sourceName:'fixture.json'});
    await writeFile(path,original);
    const opened=await decodeProject(original),updated=structuredClone(opened.workspace);
    updated.records[0].fields.name='todo-name';
    const draft=await encodeProject(await replaceProjectWorkspace(opened,new TextEncoder().encode(JSON.stringify(updated))));
    const validate=async bytes=>{await decodeProject(bytes);};
    const session=await openProjectSession(original,{validate,source:projectFileTarget(path)});
    await session.setDraft(draft,0);
    const saved=await session.save();
    assert.equal(saved.dirty,false);assert.equal(typeof saved.backup,'string');
    assert.deepEqual(await readFile(saved.backup),Buffer.from(original));
    assert.deepEqual(await readFile(path),Buffer.from(draft));
    const fresh=spawnSync(process.execPath,['--input-type=module','-e',
      `import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(p.workspace.records[0].fields.name);`,path],
      {cwd:process.cwd(),encoding:'utf8'});
    assert.equal(fresh.status,0,fresh.stderr);assert.equal(fresh.stdout,'todo-name');

    const interruptedPath=join(temp,'interrupted.mlproj');await writeFile(interruptedPath,original);
    const interrupted=await openProjectSession(original,{validate,source:{...projectFileTarget(interruptedPath),
      replaceWithChecks:async()=>{throw Error('simulated write interruption');}}});
    await interrupted.setDraft(draft,0);
    await assert.rejects(()=>interrupted.save(),/simulated write interruption/);
    assert.deepEqual(await readFile(interruptedPath),Buffer.from(original),'a failed writer never leaves a partial source file');

    await session.setDraft(original,session.read().revision);
    const external=structuredClone(updated);external.records[1].fields.name='external-name';
    const externalBytes=await encodeProject(await replaceProjectWorkspace(opened,new TextEncoder().encode(JSON.stringify(external))));
    await writeFile(path,externalBytes);
    await assert.rejects(()=>session.save(),/source file changed/);
    assert.deepEqual(await readFile(path),Buffer.from(externalBytes),'external content is never overwritten');
    assert.deepEqual(await readFile(saved.backup),Buffer.from(original));
  }finally{await rm(temp,{recursive:true,force:true});}
});
test('cross-layer structural invariants are enforced identically by preview and commit',()=>{
  const invalidWorkspace=sample(),invalidGraph=importPack(invalidWorkspace).editor.snapshot;
  const invalidPreview=viewEngine.previewNodeDisplayMove(invalidWorkspace.views[0],invalidGraph,move);
  assert.equal(invalidPreview.canCommit,false);
  assert.ok(invalidPreview.conflicts.some(conflict=>conflict.kind==='relation-display-layer-mismatch'));
  const invalidEditor=new viewEngine.ViewEditor(invalidWorkspace.views[0]),invalidBefore=invalidEditor.exportSession();
  assert.throws(()=>executeViewBatch(invalidEditor,[move],invalidGraph),error=>{
    assert.ok(String(error.message).includes('relation-display-layer-mismatch'));
    return true;
  });
  assert.deepEqual(invalidEditor.exportSession(),invalidBefore,'commit rejects the same final state preview rejected');

  const workspace=withoutRelations(sample()),graph=importPack(workspace).editor.snapshot;
  const preview=viewEngine.previewNodeDisplayMove(workspace.views[0],graph,move);
  assert.equal(preview.canCommit,true);assert.deepEqual(preview.conflicts,[]);
  const editor=new viewEngine.ViewEditor(workspace.views[0]);
  executeViewBatch(editor,[move],graph);
  assert.equal(editor.view.authoredDisplay.nodeDisplays.find(node=>node.id==='node:b:letters').layerId,'layer:manuscript');
  assert.equal(editor.undo(),true);assert.equal(editor.redo(),true);
  assert.equal(editor.view.authoredDisplay.nodeDisplays.find(node=>node.id==='node:b:letters').layerId,'layer:manuscript');

  const duplicateWorkspace=sample(),duplicateConfig=duplicateWorkspace.views[0].authoredDisplay;
  duplicateConfig.nodeDisplays.push({id:'node:b:manuscript',entityId:'person:b',layerId:'layer:manuscript',position:{x:0,y:0}});
  duplicateConfig.relationDisplays=[];
  const duplicateGraph=importPack(duplicateWorkspace).editor.snapshot;
  const duplicatePreview=viewEngine.previewNodeDisplayMove(duplicateWorkspace.views[0],duplicateGraph,move);
  assert.equal(duplicatePreview.canCommit,false);
  assert.ok(duplicatePreview.conflicts.some(conflict=>conflict.kind==='duplicate-node-display'));
  assert.throws(()=>executeViewBatch(new viewEngine.ViewEditor(duplicateWorkspace.views[0]),[move],duplicateGraph),
    /duplicate-node-display/);
});
