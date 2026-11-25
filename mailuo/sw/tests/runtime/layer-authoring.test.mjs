import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import {WorkspaceEditor,blankSnapshot} from '../../dist/command-engine/src/index.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const recordOp={type:'record.upsert',value:{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}};
const node={kind:'node',id:'node:c:letters',recordId:'person:c',layerId:'layer:letters'};
const relationOp={type:'relation.upsert',value:{id:'relation:reply',typeId:'fixture.correspondence',schemaVersion:1,
  roles:{sender:['person:c'],recipient:['person:a'],author:['person:c']},fields:{alias:'回信',source_id:'source:letter'}}};
const relation={kind:'relation',id:'display:reply:letters',relationId:'relation:reply',layerId:'layer:letters',branches:[
  {id:'branch:reply:sender',role:'sender',participantId:'person:c',nodeDisplayId:'node:c:letters'},
  {id:'branch:reply:recipient',role:'recipient',participantId:'person:a',nodeDisplayId:'node:a:letters'},
  {id:'branch:reply:author',role:'author',participantId:'person:c',nodeDisplayId:'node:c:letters'},
]};
function setup(){const {editor}=importPack(fixture);return {editor,viewEditor:new ViewEditor(fixture.views[0])};}
function stage(pair,graphOperations,display){
  assert.equal(typeof commands.stageLayerAuthoring,'function','graph and layer changes need one shared operation');
  return commands.stageLayerAuthoring(pair.editor,pair.viewEditor,{graphOperations,display});
}
function history(pair,entry,direction){
  assert.equal(typeof commands.stageCoordinatedLayerHistory,'function','undo needs a joint graph and view operation');
  return commands.stageCoordinatedLayerHistory(pair.editor,pair.viewEditor,entry,direction);
}

test('new nodes and relations are projected in the requested layer and leave the other layer untouched',()=>{
  const start=setup(),graphBefore=start.editor.exportSession(),viewBefore=start.viewEditor.exportSession();
  const withNode=stage(start,[recordOp],node),withRelation=stage(withNode,[relationOp],relation);
  assert.deepEqual(start.editor.exportSession(),graphBefore,'preparing must not mutate the input graph');
  assert.deepEqual(start.viewEditor.exportSession(),viewBefore,'preparing must not mutate the input view');
  const config=withRelation.viewEditor.view.authoredDisplay;
  assert.deepEqual(config.nodeDisplays.find(item=>item.id==='node:c:letters'),
    {id:'node:c:letters',entityId:'person:c',layerId:'layer:letters'});
  assert.deepEqual(config.relationDisplays.find(item=>item.id==='display:reply:letters'),
    {id:'display:reply:letters',relationId:'relation:reply',layerId:'layer:letters',branches:relation.branches});
  assert.deepEqual(config.nodeDisplays.filter(item=>item.layerId==='layer:people'),fixture.views[0].authoredDisplay.nodeDisplays.filter(item=>item.layerId==='layer:people'));
  assert.deepEqual(config.relationDisplays.filter(item=>item.layerId==='layer:people'),fixture.views[0].authoredDisplay.relationDisplays.filter(item=>item.layerId==='layer:people'));
  const projected=projectAuthoredView(withRelation.viewEditor.view,withRelation.editor.snapshot);
  assert.equal(projected.status,'authored');
  assert.ok(projected.projection.nodes.some(item=>item.entityId==='person:c'&&item.layerId==='layer:letters'));
  assert.equal(projected.projection.edges.filter(item=>item.relationId==='relation:reply').length,3);
  assert.deepEqual(withRelation.editor.snapshot.sources.get('source:letter'),fixture.sources[0]);
});

test('switching visible layers hides and restores each layer nodes and relations without modifying either',()=>{
  const withNode=stage(setup(),[recordOp],node),withRelation=stage(withNode,[relationOp],relation);
  const view=withRelation.viewEditor.view,before=structuredClone(view),graph=withRelation.editor.snapshot;
  const people=projectAuthoredView(view,graph,{sessionHiddenLayerIds:new Set(['layer:letters'])});
  assert.equal(people.status,'authored');
  assert.deepEqual(people.projection.nodes.filter(item=>item.entityId).map(item=>item.entityId).sort(),['person:a','person:b']);
  assert.equal(people.projection.edges.some(item=>item.relationId==='relation:reply'),false);
  assert.equal(people.projection.edges.filter(item=>item.relationId==='relation:letter').length,3);
  const letters=projectAuthoredView(view,graph,{sessionHiddenLayerIds:new Set(['layer:people'])});
  assert.deepEqual(letters.projection.nodes.filter(item=>item.entityId).map(item=>item.entityId).sort(),['person:a','person:b','person:c']);
  assert.equal(letters.projection.edges.filter(item=>item.relationId==='relation:reply').length,3);
  assert.equal(letters.projection.edges.filter(item=>item.relationId==='relation:letter').length,3);
  assert.deepEqual(view,before);
});

test('a graph and display creation each undo and redo as one operation',()=>{
  const start=setup(),withNode=stage(start,[recordOp],node),withRelation=stage(withNode,[relationOp],relation);
  const withoutRelation=history(withRelation,withRelation.historyEntry,'undo');
  assert.equal(withoutRelation.editor.snapshot.relations.has('relation:reply'),false);
  assert.equal(withoutRelation.editor.snapshot.records.has('person:c'),true);
  assert.equal(withoutRelation.viewEditor.view.authoredDisplay.relationDisplays.some(item=>item.id==='display:reply:letters'),false);
  const withoutNode=history(withoutRelation,withNode.historyEntry,'undo');
  assert.equal(withoutNode.editor.snapshot.records.has('person:c'),false);
  assert.deepEqual(withoutNode.viewEditor.view,fixture.views[0]);
  const redoNode=history(withoutNode,withNode.historyEntry,'redo');
  const redoRelation=history(redoNode,withRelation.historyEntry,'redo');
  assert.deepEqual(redoRelation.editor.snapshot,withRelation.editor.snapshot);
  assert.deepEqual(redoRelation.viewEditor.view,withRelation.viewEditor.view);
});

test('invalid or incomplete relationship display rolls back both graph and view',()=>{
  const start=setup(),withNode=stage(start,[recordOp],node);
  const graphBefore=withNode.editor.exportSession(),viewBefore=withNode.viewEditor.exportSession();
  assert.throws(()=>stage(withNode,[relationOp],{...relation,branches:relation.branches.slice(0,2)}),/branch|participant/i);
  assert.throws(()=>stage(withNode,[relationOp],{...relation,branches:relation.branches.map(branch=>
    branch.role==='recipient'?{...branch,nodeDisplayId:'node:b:people'}:branch)}),/layer|branch/i);
  assert.deepEqual(withNode.editor.exportSession(),graphBefore);
  assert.deepEqual(withNode.viewEditor.exportSession(),viewBefore);
});

test('undo rejects intervening layer edits instead of dropping them',()=>{
  const withNode=stage(setup(),[recordOp],node);
  const altered=new ViewEditor(withNode.viewEditor.view);
  altered.transact([{type:'position.set',id:'person:a',x:600,y:500}]);
  const graphBefore=withNode.editor.exportSession(),viewBefore=altered.exportSession();
  assert.throws(()=>history({editor:withNode.editor,viewEditor:altered},withNode.historyEntry,'undo'),/view|layer|changed/i);
  assert.deepEqual(withNode.editor.exportSession(),graphBefore);
  assert.deepEqual(altered.exportSession(),viewBefore);
});

test('the same complete operation is usable by the portable CLI batch',()=>{
  const start=setup(),prepared=stage(start,[recordOp],node);
  const batch=commands.prepareWorkspaceBatch(fixture,prepared.operations);
  assert.deepEqual(batch.workspace.records.find(item=>item.id==='person:c').fields,{name:'丙'});
  assert.deepEqual(batch.workspace.views[0],prepared.viewEditor.view);
  assert.deepEqual(batch.workspace.views[1],fixture.views[1]);
});

test('the first node of a blank project creates a visible layer zero in the same undoable action',()=>{
  assert.equal(typeof commands.stageLayerAuthoring,'function');
  const editor=new WorkspaceEditor(blankSnapshot(),new SchemaRegistry());
  const viewEditor=new ViewEditor({id:'default',positions:{}});
  const operations=commands.defaultNodeOperations(editor,{recordId:'node:one',typeId:'type:empty',name:'第一个节点'});
  const initialConfig={format:'mailuo-authored-display',version:1,layers:[{id:'layer:0',name:'图层0',visible:true}],nodeDisplays:[],relationDisplays:[]};
  const next=commands.stageLayerAuthoring(editor,viewEditor,{graphOperations:operations,initialConfig,
    display:{kind:'node',id:'display:one',recordId:'node:one',layerId:'layer:0'}});
  const projected=projectAuthoredView(next.viewEditor.view,next.editor.snapshot);
  assert.equal(projected.status,'authored');
  assert.deepEqual(projected.projection.nodes.map(item=>item.entityId),['node:one']);
  const undone=history(next,next.historyEntry,'undo');
  assert.equal(undone.editor.snapshot.records.size,0);
  assert.deepEqual(undone.viewEditor.view,{id:'default',positions:{}});
});

test('workspace undo locates the relevant view and guards the graph-view boundary',()=>{
  assert.equal(typeof commands.stageLayerWorkspaceHistory,'function');
  assert.equal(typeof commands.assertIndependentViewHistory,'function');
  const start=setup(),withNode=stage(start,[recordOp],node);
  const other=new ViewEditor(fixture.views[1]);
  const entries=JSON.parse(JSON.stringify([withNode.historyEntry]));
  assert.throws(()=>commands.assertIndependentViewHistory(withNode.editor,withNode.viewEditor,entries,'undo'),/joint|together|graph/i);
  const undone=commands.stageLayerWorkspaceHistory(withNode.editor,[withNode.viewEditor,other],entries,'undo');
  assert.equal(undone.editor.snapshot.records.has('person:c'),false);
  assert.deepEqual(undone.viewEditors[0].view,fixture.views[0]);
  assert.deepEqual(undone.viewEditors[1].view,fixture.views[1]);
  const redone=commands.stageLayerWorkspaceHistory(undone.editor,undone.viewEditors,entries,'redo');
  assert.deepEqual(redone.editor.snapshot,withNode.editor.snapshot);
  assert.deepEqual(redone.viewEditors[0].view,withNode.viewEditor.view);
});

test('later ordinary edits undo first and a layer-only edit must be reverted before a joint undo',()=>{
  const joint=stage(setup(),[recordOp],node),entries=[joint.historyEntry];
  joint.editor.transact([{type:'record.upsert',value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲改名'}}}]);
  const movedView=ViewEditor.restoreSession(joint.viewEditor.exportSession());
  movedView.transact([{type:'position.set',id:'person:a',x:60,y:50}]);
  commands.assertIndependentViewHistory(joint.editor,movedView,entries,'undo');
  const first=commands.stageLayerWorkspaceHistory(joint.editor,[movedView],entries,'undo');
  assert.equal(first.editor.snapshot.records.get('person:a').fields.name,'甲');
  assert.equal(first.editor.snapshot.records.has('person:c'),true);
  assert.throws(()=>commands.stageLayerWorkspaceHistory(first.editor,first.viewEditors,entries,'undo'),/view|layer|changed/i);
  const restoredView=ViewEditor.restoreSession(first.viewEditors[0].exportSession());
  assert.equal(restoredView.undo(),true);
  const second=commands.stageLayerWorkspaceHistory(first.editor,[restoredView],entries,'undo');
  assert.equal(second.editor.snapshot.records.has('person:c'),false);
  assert.deepEqual(second.viewEditors[0].view,fixture.views[0]);
});

test('saved graph, view and joint history can be restored and undone without the original editors',()=>{
  const staged=stage(setup(),[recordOp],node);
  const cache=JSON.parse(JSON.stringify({graph:staged.editor.exportSession(),view:staged.viewEditor.exportSession(),entries:[staged.historyEntry]}));
  const editor=WorkspaceEditor.restoreSession(cache.graph),view=new ViewEditor(fixture.views[1]);
  const restored=ViewEditor.restoreSession(cache.view);
  const result=commands.stageLayerWorkspaceHistory(editor,[view,restored],cache.entries,'undo');
  assert.equal(result.editor.snapshot.records.has('person:c'),false);
  assert.deepEqual(result.viewEditors[0].view,fixture.views[1]);
  assert.deepEqual(result.viewEditors[1].view,fixture.views[0]);
});
