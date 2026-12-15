import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {WorkspaceEditor,blankSnapshot} from '../../dist/command-engine/src/index.js';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';
import {stageLayerAuthoring,stageCoordinatedLayerHistory} from '../../dist/workspace-commands/src/layer-authoring.js';
import {assertCanvasNodeBaseline,captureCanvasNodeBaseline,planCanvasNodeCreation,planCanvasNodeIntent,stageCanvasNodeCreation,stageCanvasNodeCreationPlan}
  from '../../dist/workspace-commands/src/canvas-node-create.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function ids(){
  const counts={};
  return kind=>{const n=counts[kind]=(counts[kind]??0)+1;
    return kind==='type'?`record.default.${n}`:`${kind}:${n}`;};
}
function empty(){return {editor:new WorkspaceEditor(blankSnapshot(),new SchemaRegistry()),viewEditor:new ViewEditor({id:'view:empty',positions:{}})};}
function existing(){const {editor}=importPack(fixture);return {editor,viewEditor:new ViewEditor(fixture.views[0])};}
function plan(pair,target,position,name,makeId){return planCanvasNodeCreation(pair.editor,pair.viewEditor,{target,position,name},makeId);}

test('planning a node reads the selected layer without copying every display',t=>{
  const {editor,viewEditor}=existing(),view=viewEditor.view,config=view.authoredDisplay;
  const makeId=ids(),clone=globalThis.structuredClone;
  let copies=0;
  t.mock.method(globalThis,'structuredClone',v=>{if(v===config)copies++;return clone(v);});
  const input={target:{kind:'existing',visible:true,layerId:config.layers[0].id},position:{x:10,y:9},name:'案例'};
  const proposal=planCanvasNodeIntent(editor,view,input,makeId);
  assert.equal(proposal.layerId,config.layers[0].id);
  assert.deepEqual(proposal.input.display.position,input.position);
  input.position.x=91;
  assert.equal(proposal.input.display.position.x,10);
  // An external ID factory can change the view. The conflict decision must
  // still use the display IDs at the start of the synchronous plan.
  const duplicate=config.nodeDisplays[0].id;
  assert.throws(()=>planCanvasNodeIntent(editor,view,input,kind=>{
    if(kind==='node-display'){config.nodeDisplays.shift();return duplicate;}
    return makeId(kind);
  }),/显示标识已存在/);
  assert.equal(copies,0);
});

test('first canvas node creates layer zero and the default type in one coordinated undo',()=>{
  const start=empty(),beforeGraph=start.editor.exportSession(),beforeView=start.viewEditor.exportSession();
  const planned=plan(start,{kind:'initial'},{x:17.5,y:-42},'  第一节点  ',ids());
  assert.deepEqual(start.editor.exportSession(),beforeGraph);
  assert.deepEqual(start.viewEditor.exportSession(),beforeView);
  assert.deepEqual(planned.input.initialConfig,{format:'mailuo-authored-display',version:1,
    layers:[{id:planned.layerId,name:'图层0',visible:true,mailuoLayoutMode:'auto'}],nodeDisplays:[],relationDisplays:[]});
  assert.deepEqual(planned.input.display,{kind:'node',id:planned.displayId,recordId:planned.recordId,
    layerId:planned.layerId,position:{x:17.5,y:-42},fixed:true});
  const staged=stageLayerAuthoring(start.editor,start.viewEditor,planned.input);
  assert.deepEqual(staged.editor.snapshot.records.get(planned.recordId)?.fields,{name:'第一节点'});
  assert.equal(staged.editor.snapshot.relations.size,0);
  assert.equal(staged.editor.schema.getRecordType(planned.typeId)?.label,'默认空类型');
  assert.deepEqual(staged.viewEditor.view.authoredDisplay.nodeDisplays,[{
    id:planned.displayId,entityId:planned.recordId,layerId:planned.layerId,position:{x:17.5,y:-42},fixed:true,
  }]);
  assert.equal(staged.editor.exportSession().past.length,beforeGraph.past.length+1);
  assert.equal(staged.viewEditor.exportSession().past.length,beforeView.past.length+1);
  const undone=stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.editor.snapshot,start.editor.snapshot);
  assert.deepEqual(undone.editor.schema.toJSON(),start.editor.schema.toJSON());
  assert.deepEqual(undone.viewEditor.view,start.viewEditor.view);
});

test('repeat creation reuses a compatible default type and keeps existing layers and relations intact',()=>{
  const start=existing(),makeId=ids(),firstPlan=plan(start,{kind:'existing',layerId:'layer:people',visible:true},{x:-8,y:91},'甲乙',makeId);
  const first=stageLayerAuthoring(start.editor,start.viewEditor,firstPlan.input);
  const nextPlan=plan(first,{kind:'existing',layerId:'layer:letters',visible:true},{x:3,y:4},'',makeId);
  assert.equal(nextPlan.typeId,firstPlan.typeId);
  assert.deepEqual(nextPlan.input.graphOperations.map(operation=>operation.type),['record.upsert']);
  const second=stageLayerAuthoring(first.editor,first.viewEditor,nextPlan.input);
  assert.equal(second.editor.snapshot.records.get(nextPlan.recordId)?.fields.name,'未命名节点');
  assert.deepEqual(second.editor.snapshot.relations,start.editor.snapshot.relations);
  assert.deepEqual(second.viewEditor.view.authoredDisplay.layers,fixture.views[0].authoredDisplay.layers);
  assert.deepEqual(second.viewEditor.view.authoredDisplay.relationDisplays,fixture.views[0].authoredDisplay.relationDisplays);
  const undo=stageCoordinatedLayerHistory(second.editor,second.viewEditor,second.historyEntry,'undo');
  assert.deepEqual(undo.editor.snapshot,first.editor.snapshot);
  assert.deepEqual(undo.viewEditor.view,first.viewEditor.view);
});

test('a developed default type with required fields is not reused',()=>{
  const schema=new SchemaRegistry({recordTypes:[{id:'record.default.old',label:'默认空类型',version:2,
    fields:[{id:'name',dataType:'string'},{id:'date',dataType:'string',required:true}]}],relationTypes:[]});
  const editor=new WorkspaceEditor(blankSnapshot(),schema),viewEditor=new ViewEditor({id:'view:empty',positions:{}});
  const planned=plan({editor,viewEditor},{kind:'initial'},{x:0,y:0},'新对象',ids());
  assert.notEqual(planned.typeId,'record.default.old');
  const staged=stageLayerAuthoring(editor,viewEditor,planned.input);
  assert.equal(staged.editor.snapshot.records.get(planned.recordId)?.typeId,planned.typeId);
  assert.ok(staged.editor.schema.getRecordType('record.default.old'));
});

test('invalid coordinates, missing or hidden layers, collisions and unsafe initial conversion leave the originals unchanged',()=>{
  const start=existing(),beforeGraph=start.editor.exportSession(),beforeView=start.viewEditor.exportSession();
  const target={kind:'existing',layerId:'layer:people',visible:true};
  for(const position of [{x:NaN,y:0},{x:0,y:Infinity},{x:'1',y:0},null])
    assert.throws(()=>plan(start,target,position,'甲',ids()),/坐标/);
  assert.throws(()=>plan(start,{kind:'existing',layerId:'missing',visible:true},{x:0,y:0},'甲',ids()),/图层/);
  assert.throws(()=>plan(start,{...target,visible:false},{x:0,y:0},'甲',ids()),/隐藏/);
  const hidden=structuredClone(fixture.views[0]);hidden.authoredDisplay.layers[1].visible=false;
  assert.throws(()=>plan({editor:start.editor,viewEditor:new ViewEditor(hidden)},target,{x:0,y:0},'甲',ids()),/隐藏/);
  assert.throws(()=>plan(start,{kind:'initial'},{x:0,y:0},'甲',ids()),/图层/);
  assert.throws(()=>plan(start,target,{x:0,y:0},'甲',kind=>kind==='node-display'?'node:a:people':`${kind}:collision`),/显示标识/);
  const unsupported={id:'view:occupied',positions:{},authoredDisplay:{format:'extension',version:9}};
  assert.throws(()=>plan({editor:empty().editor,viewEditor:new ViewEditor(unsupported)},{kind:'initial'},{x:0,y:0},'甲',ids()),/图层/);
  assert.deepEqual(start.editor.exportSession(),beforeGraph);
  assert.deepEqual(start.viewEditor.exportSession(),beforeView);
});

test('a temporarily revealed hidden layer accepts creation without persisting visibility',()=>{
  const hidden=structuredClone(fixture.views[0]);
  const people=hidden.authoredDisplay.layers.find(layer=>layer.id==='layer:people');
  people.visible=false;
  const pair={editor:existing().editor,viewEditor:new ViewEditor(hidden)};
  const before=pair.viewEditor.exportSession();
  assert.throws(()=>plan(pair,{kind:'existing',layerId:'layer:people',visible:true},{x:1,y:2},'未显示',ids()),/隐藏/);
  const planned=plan(pair,{kind:'existing',layerId:'layer:people',visible:true,revealed:true},{x:1,y:2},'临时显示',ids());
  assert.equal(planned.layerId,'layer:people');
  const staged=stageLayerAuthoring(pair.editor,pair.viewEditor,planned.input);
  const layer=staged.viewEditor.view.authoredDisplay.layers.find(item=>item.id==='layer:people');
  const display=staged.viewEditor.view.authoredDisplay.nodeDisplays.find(item=>item.id===planned.displayId);
  assert.equal(layer.visible,false,'creation keeps the persisted layer hidden');
  assert.equal(display.layerId,'layer:people');
  assert.equal(staged.viewEditor.exportSession().past.length,before.past.length+1);
  const undone=stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.viewEditor.view,pair.viewEditor.view);
});

test('a failed staged transaction leaves both histories and the source graph intact',()=>{
  const start=empty(),beforeGraph=start.editor.exportSession(),beforeView=start.viewEditor.exportSession();
  const planned=plan(start,{kind:'initial'},{x:2,y:3},'甲',ids());
  planned.input.graphOperations.push({type:'record.upsert',value:{id:'bad',typeId:'missing',schemaVersion:1,fields:{}}});
  assert.throws(()=>stageLayerAuthoring(start.editor,start.viewEditor,planned.input));
  assert.deepEqual(start.editor.exportSession(),beforeGraph);
  assert.deepEqual(start.viewEditor.exportSession(),beforeView);
});

test('the optional staging helper generates its own IDs and does not mutate its inputs',()=>{
  const start=empty(),before=start.editor.exportSession(),beforeView=start.viewEditor.exportSession();
  const result=stageCanvasNodeCreation(start.editor,start.viewEditor,{target:{kind:'initial'},position:{x:5,y:9},name:'自动身份'});
  assert.match(result.recordId,/^user:/);assert.match(result.displayId,/^node-display:/);
  assert.match(result.layerId,/^layer:/);assert.match(result.typeId,/^record\.default\./);
  assert.equal(result.editor.snapshot.records.get(result.recordId)?.fields.name,'自动身份');
  assert.deepEqual(start.editor.exportSession(),before);assert.deepEqual(start.viewEditor.exportSession(),beforeView);
});

test('click-time and planned baselines reject graph, view, current-layer and visibility changes',()=>{
  const start=existing(),target={kind:'existing',layerId:'layer:people',visible:true};
  const baseline=captureCanvasNodeBaseline(start.editor,start.viewEditor,target);
  const planned=plan(start,target,{x:8,y:9},'甲',ids());
  assert.doesNotThrow(()=>assertCanvasNodeBaseline(start.editor,start.viewEditor,baseline,target));
  const staged=stageCanvasNodeCreationPlan(start.editor,start.viewEditor,planned,target);
  assert.throws(()=>assertCanvasNodeBaseline(staged.editor,staged.viewEditor,baseline,target),/变化|changed/i);
  assert.throws(()=>stageCanvasNodeCreationPlan(staged.editor,staged.viewEditor,planned,target),/变化|changed/i);
  assert.throws(()=>assertCanvasNodeBaseline(start.editor,start.viewEditor,baseline,{...target,layerId:'layer:letters'}),/变化|changed/i);
  assert.throws(()=>assertCanvasNodeBaseline(start.editor,start.viewEditor,baseline,{...target,visible:false}),/变化|changed/i);
  const changedView=new ViewEditor(start.viewEditor.view);
  changedView.transact([{type:'view.setting',key:'description',value:'changed'}]);
  assert.throws(()=>assertCanvasNodeBaseline(start.editor,changedView,baseline,target),/变化|changed/i);
  assert.equal(changedView.undo(),true);
  assert.deepEqual(changedView.view,start.viewEditor.view);
  assert.throws(()=>assertCanvasNodeBaseline(start.editor,changedView,baseline,target),/变化|changed/i,'undo restored the view data but changed its history');
  const undone=stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.editor.snapshot,start.editor.snapshot);
  assert.throws(()=>assertCanvasNodeBaseline(undone.editor,undone.viewEditor,baseline,target),/变化|changed/i,'undo restored graph data but changed its history');
  assert.equal(start.editor.snapshot.revision,baseline.graphRevision);
});
