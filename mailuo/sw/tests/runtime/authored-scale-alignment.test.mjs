import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveAuthoredLayerPlan,authoredWorldPoint} from '../../dist/spatial-engine/src/index.js';

function cfg(nodeDisplays,transitions=[]){
  return {format:'mailuo-authored-display',version:1,
    layers:[{id:'a',name:'A',visible:true},{id:'b',name:'B',visible:true}],
    nodeDisplays,relationDisplays:[],transitions};
}
function layout(points){
  return {nodePositions:new Map(points),positionsByRenderId:new Map(),hubMembers:new Map()};
}
const displays=[
  {id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
  {id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}},
  {id:'n3',entityId:'e3',layerId:'b',position:{x:100,y:100}},
  {id:'n4',entityId:'e4',layerId:'b',position:{x:110,y:100}}];
const points=[['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:100,y:100}],['n4',{x:110,y:100}]];

test('a declared transition aligns the source and target displays across layers',async()=>{
  const base=deriveAuthoredLayerPlan(cfg(displays),layout(points),0.01);
  const fromBase=authoredWorldPoint(base,'a',{x:0,y:0});
  const toBase=authoredWorldPoint(base,'b',{x:100,y:100});
  assert.ok(Math.hypot(fromBase[0]-toBase[0],fromBase[1]-toBase[1])>1,'the unaligned route spans layers');

  const aligned=deriveAuthoredLayerPlan(cfg(displays,[{id:'t',upperNodeDisplayId:'n1',lowerNodeDisplayId:'n3'}]),
    layout(points),0.01);
  const from=authoredWorldPoint(aligned,'a',{x:0,y:0});
  const to=authoredWorldPoint(aligned,'b',{x:100,y:100});
  assert.ok(Math.hypot(from[0]-to[0],from[1]-to[1])<1e-6,'the transition endpoints share one world XY');
  // Alignment shifts derived origins only; the adaptive scale itself is untouched.
  assert.equal(aligned.transforms.get('b').scale,base.transforms.get('b').scale);
  assert.equal(aligned.transforms.get('a').originX,base.transforms.get('a').originX);
});

test('shared records refine alignment once a transition opts the view in',async()=>{
  const shared=[...displays,{id:'n5',entityId:'e1',layerId:'b',position:{x:100,y:100}}];
  const pointList=[...points,['n5',{x:100,y:100}]];
  const plan=deriveAuthoredLayerPlan(cfg(shared,[{id:'t',upperNodeDisplayId:'n1',lowerNodeDisplayId:'n3'}]),
    layout(pointList),0.01);
  const first=authoredWorldPoint(plan,'a',{x:0,y:0});
  const second=authoredWorldPoint(plan,'b',{x:100,y:100});
  assert.ok(Math.hypot(first[0]-second[0],first[1]-second[1])<1e-4);
});

test('a view without transitions keeps pure per-layer normalization',async()=>{
  const base=deriveAuthoredLayerPlan(cfg(displays),layout(points),0.01);
  const plain=deriveAuthoredLayerPlan(cfg(displays),layout(points),0.01);
  assert.deepEqual([...plain.transforms], [...base.transforms]);
  assert.deepEqual(plain.center,base.center);
});

test('a persisted layer space is an immovable alignment anchor',async()=>{
  const base=deriveAuthoredLayerPlan(cfg(displays),layout(points),0.01);
  const spaceOf=(id)=>id==='a'?base.transforms.get('a'):undefined;
  const aligned=deriveAuthoredLayerPlan(cfg(displays,[{id:'t',upperNodeDisplayId:'n1',lowerNodeDisplayId:'n3'}]),
    layout(points),0.01,undefined,spaceOf);
  const anchor=aligned.transforms.get('a');
  assert.equal(anchor.scale,base.transforms.get('a').scale);
  assert.equal(anchor.originX,base.transforms.get('a').originX);
  assert.equal(anchor.originY,base.transforms.get('a').originY);
  const from=authoredWorldPoint(aligned,'a',{x:0,y:0});
  const to=authoredWorldPoint(aligned,'b',{x:100,y:100});
  assert.ok(Math.hypot(from[0]-to[0],from[1]-to[1])<1e-6);
});
