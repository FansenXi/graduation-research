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
