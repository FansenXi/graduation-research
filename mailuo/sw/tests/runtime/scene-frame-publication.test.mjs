import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const bundle=await build({entryPoints:['apps/web-react/src/spatial/runtime.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {SpatialRuntime}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('the second host of a committed projection cannot erase the final viewport count',()=>{
  const runtime=new SpatialRuntime(false);
  const current={layers:[],nodes:[{renderId:'a'},{renderId:'b'}]};
  const adapter={projection:current};
  runtime.setProjection(current,adapter);
  runtime.publishFrames(current,new Map());
  runtime.viewportRecordCount=1;
  runtime.setProjection(current,adapter);
  assert.equal(runtime.viewportRecordCount,1);
  runtime.setProjection({...current},null);
  assert.equal(runtime.viewportRecordCount,undefined);
});

test('a delayed empty frame or a superseded label adapter cannot signal readiness for the current scene',()=>{
  const runtime=new SpatialRuntime(false);
  const blank={projection:{layers:[],nodes:[]}},first={projection:{layers:[],nodes:[{renderId:'a'}]}};
  const labels={projection:first.projection,labels:new Map([['a','更名']])};
  runtime.setProjection(first.projection,first);
  runtime.publishFrames(blank.projection,new Map());
  assert.equal(runtime.ownsFrame(blank,first),false);
  assert.equal(runtime.ownsFrame(first,first),false);
  runtime.publishFrames(first.projection,new Map([['a',{visible:true}]]));
  assert.equal(runtime.ownsFrame(first,first),true);
  assert.equal(runtime.ownsFrame(first,labels),false);
  assert.equal(runtime.ownsFrame(first,null),false);
  runtime.reset();
  assert.equal(runtime.ownsFrame(first,first),false);
});

test('a smaller projection cannot claim the previous frame by matching just its surviving nodes',()=>{
  const runtime=new SpatialRuntime(false);
  const all={layers:[],nodes:[{renderId:'a'},{renderId:'b'}]};
  const reduced={layers:[],nodes:[all.nodes[0]]};
  const frames=new Map([['a',{visible:true}],['b',{visible:true}]]);
  runtime.setProjection(all,null);
  assert.equal(runtime.frameSerialFor(all),null);
  runtime.publishFrames(all,frames);
  assert.equal(runtime.frameSerialFor(all),1);
  runtime.setProjection(reduced,null);
  assert.ok(reduced.nodes.every(node=>runtime.frames.get(node.renderId)?.visible));
  assert.equal(runtime.frameSerialFor(reduced),null);
  const next=new Map([['a',{visible:true}]]);
  runtime.publishFrames(reduced,next);
  assert.equal(runtime.frames,next);
  assert.equal(runtime.frameSerialFor(reduced),2);
  assert.equal(runtime.frameSerialFor(all),null);
  runtime.reset();
  assert.equal(runtime.frameSerialFor(reduced),null);
});

test('publication time stays with the current projection until it is replaced or reset',t=>{
  let now=10;
  t.mock.method(performance,'now',()=>now);
  const runtime=new SpatialRuntime(false),a={},b={};
  assert.equal(runtime.firstPublishedAtFor(a),null);
  runtime.publishFrames(a,new Map());
  now=20;
  runtime.publishFrames(a,new Map());
  assert.equal(runtime.frameSerialFor(a),2);
  assert.equal(runtime.firstPublishedAtFor(a),10);
  assert.equal(runtime.firstPublishedAtFor(b),null);
  runtime.publishFrames(b,new Map());
  assert.equal(runtime.firstPublishedAtFor(a),null);
  assert.equal(runtime.firstPublishedAtFor(b),20);
  now=30;
  runtime.publishFrames(a,new Map());
  assert.equal(runtime.firstPublishedAtFor(a),30);
  runtime.reset();
  assert.equal(runtime.firstPublishedAtFor(a),null);
});

test('switching a focused role wakes a sleeping scene without a React selection change',()=>{
  const runtime=new SpatialRuntime();
  const requests=[];
  runtime.requestFrame=()=>requests.push(runtime.hoveredBranchRenderId);
  runtime.setHoveredBranch(null);
  runtime.setHoveredBranch('first');
  runtime.setHoveredBranch('first');
  runtime.setHoveredBranch('second');
  runtime.setHoveredBranch(null);
  runtime.setHoveredBranch(null);
  assert.deepEqual(requests,['first','second',null]);
  runtime.continuing=true;
  runtime.reset();
  assert.equal(runtime.continuing,false);
  assert.equal(requests.length,3,'unmount does not wake the renderer');
});
