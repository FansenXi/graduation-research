import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stageWorkspaceView,ViewEditor} from '../../dist/view-engine/src/index.js';

const sample=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const map=items=>new Map(items.map(item=>[item.id,item]));
const graph={records:map(sample.records),relations:map(sample.relations)};
function freeze(value){
  if(!value||typeof value!=='object')return value;
  for(const item of Object.values(value))freeze(item);
  return Object.freeze(value);
}
const options={authoredLayerDepth:'v3'};
test('staged transactions share only unchanged view data and leave previous layers and positions intact',()=>{
  const source=freeze(structuredClone(sample.views[0]));
  const stage=stageWorkspaceView(source),editor=new ViewEditor(source),steps=[];
  const config=source.authoredDisplay,layer=config.layers[0],node=config.nodeDisplays.find(n=>n.layerId===layer.id);
  for(const ops of [
    [{type:'layer.visibility.set',id:layer.id,visible:!layer.visible},{type:'position.set',id:node.entityId,x:4,y:8}],
    [{type:'node-displays.position',layerId:layer.id,items:[{id:node.id,position:{x:2,y:1}}]}],
    [{type:'position.remove',id:node.entityId},{type:'layer.visibility.set',id:layer.id,visible:layer.visible}],
    [{type:'view.setting',key:'extra',value:{vendor:['keep']}}],
  ]){
    const prior=freeze(stage.view);
    steps.push([prior,structuredClone(prior)]);
    stage.transact(ops,graph,options);
    editor.transact(ops,graph,options);
    assert.deepEqual(stage.view,editor.view);
    assert.equal(stage.view.authoredDisplay.relationDisplays,config.relationDisplays);
    if(ops[0].type==='view.setting')ops[0].value.vendor.push('unowned');
    assert.deepEqual(stage.view,editor.view);
  }
  for(const [value,before] of steps)assert.deepEqual(value,before);
  for(const [,before] of steps.reverse()){assert.equal(editor.undo(),true);assert.deepEqual(editor.view,before);}
});

test('a late invalid operation and invalid new reference roll back the whole staged transaction',()=>{
  const source=freeze(structuredClone(sample.views[0])),stage=stageWorkspaceView(source);
  const config=source.authoredDisplay,bad=structuredClone(config);
  bad.nodeDisplays[0].entityId='missing-subject';
  for(const rejected of [
    {type:'layer.visibility.set',id:'missing-layer',visible:true},
    {type:'view.setting',key:'authoredDisplay',value:bad},
  ]){
    assert.throws(()=>stage.transact([{type:'position.set',id:'a',x:1,y:2},rejected],graph,options),/invalid layer visibility|invalid references/);
    assert.equal(stage.view,source);
  }
});

test('a staged node validates the same positions as the editor and captures the caller coordinates',()=>{
  const record={...sample.records[0],id:'person:new'};
  const after={...graph,records:new Map([...graph.records,[record.id,record]])};
  for(const placement of ['explicit','grid','mixed','bad-reference']){
    const source=structuredClone(sample.views[0]),config=source.authoredDisplay;
    config.layers[0].mailuoLayoutMode='manual';
    if(placement==='mixed')delete config.nodeDisplays[0].position;
    freeze(source);
    const stage=stageWorkspaceView(source),editor=new ViewEditor(source);
    const item={type:'node-display.add',layerId:config.layers[0].id,id:'node:new',
      recordId:placement==='bad-reference'?'unknown':record.id,...(placement==='grid'?{}:{position:{x:-100.5,y:70}})};
    if(placement==='mixed'||placement==='bad-reference'){
      const error=placement==='mixed'?/位置不可用/:/invalid references/;
      for(const target of [stage,editor])assert.throws(()=>target.transact([item],after,options),error);
      assert.equal(stage.view,source);continue;
    }
    stage.transact([item],after,options);
    editor.transact([item],after,options);
    assert.deepEqual(stage.view,editor.view);
    if(placement==='explicit'){
      assert.equal(stage.view.authoredDisplay.nodeDisplays[0],config.nodeDisplays[0]);
      assert.equal(stage.view.authoredDisplay.layers,config.layers);
      item.position.x=999;
      assert.deepEqual(stage.view,editor.view);
    }
    assert.ok(stage.view.authoredDisplay.nodeDisplays.at(-1).position);
  }
});
