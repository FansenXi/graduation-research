import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

// Bundle the real production rig (with `three` and the spatial-engine imports) and drive it exactly like
// SpatialCanvas.handleLocate does for a cross-layer reading route: focusNode(position, {distance, offset, frame}).
const entry=fileURLToPath(new URL('../../apps/web-react/src/spatial/interaction/CameraRig.ts',import.meta.url));
const bundle=await build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {CameraRig}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const MOTION={hoverMs:200,focusMs:460,detailEnterMs:640,detailExitMs:720,layerFadeMs:300,panelMs:200,dampingMs:90,
  wheelZoomSpeed:1,ctrlZoomSpeed:2.6,pinchZoomSpeed:1,panSpeed:1,pitchInitial:0.14,pitchMax:0.5,yawLimit:0.55,
  semanticOverviewScale:0.52,labelThrottleMs:100,hudThrottleMs:100,remapSwitchMargin:1.25,remapMidpointRatio:0.5,
  remapMinIntervalMs:150,dofFocusRange:40,dofBokehScale:1};

// 550x800 is the narrow canvas from the real 968x856 reproduction; 907x781 the wide one.
function makeRig(width=550,height=800){
  return new CameraRig({dom:{},width,height,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});
}
const FIT_60={position:[0,0,0],target:[0,0,0],distance:60,yaw:0,pitch:.14,zoom:1,fitDistance:60,extraZoom:1};

function settle(rig,state){rig.restore({...FIT_60,...state});}
const near=(actual,expected,tolerance,label)=>assert.ok(Math.abs(actual-expected)<=tolerance,
  `${label||'value'}: ${actual} expected ${expected}±${tolerance}`);
const inRect=(point,rect,tolerance=0.5)=>point.x>=rect.x-tolerance&&point.x<=rect.x+rect.width+tolerance
  &&point.y>=rect.y-tolerance&&point.y<=rect.y+rect.height+tolerance;

test('no frame keeps the previous focus behaviour and the exact anchor',()=>{
  const rig=makeRig();
  rig.setTarget([0,0,0]);
  rig.focusNode([0,0,0],{distance:60,offset:{x:50,y:-30},duration:0});
  const projected=rig.projectToScreen([0,0,0]);
  near(projected.x,325,.75,'x');near(projected.y,370,.75,'y');
  assert.equal(rig.getState().distance,60);
});

test('an empty frame array does not change the requested distance',()=>{
  const rig=makeRig();
  rig.setTarget([0,0,0]);
  rig.focusNode([0,0,0],{distance:60,duration:0,frame:[]});
  assert.equal(rig.getState().distance,60);
});

test('direct neighbours already on screen keep the requested distance (never pull back for free)',()=>{
  const rig=makeRig();
  rig.setTarget([0,0,0]);
  // The real adjacent layers are 5.5 world units apart in y; both ends of a line must be readable.
  const frame=[[0,0,5.5],[0,0,-5.5]];
  rig.focusNode([0,0,0],{distance:60,duration:0,frame});
  assert.equal(rig.getState().distance,60,'already-fitting neighbours must not zoom the scene out');
  for(const point of frame){
    const projected=rig.projectToScreen(point);
    assert.ok(inRect(projected,{x:0,y:0,width:550,height:800}),`${JSON.stringify(point)} -> ${JSON.stringify(projected)}`);
    assert.ok(projected.ndcZ>-1&&projected.ndcZ<1,'the neighbour must stay in front of the camera');
  }
});

test('an off-screen direct neighbour pulls back only to the shallowest containing distance',()=>{
  const rig=makeRig();
  settle(rig,{fitDistance:25}); // distance limits 5..87.5, framing budget 2x
  rig.focusNode([0,0,0],{distance:12,duration:0,frame:[[4,0,0]]});
  const state=rig.getState();
  assert.ok(state.distance>12,'the neighbour is off screen at the requested distance and needs a pull back');
  assert.ok(state.distance<=24,'framing must stay inside its legibility budget');
  const neighbour=rig.projectToScreen([4,0,0]);
  assert.ok(inRect(neighbour,{x:0,y:0,width:550,height:800}),`neighbour=${JSON.stringify(neighbour)}`);
  const primary=rig.projectToScreen([0,0,0]);
  near(primary.x,275,.75,'primary x');near(primary.y,400,.75,'primary y');
});

test('framing with a left/bottom view offset keeps the anchor exact and the neighbour on screen',()=>{
  const rig=makeRig();
  rig.setTarget([0,0,0]);
  // 60px left rail and the 88px bottom status bar: the optical axis projects to the visible centre (305,356).
  rig.setViewOffset({x:60,y:0,width:490,height:712},{width:550,height:800});
  const anchor={x:345,y:331};
  const offset={x:anchor.x-305,y:anchor.y-356};
  rig.focusNode([0,0,0],{distance:60,duration:0,offset,frame:[[12,0,0]]});
  const state=rig.getState();
  assert.ok(state.distance>60,'the far right neighbour forces a pull back');
  assert.ok(state.distance<=120,'pull back stays within the budget');
  const primary=rig.projectToScreen([0,0,0]);
  near(primary.x,anchor.x,.75,'primary x');near(primary.y,anchor.y,.75,'primary y');
  const neighbour=rig.projectToScreen([12,0,0]);
  assert.ok(inRect(neighbour,{x:60,y:0,width:490,height:712},1),`neighbour=${JSON.stringify(neighbour)}`);
});

test('an edge anchor is kept while the neighbour is pulled into the visible canvas',()=>{
  const rig=makeRig();
  rig.setTarget([0,0,0]);
  const anchor={x:30,y:400};
  rig.focusNode([0,0,0],{distance:60,duration:0,offset:{x:anchor.x-275,y:anchor.y-400},frame:[[-2,0,0]]});
  const state=rig.getState();
  assert.ok(state.distance>60&&state.distance<=120,`distance=${state.distance}`);
  const primary=rig.projectToScreen([0,0,0]);
  near(primary.x,anchor.x,.75,'primary x');near(primary.y,anchor.y,.75,'primary y');
  const neighbour=rig.projectToScreen([-2,0,0]);
  assert.ok(neighbour.x>=-1&&neighbour.x<=551,`neighbour x=${neighbour.x}`);
});

test('author yaw/pitch are preserved and only the distance is framed',()=>{
  const rig=makeRig();
  settle(rig,{yaw:.3,pitch:.35});
  rig.focusNode([0,0,0],{distance:60,duration:0,offset:{x:40,y:-25},frame:[[12,0,0]]});
  const state=rig.getState();
  near(state.yaw,.3,1e-9,'yaw');near(state.pitch,.35,1e-9,'pitch');
  assert.ok(state.distance>=60&&state.distance<=120);
  const primary=rig.projectToScreen([0,0,0]);
  near(primary.x,315,.75,'primary x');near(primary.y,375,.75,'primary y');
});

test('an unreachable neighbour falls back to the bounded global distance limit',()=>{
  const rig=makeRig();
  rig.setTarget([0,0,0]);
  rig.focusNode([0,0,0],{distance:60,duration:0,frame:[[400,0,0]]});
  const state=rig.getState();
  // fitDistance is 60, so the rig-wide ceiling is 3.5x = 210. The old 2x legibility budget was a false ceiling
  // for real neighbours; the fallback is now the rig's own bound (still finite, still anchored).
  assert.equal(state.distance,210,'the fallback is the bounded global limit, not the old 2x legibility cap');
  assert.ok(state.distance<=rig.getFitDistance()*3.5+1e-9,`distance=${state.distance} stays inside the rig limits`);
  assert.deepEqual(state.target,[0,0,0],'the public target stays on the requested node');
  assert.ok(state.target.every(Number.isFinite),'the public target stays finite');
  const primary=rig.projectToScreen([0,0,0]);
  near(primary.x,275,.75,'primary x');near(primary.y,400,.75,'primary y');
});

test('the reading pose is established on entry and is not frozen by an interrupting gesture',()=>{
  const rig=makeRig();
  near(rig.getState().pitch,.14,1e-9,'editing tilt before preview');
  rig.enterReadingView([3,-2.5,-8,-13.5]);
  const entered=rig.getState().pitch;
  assert.ok(entered<=-0.4&&entered>=-0.5,`entry pitch=${entered} must land in the confirmed reading band at once`);
  // The very next frame: pointer-down / locate interrupts, then the first real wheel (-650) zooms out.
  rig.interrupt();
  near(rig.getState().pitch,entered,1e-9,'interrupt keeps the reading tilt');
  rig.zoomAt(0.85,{x:275,y:400});
  assert.ok(rig.getState().pitch<=-0.4,`first wheel pitch=${rig.getState().pitch}`);
  near(rig.getState().pitch,entered,1e-9,'the wheel must not bring back the editing tilt');
  assert.equal(rig.isAnimating(),false);
  assert.ok(rig.isReadingView());
  // The reader's own (possibly hand-picked) preview tilt must survive later layer changes / re-selections,
  // which call enterReadingView again as a no-op.
  rig.restore({...FIT_60,pitch:-0.62});
  near(rig.getState().pitch,-0.62,1e-9,'restore accepts a preview tilt');
  rig.enterReadingView([3,-2.5,-8,-13.5]);
  near(rig.getState().pitch,-0.62,1e-9,'a later layer change keeps the hand-picked tilt');
});

test('an in-flight locate keeps its pan/distance while the preview tilt is pinned at once',()=>{
  const rig=makeRig();
  rig.focusNode([10,0,0],{distance:40,duration:640});
  assert.ok(rig.isAnimating(),'a locate animation is in flight');
  rig.enterReadingView([3,-2.5,-8,-13.5]);
  const pitch=rig.getState().pitch;
  assert.ok(pitch<=-0.4&&pitch>=-0.5,`entry pitch=${pitch}`);
  for(let step=0;step<60;step+=1)rig.update(1/60);
  assert.ok(!rig.isAnimating());
  near(rig.getState().distance,40,1e-6,'the locate target distance is preserved');
  near(rig.getState().pitch,pitch,1e-9,'the tilt never eases back to the editing angle');
});

test('a deeper neighbour just beyond the old 2x budget is still framed on screen',()=>{
  const rig=makeRig(550,780); // the reported narrow canvas height
  rig.enterReadingView([3,-2.5,-8,-13.5]);
  const pitch=rig.getState().pitch;
  assert.ok(pitch<=-0.4&&pitch>=-0.5,`reading pitch=${pitch}`);
  // 13 world units above the subject at the reported 13.609 distance: it lands off the top (the observed
  // y=-9/-24/-75 family) and the old cap=max(2*base,base+8)=27.218 still left it just above the viewport.
  rig.focusNode([0,0,0],{distance:13.609,duration:0,frame:[[0,0,13]]});
  const state=rig.getState();
  const oldCap=Math.max(13.609*2,13.609+8);
  assert.ok(state.distance>oldCap,`distance=${state.distance} must pass the old ${oldCap} cap`);
  assert.ok(state.distance<=rig.getFitDistance()*3.5+1e-9,`distance=${state.distance} stays inside the rig limits`);
  const point=rig.projectToScreen([0,0,13]);
  assert.ok(inRect(point,{x:0,y:0,width:550,height:780}),`point=${JSON.stringify(point)}`);
  assert.ok(point.ndcZ>-1&&point.ndcZ<1,'the neighbour must stay in front of the camera');
  const primary=rig.projectToScreen([0,0,0]);
  near(primary.x,275,.75,'primary x');near(primary.y,390,.75,'primary y');
});
