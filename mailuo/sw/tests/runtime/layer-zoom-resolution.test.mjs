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
const {selectWheelRoute,isReciprocalReturn}=await bundle('../../apps/web-react/src/wheel-route.ts');
const {advanceLayerZoomIntent}=await bundle('../../apps/web-react/src/layer-input-mode.ts');

const layer=(id)=>({id});
const cand=(layerId,nodeId)=>({layer:{id:layerId},node:{id:nodeId}});
const run=(layers,direction,candidates)=>selectWheelRoute({layers,direction,candidates});

test('outward scroll uses an explicit exit destination, never a bare return',()=>{
  const layers=[layer('layer:a'),layer('layer:b')];
  const candidates=[cand('layer:a','node:a'),cand('layer:b','node:b')];
  // Reversed author order picks the last layer with a candidate; a previous enter visit is
  // handled separately by isReciprocalReturn, not by returning 'return' from the selector.
  const result=run(layers,'exit',candidates);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:b');
  assert.equal(result.option.node.id,'node:b');
  // The reciprocal-return camera optimization is independent of candidate selection.
  assert.equal(isReciprocalReturn({viewScope:'v',direction:'exit',sourceDisplayId:'node:b',destinationDisplayId:'node:a',
    visit:{viewScope:'v',direction:'enter',sourceDisplayId:'node:a',landingDisplayId:'node:b'}}),true);
});

test('inward scroll picks the first layer by author order',()=>{
  const layers=[layer('layer:a'),layer('layer:b')];
  const result=run(layers,'enter',[cand('layer:b','node:b'),cand('layer:a','node:a')]);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:a');
});

test('multiple same-layer targets land on the first transitions entry, never a menu',()=>{
  const layers=[layer('layer:overview')];
  const candidates=[cand('layer:overview','node:a'),cand('layer:overview','node:b')];
  const result=run(layers,'exit',candidates);
  assert.equal(result.kind,'direct');
  assert.equal(result.option.node.id,'node:a');
  // Reversing the transitions order changes which target wins (no re-sorting).
  const reversed=run(layers,'exit',[...candidates].reverse());
  assert.equal(reversed.option.node.id,'node:b');
});

test('a nearer author layer excludes farther layers in both directions',()=>{
  const layers=[layer('layer:near'),layer('layer:far')];
  const candidates=[cand('layer:far','node:far'),cand('layer:near','node:near')];
  assert.equal(run(layers,'enter',candidates).layerId,'layer:near');
  assert.equal(run(layers,'exit',candidates).layerId,'layer:far');
});

test('no explicit destination falls back to ordinary zoom',()=>{
  assert.deepEqual(run([layer('layer:a')],'enter',[]),{kind:'none'});
  assert.deepEqual(run([layer('layer:a')],'exit',[]),{kind:'none'});
  assert.deepEqual(run([layer('layer:a')],'exit',[cand('layer:absent','node:x')]),{kind:'none'});
});

test('the fallback only engages after enough outward input',()=>{
  const first=advanceLayerZoomIntent(1,1.25,1.45);
  assert.equal(first.direction,undefined);
  const second=advanceLayerZoomIntent(first.ratio,1.25,1.45);
  assert.equal(second.direction,'exit');
});
