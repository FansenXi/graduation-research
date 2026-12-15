import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const input={sourceDisplayId:'node:a:letters',targetDisplayId:'node:b:letters',relationId:'relation:new',typeId:'relation:default',
  displayId:'display:new',sourceBranchId:'branch:new:source',targetBranchId:'branch:new:target'};
function setup(){const {editor}=importPack(fixture);return {editor,viewEditor:new ViewEditor(fixture.views[0])};}
function plan(pair,overrides={}){
  assert.equal(typeof commands.planCanvasLink,'function','canvas link requires a shared operation planner');
  return commands.planCanvasLink(pair.editor,pair.viewEditor.view,{...input,...overrides});
}

test('planning a canvas link borrows the checked display and returns only independent endpoints',t=>{
  const {editor,viewEditor}=setup(),view=viewEditor.view,config=view.authoredDisplay;
  const clone=globalThis.structuredClone;
  let copies=0;
  t.mock.method(globalThis,'structuredClone',v=>{if(v===config)copies++;return clone(v);});
  const planned=commands.planCanvasLink(editor,view,input);
  config.nodeDisplays[0].entityId='changed';
  assert.equal(planned.display.branches[0].participantId,'person:a');
  planned.display.branches[0].nodeDisplayId='changed';
  assert.equal(config.nodeDisplays[0].id,input.sourceDisplayId);
  assert.equal(copies,0);
});

test('linking two visible displays creates one relation and one corresponding layer display',()=>{
  const pair=setup(),beforeGraph=pair.editor.exportSession(),beforeView=pair.viewEditor.exportSession();
  const planned=plan(pair),staged=commands.stageLayerAuthoring(pair.editor,pair.viewEditor,planned);
  assert.deepEqual(staged.editor.snapshot.relations.get('relation:new').roles,{source:['person:a'],target:['person:b']});
  assert.deepEqual(staged.viewEditor.view.authoredDisplay.relationDisplays.at(-1),{
    id:'display:new',relationId:'relation:new',layerId:'layer:letters',branches:[
      {id:'branch:new:source',role:'source',participantId:'person:a',nodeDisplayId:'node:a:letters'},
      {id:'branch:new:target',role:'target',participantId:'person:b',nodeDisplayId:'node:b:letters'},
    ]});
  const scene=projectAuthoredView(staged.viewEditor.view,staged.editor.snapshot);
  assert.equal(scene.projection.edges.filter(edge=>edge.relationId==='relation:new').length,2);
  assert.deepEqual(staged.editor.snapshot.relations.get('relation:letter'),pair.editor.snapshot.relations.get('relation:letter'));
  assert.deepEqual(staged.viewEditor.view.authoredDisplay.relationDisplays.find(item=>item.id==='display:letter:people'),
    fixture.views[0].authoredDisplay.relationDisplays.find(item=>item.id==='display:letter:people'));
  assert.deepEqual(pair.editor.exportSession(),beforeGraph);assert.deepEqual(pair.viewEditor.exportSession(),beforeView);
  const undone=commands.stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.equal(undone.editor.snapshot.relations.has('relation:new'),false);
  assert.deepEqual(undone.viewEditor.view,fixture.views[0]);
});

test('linking to missing or identical displays is rejected without partial changes',()=>{
  const pair=setup(),beforeGraph=pair.editor.exportSession(),beforeView=pair.viewEditor.exportSession();
  assert.throws(()=>plan(pair,{targetDisplayId:'missing'}),/display/i);
  assert.throws(()=>plan(pair,{targetDisplayId:'node:a:letters'}),/different|distinct/i);
  assert.throws(()=>plan(pair,{typeId:'fixture.correspondence'}),/compatible/i);
  assert.deepEqual(pair.editor.exportSession(),beforeGraph);assert.deepEqual(pair.viewEditor.exportSession(),beforeView);
});

test('a previously created default relationship type can be reused without duplicating its schema',()=>{
  const pair=setup(),first=commands.stageLayerAuthoring(pair.editor,pair.viewEditor,plan(pair));
  const reverse={...input,sourceDisplayId:'node:b:letters',targetDisplayId:'node:a:letters',
    relationId:'relation:second',displayId:'display:second',sourceBranchId:'branch:second:source',targetBranchId:'branch:second:target'};
  const duplicate=commands.planCanvasLink(first.editor,first.viewEditor.view,reverse);
  assert.throws(()=>commands.stageLayerAuthoring(first.editor,first.viewEditor,duplicate),/duplicate direct relation/);
  const third=commands.stageLayerAuthoring(first.editor,first.viewEditor,{
    graphOperations:[{type:'record.upsert',value:{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}}],
    display:{kind:'node',id:'node:c:letters',layerId:'layer:letters',recordId:'person:c'}});
  const next=commands.planCanvasLink(third.editor,third.viewEditor.view,{...reverse,targetDisplayId:'node:c:letters'});
  assert.deepEqual(next.graphOperations.map(op=>op.type),['relation.upsert']);
  const second=commands.stageLayerAuthoring(third.editor,third.viewEditor,next);
  assert.equal(second.editor.schema.toJSON().relationTypes.filter(type=>type.id==='relation:default').length,1);
  assert.deepEqual(second.editor.snapshot.relations.get('relation:second').roles,{source:['person:b'],target:['person:c']});
});
