import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/layer-input-mode.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {focusReadingBand,layerReadingBand,advanceLayerReading,advanceLayerZoomIntent}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

// Zoom factors are the exp() output of gestures.ts: upward scroll (<1) is 'enter' (closer), downward (>1) is 'exit'.
const FIT=60;

test('layerReadingBand places near below far and both within the rig limits',()=>{
  const band=layerReadingBand(30,{fitDistance:FIT});
  assert.ok(band.nearDistance>0);
  assert.ok(band.farDistance>=band.nearDistance);
  assert.ok(band.nearDistance<=FIT,'near never exceeds the fit distance');
  assert.ok(band.farDistance<=Math.max(6,FIT*3.5),'far is capped at the rig maximum');
});

test('layerReadingBand keeps a large layer readable without pushing near below the rig minimum',()=>{
  const band=layerReadingBand(1000,{fitDistance:FIT});
  // A huge layer's near edge is capped at the fit distance (it already fills the viewport there);
  // its far edge is capped at the rig maximum.
  assert.equal(band.nearDistance,FIT);
  assert.equal(band.farDistance,Math.max(6,FIT*3.5));
});

test('layerReadingBand falls back to the rig minimum and fit distance for an empty layer',()=>{
  const band=layerReadingBand(0,{fitDistance:FIT});
  assert.equal(band.nearDistance,Math.max(5,FIT*0.2));
  assert.equal(band.farDistance,FIT);
});

test('layerReadingBand rejects invalid extent or fit distance',()=>{
  assert.throws(()=>layerReadingBand(-1,{fitDistance:FIT}),/non-negative/i);
  assert.throws(()=>layerReadingBand(Number.NaN,{fitDistance:FIT}),/non-negative/i);
  assert.throws(()=>layerReadingBand(30,{fitDistance:0}),/positive/i);
});

test('advanceLayerReading enters when zooming in past the near edge with a forward correspondence',()=>{
  const band=layerReadingBand(30,{fitDistance:FIT});
  assert.equal(advanceLayerReading({distance:band.nearDistance,factor:0.85,band,hasEnter:true,hasExit:false}).direction,'enter');
});

test('advanceLayerReading returns when zooming out past the far edge with a return correspondence',()=>{
  const band=layerReadingBand(30,{fitDistance:FIT});
  assert.equal(advanceLayerReading({distance:band.farDistance,factor:1.3,band,hasEnter:false,hasExit:true}).direction,'exit');
});

test('advanceLayerReading stays plain zoom inside the band or without a correspondence',()=>{
  const band=layerReadingBand(30,{fitDistance:FIT});
  const mid=(band.nearDistance+band.farDistance)/2;
  assert.deepEqual(advanceLayerReading({distance:mid,factor:0.85,band,hasEnter:true,hasExit:true}),{});
  assert.deepEqual(advanceLayerReading({distance:mid,factor:1.3,band,hasEnter:true,hasExit:true}),{});
  // Crossing the near edge with no forward correspondence is a normal zoom, not a shortcut.
  assert.deepEqual(advanceLayerReading({distance:band.nearDistance,factor:0.85,band,hasEnter:false,hasExit:true}),{});
  // Crossing the far edge with no return correspondence stays zoom too.
  assert.deepEqual(advanceLayerReading({distance:band.farDistance,factor:1.3,band,hasEnter:true,hasExit:false}),{});
});

test('advanceLayerReading is stateless: repeated identical events give the identical direction',()=>{
  const band=layerReadingBand(30,{fitDistance:FIT});
  const first=advanceLayerReading({distance:band.nearDistance,factor:0.8,band,hasEnter:true,hasExit:false});
  const second=advanceLayerReading({distance:band.nearDistance,factor:0.8,band,hasEnter:true,hasExit:false});
  assert.deepEqual(first,{direction:'enter'});
  assert.deepEqual(second,{direction:'enter'});
});

test('advanceLayerReading rejects invalid inputs',()=>{
  const band=layerReadingBand(30,{fitDistance:FIT});
  assert.throws(()=>advanceLayerReading({distance:0,factor:0.85,band,hasEnter:true,hasExit:false}),/positive/i);
  assert.throws(()=>advanceLayerReading({distance:30,factor:0,band,hasEnter:true,hasExit:false}),/positive/i);
  assert.throws(()=>advanceLayerReading({distance:30,factor:0.85,band:{nearDistance:0,farDistance:30},hasEnter:true,hasExit:false}),/positive/i);
});

test('the original undocked intent is unchanged for non-preview callers',()=>{
  const first=advanceLayerZoomIntent(1,1.25,1.45);
  assert.equal(first.direction,undefined);
  assert.equal(advanceLayerZoomIntent(first.ratio,1.25,1.45).direction,'exit');
});

test('a retained focus camera can reach both routes even when the computed fit is smaller than its minimum',()=>{
  for(const fit of [1,5,9.45547550847295,12,14,60]){
    const band=focusReadingBand(fit);
    const input={band,hasEnter:true,hasExit:true};
    const close=Math.max(5,fit*.2),far=Math.max(6,fit*3.5);
    assert.ok(close<=band.nearDistance&&band.nearDistance<band.farDistance&&band.farDistance<=far);
    assert.equal(advanceLayerReading({...input,distance:close,factor:.9}).direction,'enter');
    assert.equal(advanceLayerReading({...input,distance:far,factor:1.1}).direction,'exit');
    assert.deepEqual(advanceLayerReading({...input,distance:close,factor:.9,hasEnter:false}),{});
  }
  assert.deepEqual(focusReadingBand(60),{nearDistance:24,farDistance:84});
});
