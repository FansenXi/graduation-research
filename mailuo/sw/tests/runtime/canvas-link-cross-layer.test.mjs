import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import {planCanvasLink,stageLayerAuthoring,stageCoordinatedLayerHistory} from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const input={sourceDisplayId:'node:a:letters',targetDisplayId:'node:b:letters',relationId:'relation:cross',typeId:'relation:cross-type',displayId:'display:cross',sourceBranchId:'branch:cross:a',targetBranchId:'branch:cross:b'};

test('same-layer canvas links create the exact in-layer relation display, including when the layer is hidden',()=>{
  const sample=structuredClone(fixture),config=sample.views[0].authoredDisplay;
  config.layers.find(layer=>layer.id==='layer:letters').visible=false;
  const {editor}=importPack(sample),view=new ViewEditor(sample.views[0]),beforeGraph=editor.exportSession(),beforeView=view.exportSession();
  const plan=planCanvasLink(editor,view.view,input);
  assert.equal(plan.display.layerId,'layer:letters');
  assert.deepEqual(plan.display.branches.map(({nodeDisplayId,participantId})=>[nodeDisplayId,participantId]),[['node:a:letters','person:a'],['node:b:letters','person:b']]);
  const staged=stageLayerAuthoring(editor,view,plan);
  assert.deepEqual(staged.viewEditor.view.authoredDisplay.relationDisplays.at(-1),plan.display.kind==='relation'?{id:plan.display.id,relationId:plan.display.relationId,layerId:plan.display.layerId,branches:plan.display.branches}:null);
  assert.deepEqual(editor.exportSession(),beforeGraph);assert.deepEqual(view.exportSession(),beforeView);
  const undone=stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.viewEditor.view,sample.views[0]);assert.equal(undone.editor.snapshot.relations.has(input.relationId),false);
});

test('endpoint validation rejects missing displays, duplicate records and different layers',()=>{
  const {editor}=importPack(fixture),view=new ViewEditor(fixture.views[0]);
  assert.throws(()=>planCanvasLink(editor,view.view,{...input,targetDisplayId:'missing'}),/display/i);
  assert.throws(()=>planCanvasLink(editor,view.view,{...input,targetDisplayId:'node:a:people'}),/distinct|different/i);
  assert.throws(()=>planCanvasLink(editor,view.view,{...input,targetDisplayId:'node:b:people'}),/same layer|transition/i);
});

test('visible same-layer endpoints produce a complete projected relation',()=>{
  const {editor}=importPack(fixture),view=new ViewEditor(fixture.views[0]);
  const staged=stageLayerAuthoring(editor,view,planCanvasLink(editor,view.view,input));
  const projection=projectAuthoredView(staged.viewEditor.view,staged.editor.snapshot);
  assert.equal(projection.projection.edges.filter(edge=>edge.relationId===input.relationId).length,2);
});

test('explicit source and target roles use schema cardinality, type and required-field validation',()=>{
  const sample=structuredClone(fixture);
  sample.schema.relationTypes.push({id:'relation:wide',version:1,label:'宽松关系',roles:{source:{min:0,max:3,allowedTypes:['fixture.person']},target:{min:0}},fields:[]});
  const {editor}=importPack(sample),view=new ViewEditor(sample.views[0]);
  const staged=stageLayerAuthoring(editor,view,planCanvasLink(editor,view.view,{...input,typeId:'relation:wide'}));
  assert.deepEqual(staged.editor.snapshot.relations.get(input.relationId).roles,{source:['person:a'],target:['person:b']});
  const incomplete=structuredClone(sample);incomplete.schema.relationTypes.at(-1).fields.push({id:'reason',dataType:'string',required:true});
  const next=importPack(incomplete).editor;
  assert.throws(()=>planCanvasLink(next,view.view,{...input,typeId:'relation:wide'}),/compatible/i);
});
