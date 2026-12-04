import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/layer-input-mode.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {resolveLayerZoomAction,advanceLayerZoomIntent}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('a single explicit outward candidate keeps the route instead of falling back to the stack',()=>{
  assert.equal(resolveLayerZoomAction('exit',1,'enter'),'route');
  assert.equal(resolveLayerZoomAction('exit',1,'exit'),'route');
  assert.equal(resolveLayerZoomAction('enter',1,'enter'),'route');
});

test('multiple outward candidates keep the disambiguation dialog instead of falling back',()=>{
  assert.equal(resolveLayerZoomAction('exit',2,'enter'),'choices');
  assert.equal(resolveLayerZoomAction('exit',3,undefined),'choices');
});

test('exit with no outward candidate reuses the stack only when the layer was entered from a shallower one',()=>{
  assert.equal(resolveLayerZoomAction('exit',0,'enter'),'return');
  assert.equal(resolveLayerZoomAction('exit',0,'exit'),'none');
  assert.equal(resolveLayerZoomAction('exit',0,undefined),'none');
});

test('entering never falls back to the stack',()=>{
  assert.equal(resolveLayerZoomAction('enter',0,'enter'),'none');
  assert.equal(resolveLayerZoomAction('enter',0,'exit'),'none');
});

test('invalid candidate counts are rejected',()=>{
  assert.throws(()=>resolveLayerZoomAction('exit',-1,'enter'),/non-negative/);
  assert.throws(()=>resolveLayerZoomAction('exit',1.5,'enter'),/non-negative/);
});

test('the fallback only engages after enough outward input',()=>{
  const first=advanceLayerZoomIntent(1,1.25,1.45);
  assert.equal(first.direction,undefined);
  const second=advanceLayerZoomIntent(first.ratio,1.25,1.45);
  assert.equal(second.direction,'exit');
});
