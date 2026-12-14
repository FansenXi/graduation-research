import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const {outputFiles}=await build({
  entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/spatial/scene/projection-transitions.ts',import.meta.url))],
  platform:'node',format:'esm',bundle:true,write:false,logLevel:'silent',
});
const {ProjectionTransitions}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const motion={detailEnterMs:640,detailExitMs:720,layerFadeMs:340};
function fixture(){
  const state=new ProjectionTransitions();
  let previous=[];
  const show=(nodes,layers,direct=true,reduced=false)=>{
    const projection={level:'overview',nodes:nodes.map(renderId=>({renderId})),
      layers:Object.entries(layers).map(([id,weightTarget])=>({id,weightTarget}))};
    state.setProjection(projection,new Set(nodes),previous,motion,direct,reduced);
    previous=nodes;
  };
  return {state,show};
}

test('an authored edit and its undo have final node and layer weights at the first frame',()=>{
  const {state,show}=fixture();
  show(['a'],{background:1});
  show(['a','b','hub'],{background:0,manual:1});
  for(const id of ['a','b','hub'])assert.equal(state.nodeWeight(id),1);
  assert.equal(state.layerWeight('background'),0);
  assert.equal(state.layerWeight('manual'),1);
  show(['a'],{background:1});
  assert.equal(state.nodeWeight('b'),0);
  assert.equal(state.nodeWeight('hub'),0);
  assert.equal(state.layerWeight('manual'),0);
  assert.equal(state.layerWeight('background'),1);
  state.step(16);
  assert.equal(state.nodeWeight('a'),1);
});

test('entering reading preserves common nodes and animates new and departing ones',()=>{
  const {state,show}=fixture();
  show(['a','b'],{top:1,lower:0});
  show(['a','c'],{top:1,lower:1},false);
  assert.equal(state.nodeWeight('a'),1);
  assert.equal(state.nodeWeight('b'),1);
  assert.equal(state.nodeWeight('c'),0);
  state.step(16);
  for(const value of [state.nodeWeight('b'),state.nodeWeight('c'),state.layerWeight('lower')])
    assert.ok(value>0&&value<1);
  assert.equal(state.nodeWeight('a'),1);
  show(['a','c'],{top:1,lower:1});
  assert.equal(state.nodeWeight('b'),0);
  assert.equal(state.nodeWeight('c'),1);
  assert.equal(state.layerWeight('lower'),1);
});

test('an interrupted reading transition reverses from current opacity and honors reduced motion',()=>{
  const {state,show}=fixture();
  show(['a'],{top:1},false);
  state.step(100);
  const start=state.nodeWeight('a'),top=state.layerWeight('top');
  show([],{top:0},false);
  assert.equal(state.nodeWeight('a'),start);
  state.step(50);
  assert.ok(state.nodeWeight('a')<start&&state.nodeWeight('a')>0);
  assert.ok(state.layerWeight('top')<top&&state.layerWeight('top')>0);
  show(['a'],{top:1},false,true);
  assert.equal(state.nodeWeight('a'),1);
  assert.equal(state.layerWeight('top'),1);
});

test('returning to editing drops interrupted weights and the next reading starts at the latest membership',()=>{
  const {state,show}=fixture();
  show(['gone','kept'],{upper:1},false);
  state.step(40);
  assert.ok(state.nodeWeight('kept')<1);
  show(['kept','new'],{upper:1});
  show(['new','last'],{lower:1});
  assert.deepEqual(['gone','kept','new','last'].map(id=>state.nodeWeight(id)),[0,0,1,1]);
  show(['old','last'],{upper:1},false);
  assert.deepEqual(['gone','kept','new','last','old'].map(id=>state.nodeWeight(id)),[0,0,1,1,0]);
  state.step(20);
  assert.ok(state.nodeWeight('new')>0&&state.nodeWeight('new')<1);
  assert.equal(state.nodeWeight('last'),1);
  assert.ok(state.nodeWeight('old')>0&&state.nodeWeight('old')<1);
  show([],{});
  show(['gone'],{upper:1},false);
  assert.equal(state.nodeWeight('gone'),0);
  assert.equal(state.nodeWeight('new'),0);
});

test('reading opacity and node expansion finish on their own motion deadlines',()=>{
  const {state,show}=fixture();
  show(['opening'],{foreground:1},false);
  for(const ms of [50,80,80,80,49])state.step(ms);
  assert.ok(state.layerWeight('foreground')<1);
  state.step(1);
  assert.equal(state.layerWeight('foreground'),1);
  assert.ok(state.nodeWeight('opening')<1);
  // Reissuing an unchanged projection must not restart its fade.
  show(['opening'],{foreground:1},false);
  for(const ms of [100,100,99])state.step(ms);
  assert.ok(state.nodeWeight('opening')<1);
  state.step(1);assert.equal(state.nodeWeight('opening'),1);
});

test('an interrupted fade depends on elapsed time, independent of frame partitioning',()=>{
  function simulate(step){
    const {state,show}=fixture();
    show(['a'],{layer:.8},false);
    for(const ms of step)state.step(ms);
    const before=[state.nodeWeight('a'),state.layerWeight('layer')];
    show([],{layer:.15},false);
    assert.deepEqual([state.nodeWeight('a'),state.layerWeight('layer')],before);
    state.step(30);
    assert.ok(state.nodeWeight('a')>0&&state.nodeWeight('a')<before[0]);
    const result=[...before,state.nodeWeight('a'),state.layerWeight('layer')];
    state.step(640);
    assert.equal(state.nodeWeight('a'),0);
    assert.equal(state.layerWeight('layer'),.15);
    return result;
  }
  const many=simulate([20,20,20,20,20,20,20,20,20,20]),one=simulate([200]);
  many.forEach((value,index)=>assert.ok(Math.abs(value-one[index])<1e-12));
});

test('a layer that left the reading projection cannot supply stale opacity on re-entry',()=>{
  const {state,show}=fixture();
  show(['b'],{old:1});
  show(['b'],{current:.3},false);
  assert.equal(state.layerWeight('old'),0);
  show(['b'],{old:1},false);
  assert.equal(state.layerWeight('old'),0);
  state.step(16);
  assert.ok(state.layerWeight('old')>0&&state.layerWeight('old')<1);
});

test('republishing an unchanged overview during an exit cannot retime the active fade',()=>{
  function observe(again){
    const state=new ProjectionTransitions();
    const display=(level,ids,old,direct=false)=>state.setProjection({level,layers:[{id:'layer',weightTarget:1}]},
      new Set(ids),old,motion,direct,false);
    display('research',['a'],[],true);
    display('overview',['a','b'],['a']);state.step(100);
    if(again)display('overview',['a','b'],['a','b']);
    state.step(220);
    const midpoint=state.nodeWeight('b');
    state.step(320);
    const near=state.nodeWeight('b');
    state.step(80);
    return [midpoint,near,state.nodeWeight('b')];
  }
  const expected=observe(false);
  assert.ok(expected[0]>0&&expected[1]>expected[0]&&expected[1]<1);
  assert.equal(expected[2],1);
  assert.deepEqual(observe(true),expected);
});

test('a reversal after a stalled frame accrues only time since the new target was published',()=>{
  function reverse(pause){
    const state=new ProjectionTransitions();
    const display=(ids,previous,value,now)=>state.setProjection({level:'overview',layers:[{id:'layer',weightTarget:value}]},
      new Set(ids),previous,motion,false,false,now);
    display(['a','b'],[],1,1000);
    state.stepTo(1200);
    const start=[state.nodeWeight('b'),state.layerWeight('layer')];
    display(['a'],['a','b'],0,1200+pause);
    assert.deepEqual([state.nodeWeight('b'),state.layerWeight('layer')],start);
    state.stepTo(1205+pause);
    const result=[state.nodeWeight('b'),state.layerWeight('layer')];
    result.forEach((v,i)=>assert.ok(v<start[i]&&v>.9*start[i]));
    if(pause>640)assert.equal(state.nodeWeight('a'),1,'the other node still follows the original timeline');
    return result;
  }
  assert.deepEqual(reverse(900),reverse(0));
});

test('a short fade starts when published even when the previous frame was much earlier',()=>{
  const state=new ProjectionTransitions();
  const short={detailEnterMs:2,detailExitMs:2,layerFadeMs:2};
  state.setProjection({level:'overview',layers:[{id:'l',weightTarget:1}]},new Set(['a']),[],short,false,false,2100);
  state.stepTo(2100);
  assert.equal(state.nodeWeight('a'),0);
  assert.equal(state.layerWeight('l'),0);
  state.stepTo(2101);
  for(const v of [state.nodeWeight('a'),state.layerWeight('l')])assert.ok(v>0&&v<1);
  state.stepTo(2102);
  assert.equal(state.nodeWeight('a'),1);
  assert.equal(state.layerWeight('l'),1);
});
