import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({stdin:{contents:`
  export {CameraRig} from './apps/web-react/src/spatial/interaction/CameraRig.ts';
  export {contentChangeFrame,editingFrame,stackFrame} from './apps/web-react/src/spatial/interaction/stack-frame.ts';
  export {spaceZoomRatio,SPACE_ZOOM_THRESHOLD} from './apps/web-react/src/spatial/interaction/space-zoom.ts';
  export {focusReadingAdapter} from './apps/web-react/src/spatial/reading-layout.ts';
  export {spaceOpacity,readingLinkSegments} from './apps/web-react/src/spatial/scene/reading-links.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {CameraRig,contentChangeFrame,editingFrame,stackFrame,spaceZoomRatio,SPACE_ZOOM_THRESHOLD,focusReadingAdapter,spaceOpacity,readingLinkSegments}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const layers=[3,-2.5,-8,-13.5].map((depth,i)=>({id:String(i),depth}));
const nodes=[3,11,18,20].flatMap((n,i)=>Array.from({length:n},(_,j)=>({
  renderId:i+'-'+j,position:[(j%5)-2,-Math.floor(j/5)*.75,layers[i].depth],layerId:String(i),kind:'record',
})));
const adapter={authoredLayers:true,projection:{nodes,layers,edges:[]}};
const points=nodes.map(node=>node.position);

test('spatial reading reuses the authored scene on every selection, including same-layer and reverse routes',()=>{
  const before=structuredClone(adapter);
  const frames=new Map(nodes.map(node=>[node.renderId,{position:node.position,visible:true}]));
  for(const [source,target] of [['0-1','1-2'],['1-2','2-3'],['2-3','3-0'],['3-1','2-5'],['3-0','2-3']]){
    const context={scope:'space',layerId:source[0],subjectRenderId:source,targetRenderIds:new Set([target])};
    assert.equal(focusReadingAdapter(adapter,context,.86,40),adapter);
    assert.equal(focusReadingAdapter(adapter,context,1.25,40),adapter);
    assert.deepEqual(readingLinkSegments(frames,context),[{
      fromRenderId:source,toRenderId:target,from:frames.get(source).position,to:frames.get(target).position,
    }]);
  }
  assert.deepEqual(adapter,before);
});

test('the live layer, related records and adjacent silhouettes remain distinct with every layer present',()=>{
  const record=(distance,attention)=>spaceOpacity(distance,'record',true,attention,false,false);
  assert.ok(record(0,'subject')>record(2,'route'));
  assert.ok(record(2,'route')>record(0,'local'));
  assert.ok(record(0,'local')>record(0,'context'));
  assert.ok(record(0,'context')>record(1,'context'));
  assert.ok(record(1,'context')>record(2,'context'));
  assert.ok(record(2,'context')>0);
  assert.equal(spaceOpacity(3,'record',true,'context',false,true),1);
  assert.equal(spaceOpacity(0,'record',false,undefined,false,false),1);
});

test('space preserves the exact camera on all visible destinations and reveals a clipped one without fitting again',()=>{
  for(const [width,height] of [[560,710],[970,856]]){
    const rig=new CameraRig({dom:{},width,height,fov:40,near:.1,far:600,
      motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52,panSpeed:1},reducedMotion:true});
    rig.enterReadingView(layers.map(layer=>layer.depth));
    const frame=stackFrame(points,40,height,rig.getVisibleViewport());
    rig.restore({...rig.snapshot(),...frame,fitDistance:frame.distance});
    const saved=rig.snapshot();
    for(const point of points){
      rig.revealOutside(point);rig.update(1/60);
      assert.deepEqual(rig.snapshot(),saved);
    }
    rig.zoomAt(.75,{x:width/2,y:height/2});
    rig.panBy(2*width,0);
    rig.update(1/60);
    const moved=rig.snapshot();
    const destination=points.at(-1);
    assert.ok(rig.projectToScreen(destination).x>width);
    rig.revealOutside(destination);
    rig.update(1/60);
    const screen=rig.projectToScreen(destination);
    assert.ok(screen.x>0&&screen.x<width&&screen.y>0&&screen.y<height);
    for(const key of ['pitch','yaw','distance','fitDistance','zoom'])assert.equal(rig.snapshot()[key],moved[key]);
    rig.restore(saved,0);rig.update(1/60);
    assert.deepEqual(rig.snapshot(),saved);
    rig.dispose();
  }
});

test('short inputs accumulate without triggering travel, reversal and a new selection start fresh',()=>{
  const factor=dy=>Math.exp(Math.max(-320,Math.min(320,dy))*.0016);
  const request=(events,initial=1)=>events.reduce((result,dy)=>spaceZoomRatio(result,factor(dy)),initial);
  const small=request(Array(12).fill(-10));
  assert.ok(small>1&&small<SPACE_ZOOM_THRESHOLD);
  assert.ok(request([-360])>=SPACE_ZOOM_THRESHOLD);
  assert.ok(request([-30,-18,-10,-5,-2])<SPACE_ZOOM_THRESHOLD);
  assert.equal(request([10],small),request([10]));
  assert.ok(request([150,150],small)<=1/SPACE_ZOOM_THRESHOLD);
});

test('opening a crowded editor targets the active plane without moving an authored point',()=>{
  const points=Array.from({length:64},(_,i)=>[i%8,-Math.floor(i/8),-5.5]);
  const original=structuredClone(points);
  const project=scale=>([x,y])=>({x:x*scale,y:y*scale});
  const view={width:564,height:603};
  assert.equal(editingFrame(points,project(54),950,view,-.75),undefined);
  const frame=editingFrame(points,project(12),950,view,-.75);
  assert.equal(frame.pitch,-.75);
  assert.deepEqual(frame.target,[3.5,-3.5,-5.5]);
  assert.ok(frame.distance<950/12&&frame.distance>=5);
  const subject=points[37];
  const focused=editingFrame(points,project(12),950,view,-.75,subject);
  assert.deepEqual(focused.target,subject);
  assert.equal(focused.distance,frame.distance);
  assert.deepEqual(points,original);
});

test('recover the first spread of isolated records without fitting on subsequent edits or user input',()=>{
  const rig=new CameraRig({dom:{},width:878,height:823,fov:40,near:.1,far:600,
    motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52,panSpeed:1},reducedMotion:true});
  const offscreen=[[0,32,0],[0,-32,0]],origin=[0,0,0];
  const action=(previous,points,manual=false)=>contentChangeFrame(previous,points,manual,
    p=>rig.projectToScreen(p),rig.getVisibleViewport());
  assert.equal(action(0,[origin]),undefined);
  assert.deepEqual(action(0,[offscreen[0]]),{reveal:offscreen[0]});
  assert.deepEqual(action(1,offscreen),{fit:true});
  assert.deepEqual(action(0,offscreen),{fit:true});
  assert.deepEqual(action(1,[origin,offscreen[1]]),{fit:true});
  assert.equal(action(1,[origin,offscreen[1]],true),undefined);
  assert.equal(action(2,[origin,...offscreen]),undefined);
  assert.equal(action(2,offscreen),undefined);

  // When both markers move past the edges after a pan, reveal just the
  // closer one, preserving the user's distance, direction and zoom.
  rig.panBy(35,0);rig.update(1/60);
  const saved=rig.snapshot(),point=action(1,offscreen,true).reveal;
  assert.equal(point,offscreen[1]);
  rig.revealOutside(point);rig.update(1/60);
  const {x,y}=rig.projectToScreen(point);
  assert.ok(x>0&&x<878&&y>0&&y<823);
  for(const key of ['distance','pitch','yaw','zoom','fitDistance'])assert.equal(rig.snapshot()[key],saved[key]);
  // Undoing a layer reveal can hide the only visible record. Keep the
  // camera scale even if it was chosen by the editor on entry.
  for(const manual of [true,false]){
    assert.equal(action(3,[],manual),undefined);
    assert.equal(action(3,offscreen,manual),undefined);
    const survivors=[[110,0,0],[90,0,0]];
    assert.deepEqual(action(3,survivors,manual),{reveal:survivors[1]});
  }
  rig.dispose();
});

for(const reducedMotion of [false,true])test('editor reveals a clipped topic title by the missing pixels and retains the working zoom (reduced motion: '+reducedMotion+')',()=>{
  const rig=new CameraRig({dom:{},width:878,height:823,fov:40,near:.1,far:600,
    motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52,panSpeed:1},reducedMotion});
  rig.restore({...rig.snapshot(),target:[0,0,0],distance:5,yaw:0,pitch:0,fitDistance:5},0);
  rig.update(1/60);
  const initial=rig.snapshot(),margin={x:62,y:42};
  const perPixel=rig.worldPerPixel();
  const nearEdge=[(439-10)*perPixel,0,0];
  rig.revealOutside([0,0,0],[],margin);rig.update(1/60);
  assert.deepEqual(rig.snapshot(),initial);
  const before=rig.projectToScreen(nearEdge);
  assert.ok(before.x<878&&before.x>878-margin.x);
  rig.revealOutside(nearEdge,[],margin);rig.update(1/60);
  const after=rig.projectToScreen(nearEdge);
  assert.ok(Math.abs(after.x-(878-margin.x))<.01);
  assert.ok(Math.abs(after.y-before.y)<.01);
  const outside=[-600*perPixel,600*perPixel,0];
  rig.revealOutside(outside,[],margin);rig.update(1/60);
  const corner=rig.projectToScreen(outside);
  assert.ok(Math.abs(corner.x-margin.x)<.01&&Math.abs(corner.y-margin.y)<.01);
  for(const key of ['pitch','yaw','distance','fitDistance','zoom'])assert.equal(rig.snapshot()[key],initial[key]);
  rig.dispose();
});
