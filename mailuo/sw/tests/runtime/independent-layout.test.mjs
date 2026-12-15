import test from 'node:test';
import assert from 'node:assert/strict';
import {layeredLayout} from '../../dist/layout-engine/src/local-layout.js';
import {layoutWithoutSolver} from '../../dist/layout-engine/src/authored-layout.js';
import {planAuthoredSpatial} from '../../dist/spatial-engine/src/authored-spatial.js';

function independent(count){
  const layerId='notes';
  const nodeDisplays=Array.from({length:count},(_,i)=>({
    id:'页"\\ '+(count-i),entityId:'entry'+i,layerId,
  }));
  const config={format:'mailuo-authored-display',version:1,
    layers:[{id:layerId,name:'未连线',visible:true}],nodeDisplays,relationDisplays:[]};
  const view={id:'map',positions:{},authoredDisplay:config};
  const records=new Map(nodeDisplays.map(({entityId:id},i)=>[id,{id,typeId:'item',schemaVersion:1,
    fields:{name:i%2?'这是一条含长标题的笔记 '+i:'短标题 '+i}}]));
  return {config,view,snapshot:{records,relations:new Map()}};
}

test('independent component positions agree with the layered adapter across row boundaries',async()=>{
  for(const count of [1,2,3,4,5,8,9,14,15,16,23,24,25,49,80,100,157,401]){
    const {config,view}=independent(count);
    const keys=config.nodeDisplays.map(n=>JSON.stringify(['authored-layout-node',view.id,n.id])).sort();
    const reference=await layeredLayout.layout({nodes:keys,edges:[],constraints:[],allowOverlappingFixed:true});
    assert.deepEqual(reference.conflicts,[]);
    const actual=layoutWithoutSolver(view.id,config,{nodes:[],edges:[]});
    assert.ok(actual,'independent nodes must not load a solver, count='+count);
    assert.equal(actual.nodePositions.size,count);
    for(const key of keys)assert.deepEqual(actual.nodePositions.get(JSON.parse(key)[2]),reference.positions[key],count+' nodes, '+key);
    config.nodeDisplays.reverse();
    assert.deepEqual(layoutWithoutSolver(view.id,config,{nodes:[],edges:[]}),actual);
  }
});

test('small unlinked edits include label refinement immediately, larger refinements still run off-thread',async()=>{
  for(const n of [2,5,12]){
    const data=independent(n),before=structuredClone(data);
    const plan=planAuthoredSpatial(data);
    const immediate=plan.layoutNow();
    assert.ok(immediate);
    assert.deepEqual(immediate,await plan.layout());
    assert.deepEqual(data,before);
  }
  assert.equal(planAuthoredSpatial(independent(60)).layoutNow(),undefined);
});

test('a fixed position among unplaced records still requires constrained placement',async()=>{
  const data=independent(4),p={x:123,y:107};
  data.config.nodeDisplays[1].position=p;
  const plan=planAuthoredSpatial(data);
  assert.equal(plan.layoutNow(),undefined);
  assert.deepEqual((await plan.layout()).nodePositions.get(data.config.nodeDisplays[1].id),p);
});
