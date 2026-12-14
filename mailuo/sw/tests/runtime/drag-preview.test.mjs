import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({entryPoints:['apps/web-react/src/spatial/drag-preview.ts'],
  bundle:true,platform:'node',format:'esm',write:false});
const {createDragPreview,dragProjector,DragFrames}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('drag subscriptions are local and clearing a preview restores the original scene',()=>{
  const drag=createDragPreview(),other=createDragPreview();
  const updates=[];
  const off=drag.subscribe(()=>updates.push(drag.read()));
  const sample={scope:'a',positions:new Map([['visible',{x:0,y:3}]])};
  drag.update(sample);
  drag.update(sample);
  assert.equal(other.read(),undefined);
  drag.update(undefined);
  off();drag.update(sample);
  assert.deepEqual(updates,[sample,undefined]);
});

test('dragging touches only selected render instances and shares styles, labels and relation geometry',()=>{
  const node=(renderId,entityId,layerId,x,z)=>({kind:'record',renderId,entityId,layerId,semanticLevel:0,position:[x,0,z]});
  const nodes=[node('a1','a','top',2,3),node('a2','a','lower',8,-1),node('b','b','top',0,3)];
  const layers=[{id:'top',localScale:2,origin:{x:10,y:5}},{id:'lower'}];
  const base={authoredLayers:true,projection:{nodes,layers,edges:[{endpointRenderIds:['a2','b']}]},
    labels:new Map(),authoredNodeStyles:new Map(),semanticGeometry:{}};
  const positions=new Map([['a2',{x:6,y:2}],['b',{x:-3,y:1}]]);
  const preview={scope:'first',positions};
  const project=dragProjector(base.projection,'first',.25);
  assert.equal(dragProjector(base.projection,'other',.25)(preview),undefined);
  assert.equal(project(undefined),undefined);
  const moved=project(preview);
  assert.equal(moved.size,2);
  assert.equal(moved.has('a1'),false);
  assert.deepEqual(moved.get('a2'),[1.5,-.5,-1]);
  assert.deepEqual(moved.get('b'),[4,3,3]);
  const last=project({scope:'first',positions:new Map([['b',{x:10,y:3}]])});
  assert.equal(last.has('a2'),false);
  assert.deepEqual(last.get('b'),[30,-1,3]);
  assert.deepEqual(nodes[1].position,[8,0,-1]);
  assert.deepEqual(base.projection.edges[0].endpointRenderIds,['a2','b']);
});

test('an earlier WebGL frame retains the preview until it draws the adopted projection',()=>{
  const handoff=new DragFrames(),a={},b={},c={},pending=new Map([['x',[8,0,0]]]);
  handoff.stage('view',a,pending);
  assert.equal(handoff.forFrame(a),pending);
  handoff.stage('view',b);
  handoff.stage('view',c);
  assert.equal(handoff.forFrame(a),pending);
  assert.equal(handoff.forFrame(b),pending);
  assert.equal(handoff.forFrame(c),undefined);
  handoff.stage('view',c,pending);handoff.forFrame(c);
  handoff.stage('other',a);
  assert.equal(handoff.forFrame(c),undefined);
});

test('idle projections do not index nodes or schedule another draw, and preview cancellation wakes a settled scene',()=>{
  let indexes=0;
  const projection={get layers(){indexes++;return [];},get nodes(){indexes++;return [{renderId:'n',layerId:'l',position:[0,0,0]}];}};
  const project=dragProjector(projection,'view',1),frames=new DragFrames();
  const positions=new Map([['n',{x:1,y:2}]]);
  for(const input of [undefined,{scope:'other',positions},{scope:'view',positions:new Map()}])
    assert.equal(frames.stage('view',projection,project(input)),false);
  assert.equal(indexes,0);
  for(const x of [1,2]){
    positions.set('n',{x,y:2});
    assert.equal(frames.stage('view',projection,project({scope:'view',positions})),true);
    assert.deepEqual(frames.forFrame(projection).get('n'),[x,-2,0]);
  }
  assert.equal(indexes,2);
  assert.equal(frames.stage('view',projection),true);
  assert.equal(frames.forFrame(projection),undefined);
  assert.equal(frames.stage('view',projection),false);
  frames.stage('view',projection,project({scope:'view',positions}));
  frames.forFrame(projection);
  assert.equal(frames.stage('other',projection),true);
  assert.equal(frames.forFrame(projection),undefined);
});
