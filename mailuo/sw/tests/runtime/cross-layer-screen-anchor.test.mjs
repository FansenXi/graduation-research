import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const base=fileURLToPath(new URL('../../apps/web-react/src/spatial/',import.meta.url));

async function loadModule(entry){
  const result=await build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
  return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

const MOTION={hoverMs:200,focusMs:460,detailEnterMs:640,detailExitMs:720,layerFadeMs:300,panelMs:200,dampingMs:90,wheelZoomSpeed:1,ctrlZoomSpeed:2.6,pinchZoomSpeed:1,panSpeed:1,pitchInitial:0.14,pitchMax:0.5,yawLimit:0.55,semanticOverviewScale:0.52,labelThrottleMs:100,hudThrottleMs:100,remapSwitchMargin:1.25,remapMidpointRatio:0.5,remapMinIntervalMs:150,dofFocusRange:40,dofBokehScale:1};

const {resolveScreenAnchor}=await loadModule(base+'anchor.ts');

test('on-screen source anchor keeps exact position',()=>{
  const anchor=resolveScreenAnchor({x:260.5,y:173.8,inFront:true},{x:0,y:0,width:1440,height:900});
  assert.deepEqual(anchor,{x:260.5,y:173.8});
});

test('on-screen source at the very edge is not pulled inward',()=>{
  const anchor=resolveScreenAnchor({x:5,y:5,inFront:true},{x:0,y:0,width:1440,height:900});
  assert.deepEqual(anchor,{x:5,y:5});
});

test('fully off-screen source clamps into visible region with margin',()=>{
  const anchor=resolveScreenAnchor({x:2000,y:-50,inFront:true},{x:0,y:0,width:1440,height:900});
  assert.equal(anchor.x,1440-16);
  assert.equal(anchor.y,16);
});

test('behind-camera source returns undefined',()=>{
  assert.equal(resolveScreenAnchor({x:400,y:300,inFront:false},{x:0,y:0,width:1440,height:900}),undefined);
});

test('non-finite or empty viewport returns undefined',()=>{
  assert.equal(resolveScreenAnchor({x:NaN,y:100,inFront:true},{x:0,y:0,width:1440,height:900}),undefined);
  assert.equal(resolveScreenAnchor({x:100,y:100,inFront:true},{x:0,y:0,width:0,height:0}),undefined);
});

test('viewport offset shifts the clamp window',()=>{
  const viewport={x:200,y:0,width:700,height:900};
  const anchor=resolveScreenAnchor({x:10,y:10,inFront:true},viewport);
  assert.equal(anchor.x,200+16);
  assert.equal(anchor.y,16);
});

test('focusNode offset is relative to canvas centre when no view offset',async()=>{
  const {CameraRig}=await loadModule(base+'interaction/CameraRig.ts');
  const rig=new CameraRig({dom:{},width:550,height:800,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});
  rig.setTarget([0,0,0]);
  const axis=rig.projectToScreen([0,0,0]);
  assert.ok(Math.abs(axis.x-275)<1&&Math.abs(axis.y-400)<1,`axis=${JSON.stringify(axis)}`);
  rig.focusNode([0,0,0],{distance:60,offset:{x:50,y:-30},duration:0});
  const projected=rig.projectToScreen([0,0,0]);
  assert.ok(Math.abs(projected.x-(275+50))<2,`x=${projected.x}`);
  assert.ok(Math.abs(projected.y-(400-30))<2,`y=${projected.y}`);
});

test('focusNode offset is relative to visible-region centre under a bottom view offset',async()=>{
  const {CameraRig}=await loadModule(base+'interaction/CameraRig.ts');
  const rig=new CameraRig({dom:{},width:550,height:800,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});
  rig.setTarget([0,0,0]);
  // Reserve 88px at the bottom: visible region = 550×712, centre (275,356) not (275,400).
  rig.setViewOffset({x:0,y:0,width:550,height:712},{width:550,height:800});
  const axis=rig.projectToScreen([0,0,0]);
  assert.ok(Math.abs(axis.x-275)<1&&Math.abs(axis.y-356)<1,`axis=${JSON.stringify(axis)}`);
  rig.focusNode([0,0,0],{distance:60,offset:{x:50,y:-30},duration:0});
  const projected=rig.projectToScreen([0,0,0]);
  assert.ok(Math.abs(projected.x-(275+50))<2,`x=${projected.x}`);
  assert.ok(Math.abs(projected.y-(356-30))<2,`y=${projected.y}`);
});

test('offset = anchor - visible centre round-trips to the same full-canvas position (left/bottom bias)',async()=>{
  const {CameraRig}=await loadModule(base+'interaction/CameraRig.ts');
  const rig=new CameraRig({dom:{},width:550,height:800,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});
  rig.setTarget([0,0,0]);
  rig.setViewOffset({x:60,y:0,width:490,height:712},{width:550,height:800});
  const visible=rig.getVisibleViewport();
  const source=rig.projectToScreen([0,0,0]); // optical axis = visible centre
  const anchor={x:source.x+40,y:source.y-25}; // a right/up-biased source, in full-canvas px
  rig.focusNode([0,0,0],{distance:60,
    offset:{x:anchor.x-(visible.x+visible.width/2),y:anchor.y-(visible.y+visible.height/2)},duration:0});
  const projected=rig.projectToScreen([0,0,0]);
  assert.ok(Math.abs(projected.x-anchor.x)<2,`x=${projected.x} anchor=${anchor.x}`);
  assert.ok(Math.abs(projected.y-anchor.y)<2,`y=${projected.y} anchor=${anchor.y}`);
});

test('focusNode offset with explicit distance respects the distance clamp',async()=>{
  const {CameraRig}=await loadModule(base+'interaction/CameraRig.ts');
  const rig=new CameraRig({dom:{},width:550,height:800,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});
  rig.setTarget([0,0,0]);
  rig.focusNode([0,0,0],{distance:300,offset:{x:20,y:20},duration:0});
  assert.ok(Math.abs(rig.getState().distance-210)<1,`distance=${rig.getState().distance}`);
});

test('shared location frames a companion and nearby clues without fitting a distant branch or changing zoom',async()=>{
  const {CameraRig}=await loadModule(base+'interaction/CameraRig.ts');
  const rig=new CameraRig({dom:{},width:564,height:724,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});
  const subject=[0,0,0],partner=[0,2,0],clue=[1.5,2,0],distant=[0,-80,0];
  rig.restore({...rig.snapshot(),target:subject,fitDistance:3.8,distance:5,pitch:.14,yaw:0,extraZoom:1.4},0);
  const before=rig.snapshot();
  assert.ok(rig.projectToScreen(partner).y<0,JSON.stringify([before,rig.projectToScreen(partner)]));
  rig.focusOccurrence(subject,[partner,clue],0);
  const local=rig.snapshot();
  rig.restore(before,0);
  rig.focusOccurrence(subject,[partner,clue,distant],200);
  for(let i=0;i<12;i++){
    rig.update(.03);
    assert.equal(rig.snapshot().extraZoom,before.extraZoom);
  }
  assert.deepEqual(rig.snapshot().target,local.target);
  for(const point of [subject,partner,clue]){
    const p=rig.projectToScreen(point);
    assert.ok(p.visible&&p.x>108&&p.x<456&&p.y>100&&p.y<624,JSON.stringify(p));
  }
  assert.ok(rig.projectToScreen(distant).y>724);
  for(const key of ['distance','pitch','yaw','extraZoom'])assert.equal(rig.snapshot()[key],before[key]);
  rig.focusOccurrence(subject,[],0);
  assert.deepEqual(rig.snapshot().target,subject);
  rig.focusOccurrence(subject,[[.2,.3,0]],0);
  assert.deepEqual(rig.snapshot().target,subject);
});
