import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/layer-input-mode.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {canUseLayerNavigation,captureLayerZoomAnchor,advanceLayerZoomIntent}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('scrolling in the editor never follows a semantic layer route',()=>{
  for(const tool of ['select','move','link'])
    assert.equal(canUseLayerNavigation({mode:'edit',tool,dialogOpen:false,temporaryReveal:false}),false,tool);
});

test('preview follows a route only when no editor tool or blocking dialog is active',()=>{
  const base={mode:'preview',tool:'select',dialogOpen:false,temporaryReveal:false};
  assert.equal(canUseLayerNavigation(base),true);
  for(const change of [{tool:'move'},{tool:'link'},{dialogOpen:true},{temporaryReveal:true}])
    assert.equal(canUseLayerNavigation({...base,...change}),false,JSON.stringify(change));
});

test('a newly selected display captures the current zoom before the first wheel frame',()=>{
  const anchor=captureLayerZoomAnchor('workspace:view','render:b:people',1.6);
  assert.deepEqual(anchor,{viewScope:'workspace:view',renderId:'render:b:people',scale:1.6});
  assert.ok(1.0/anchor.scale<1/1.45,'a two-wheel zoom-out is measured from selection time');
  assert.equal(captureLayerZoomAnchor('workspace:view',undefined,1.6),undefined);
  assert.equal(captureLayerZoomAnchor('workspace:view','render:b:people',NaN),undefined);
  assert.equal(captureLayerZoomAnchor('workspace:view','render:b:people',0),undefined);
});

test('preview can traverse a layer after enough outward input even when the camera distance is clamped',()=>{
  const first=advanceLayerZoomIntent(1,1.25,1.45);
  assert.equal(first.direction,undefined);
  const second=advanceLayerZoomIntent(first.ratio,1.25,1.45);
  assert.equal(second.direction,'exit');
  const reversed=advanceLayerZoomIntent(first.ratio,1/1.25,1.45);
  assert.ok(Math.abs(reversed.ratio-1)<1e-12);
  assert.equal(reversed.direction,undefined);
  assert.throws(()=>advanceLayerZoomIntent(1,0,1.45),/positive/i);
});
