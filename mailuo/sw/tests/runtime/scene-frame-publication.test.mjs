import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const bundle=await build({entryPoints:['apps/web-react/src/spatial/runtime.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {SpatialRuntime}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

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
