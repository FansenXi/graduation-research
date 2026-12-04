import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=async entry=>{
  const result=await build({entryPoints:[new URL(entry,import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
    bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
  return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
};
// The wheel destination resolution now lives in selectWheelRoute (pure, author-order
// driven); the old count-based resolveLayerZoomAction has been removed.
const {selectWheelRoute}=await bundle('../../apps/web-react/src/wheel-route.ts');
const {advanceLayerZoomIntent}=await bundle('../../apps/web-react/src/layer-input-mode.ts');

const layer=(id)=>({id});
const cand=(layerId,nodeId)=>({layer:{id:layerId},node:{id:nodeId}});
const run=(layers,direction,candidates,hasUsableReturn)=>selectWheelRoute({layers,direction,candidates,hasUsableReturn});

test('outward scroll returns first, before any explicit exit destination',()=>{
  const layers=[layer('layer:a'),layer('layer:b')];
  const candidates=[cand('layer:a','node:a'),cand('layer:b','node:b')];
  // A usable return path wins over every outward candidate.
  assert.deepEqual(run(layers,'exit',candidates,true),{kind:'return'});
  // Without a return path, the explicit exit destination is used.
  assert.equal(run(layers,'exit',candidates,false).kind,'direct');
});

test('inward scroll never returns, even when a return path exists',()=>{
  const layers=[layer('layer:a')];
  const result=run(layers,'enter',[cand('layer:a','node:a')],true);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:a');
});

test('outward without a return path picks the last eligible layer by author order',()=>{
  const layers=[layer('layer:a'),layer('layer:b'),layer('layer:c')];
  const result=run(layers,'exit',[cand('layer:a','node:a'),cand('layer:c','node:c')],false);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:c');
  assert.equal(result.option.node.id,'node:c');
});

test('no valid destination falls back to ordinary zoom',()=>{
  assert.deepEqual(run([layer('layer:a')],'enter',[],undefined),{kind:'none'});
  assert.deepEqual(run([layer('layer:a')],'exit',[],false),{kind:'none'});
  assert.deepEqual(run([layer('layer:a')],'exit',[cand('layer:absent','node:x')],false),{kind:'none'});
});

test('the fallback only engages after enough outward input',()=>{
  const first=advanceLayerZoomIntent(1,1.25,1.45);
  assert.equal(first.direction,undefined);
  const second=advanceLayerZoomIntent(first.ratio,1.25,1.45);
  assert.equal(second.direction,'exit');
});
