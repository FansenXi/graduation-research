import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

// Bundle the camera rig (and its `three` / spatial-engine imports) the same way the
// other runtime tests bundle a single web-react module, so this test runs against the
// real production rig rather than a reimplementation.
const bundle=await build({entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/spatial/interaction/CameraRig.ts',import.meta.url))],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {CameraRig}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const MOTION={hoverMs:200,focusMs:460,detailEnterMs:640,detailExitMs:720,layerFadeMs:300,panelMs:200,dampingMs:90,
  wheelZoomSpeed:1,ctrlZoomSpeed:2.6,pinchZoomSpeed:1,panSpeed:1,pitchInitial:0.14,pitchMax:0.5,yawLimit:0.55,
  semanticOverviewScale:0.52,labelThrottleMs:100,hudThrottleMs:100,remapSwitchMargin:1.25,remapMidpointRatio:0.5,
  remapMinIntervalMs:150,dofFocusRange:40,dofBokehScale:1};

// 550x800 matches the first reported reproduction (968x856 window, ~550px canvas).
function makeRig(){return new CameraRig({dom:{},width:550,height:800,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});}

test('revealing a new topic keeps its parent when both fit, otherwise prioritizes the new topic',()=>{
  for(const [oldX,newX] of [[-3,5.5],[-4.9,6]]){
    const rig=makeRig();
    rig.animateTo({target:[0,0,0],distance:20,pitch:0,yaw:0,duration:0});
    const prior=rig.snapshot(),old=[oldX,0,0],added=[newX,0,0];
    const initial=rig.projectToScreen(old);
    assert.ok(initial.x>0&&initial.x<550);
    rig.revealOutside(added,[],{x:30,y:20},[old]);
    rig.update(1/60);
    const result=rig.snapshot(),remaining=rig.projectToScreen(old);
    assert.equal(result.distance,prior.distance);
    assert.equal(result.pitch,prior.pitch);
    assert.ok(result.target[0]>=0);
    assert.ok(rig.projectToScreen(added).x<=520.1);
    if(oldX===-3)assert.ok(remaining.x>=3.9&&remaining.x<550);
    else assert.ok(remaining.x<0,'impossible span must prioritize the new topic');
  }
});

test('a batch reveal keeps the parent and a nearby peer even when a distant peer cannot fit',()=>{
  const rig=makeRig();
  rig.animateTo({target:[0,0,0],distance:20,pitch:0,yaw:0,duration:0});
  const unit=rig.worldPerPixel(),parent=[-100*unit,0,0],peer=[-205*unit,0,0];
  const added=[300*unit,0,0],distant=[-800*unit,0,0];
  rig.revealOutside(added,[],{x:30,y:20},[parent,peer,distant]);
  rig.update(1/60);
  assert.equal(rig.snapshot().distance,20);
  assert.ok(rig.projectToScreen(added).x<=520.1);
  assert.ok(rig.projectToScreen(parent).x>=4);
  assert.ok(rig.projectToScreen(peer).x>=4);
  assert.ok(rig.projectToScreen(distant).x<0);
});

test('instant locate (duration 0) settles exactly on the route target with no in-flight animation',()=>{
  const rig=makeRig();
  rig.animateTo({target:[-4900,0,0],distance:200,duration:0});
  assert.equal(rig.isAnimating(),false,'duration 0 must not start a tween');
  const state=rig.getState();
  assert.deepEqual(state.target,[-4900,0,0]);
  assert.equal(state.distance,200);
  rig.update(.1);
  assert.deepEqual(rig.getState().target,[-4900,0,0],'a settled camera stays put when stepped');
});

test('a 460ms cross-layer locate interrupted by a tail wheel is left mid-flight (the bug this fix removes)',()=>{
  const rig=makeRig();
  // Reading the detail layer (z = -66).
  rig.animateTo({target:[0,0,-66],distance:120,duration:0});
  // Formal cross-layer navigation back to an overview node far away in x.
  rig.animateTo({target:[-4900,0,0],distance:200,duration:460});
  rig.update(.08); // tail wheel arrives 80ms into the 460ms tween
  let state=rig.getState();
  assert.ok(Math.abs(state.target[0]-(-4900))>4000,'camera is still far from the overview node');
  assert.ok(state.target[2]<-50,'camera is still at the detail layer depth');
  // The tail wheel: gestures interrupt() then zoomAt(), exactly like onWheel.
  rig.interrupt();
  rig.zoomAt(1.04,{x:540,y:400});
  for(let i=0;i<8;i++)rig.update(.05);
  state=rig.getState();
  assert.ok(Math.abs(state.target[0]-(-4900))>4000,'camera never reaches the overview node after the tail wheel');
  assert.ok(state.target[2]<-50,'camera settles between the two layers instead of on the overview plane');
});

test('instant cross-layer locate followed by a tail wheel stays on the route target',()=>{
  const rig=makeRig();
  rig.animateTo({target:[0,0,-66],distance:120,duration:0});
  // The fix: the formal navigation uses duration 0, so the tail wheel operates on a settled camera.
  rig.animateTo({target:[-4900,0,0],distance:200,duration:0});
  assert.deepEqual(rig.getState().target,[-4900,0,0]);
  rig.zoomAt(1.04,{x:540,y:400});
  for(let i=0;i<8;i++)rig.update(.05);
  const state=rig.getState();
  assert.ok(Math.abs(state.target[0]-(-4900))<100,'target stays near the overview node');
  assert.ok(Math.abs(state.target[2])<1,'target stays on the overview plane');
});

test('reading landing protects the book and both people without changing the zoom band or tilt',()=>{
  for(const [width,height] of [[564,669],[878,800]]){
    const rig=new CameraRig({dom:{},width,height,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false});
    const primary=[0,0,-16.5],people=[[-.6,0,-11],[.6,0,-11]];
    rig.enterReadingView([0,-5.5,-11,-16.5]);
    rig.animateTo({pitch:-.4,yaw:0,distance:13,duration:0});
    const offset=rig.readingOffset(primary,people,13,{x:0,y:12-height/2});
    rig.focusNode(primary,{distance:13,duration:0,offset});
    assert.equal(rig.getState().distance,13);
    assert.equal(rig.getState().pitch,-.4);
    for(const position of [primary,...people]){
      const point=rig.projectToScreen(position);
      assert.ok(point.x>90&&point.x<width-90);
      assert.ok(point.y>90&&point.y<height-90);
    }
    const centred={x:0,y:0};
    assert.deepEqual(rig.readingOffset(primary,[],13,centred),centred);
    assert.deepEqual(rig.readingOffset(primary,[[200,0,0],[-200,0,0]],13,centred),centred);
  }
});

test('zoom history waits for distance and magnification to settle, including at the near limit',()=>{
  const rig=makeRig();
  assert.ok(rig.isZoomSettled());
  rig.zoomAt(.1);
  assert.equal(rig.isZoomSettled(),false);
  for(let i=0;i<30;i++)rig.update(.05);
  const near=rig.getState();
  assert.ok(rig.isZoomSettled());
  assert.ok(near.extraZoom>1);
  rig.zoomAt(1.1);
  assert.equal(rig.isZoomSettled(),false);
  for(let i=0;i<30;i++)rig.update(.05);
  assert.equal(rig.getState().distance,near.distance);
  assert.ok(rig.isZoomSettled());
  rig.restore(near,0);
  assert.equal(rig.isInputMagnification(),false);
});

test('duplicate viewport measurements leave the camera asleep, changed bounds and offsets wake it once',()=>{
  let frames=0;
  const rig=new CameraRig({dom:{},width:550,height:800,fov:40,near:.1,far:600,motion:MOTION,reducedMotion:false,requestFrame:()=>{frames++;}});
  const initial=frames;
  const viewport={width:550,height:800},visible={x:0,y:0,width:420,height:770};
  const start=rig.viewportRevision;
  rig.resize(550,800);
  assert.equal(frames,initial);
  assert.equal(rig.viewportRevision,start);
  rig.setViewOffset(visible,viewport);
  assert.equal(frames,initial+1);
  const offset=rig.camera.projectionMatrix.clone();
  rig.resize(550,800);
  rig.setViewOffset({...visible},{...viewport});
  assert.equal(frames,initial+1);
  assert.equal(rig.viewportRevision,start+1);
  rig.setViewOffset({...visible,x:40},viewport);
  assert.equal(frames,initial+2);
  assert.ok(!rig.camera.projectionMatrix.equals(offset));
  rig.setViewOffset(null,viewport);
  rig.resize(800,550);
  assert.equal(frames,initial+4);
  assert.equal(rig.viewportRevision,start+4);
  assert.equal(rig.camera.aspect,800/550);
  assert.deepEqual(rig.getVisibleViewport(),{x:0,y:0,width:800,height:550});
  // React Three Fiber can update the camera directly while resizing.
  rig.camera.aspect=1;
  rig.resize(800,550);
  assert.equal(rig.camera.aspect,800/550);
  assert.equal(frames,initial+5);
  rig.setViewOffset(visible,viewport);
  rig.camera.clearViewOffset();
  rig.resize(550,800);
  assert.ok(rig.camera.projectionMatrix.equals(offset));
  assert.equal(frames,initial+7);
});

test('reserving a writing column keeps the observed width, target and zoom throughout a focus gesture',()=>{
  const rig=makeRig(),control=makeRig();
  for(const camera of [rig,control]){
    camera.animateTo({target:[40,20,-30],distance:170,duration:0});
    camera.animateTo({target:[-20,10,-10],distance:90,duration:450});
    camera.update(.07);
  }
  const ratio=550/330;
  rig.resize(330,800);rig.rescaleAperture(ratio);
  for(let n=0;n<12;n++){
    rig.update(.05);control.update(.05);
    const a=rig.getState(),b=control.getState();
    assert.deepEqual(a.target,b.target);
    assert.ok(Math.abs(a.distance*330-b.distance*550)<1e-6);
    assert.ok(Math.abs(a.zoom-b.zoom)<1e-6);
  }
  rig.resize(550,800);rig.rescaleAperture(1/ratio);
  assert.ok(Math.abs(rig.getState().distance-control.getState().distance)<1e-6);
});

test('the first working scale leaves space for the next level on both sides of an untouched view',()=>{
  const rig=makeRig();
  rig.resize(900,600);
  rig.animateTo({target:[0,0,0],distance:5,yaw:0,pitch:0,duration:0});
  rig.frameFirstBranch([0,0,0],[3,0,0],{x:78,y:44});
  const frame=rig.snapshot();
  for(const level of [-2,-1,0,1,2]){
    const marker=rig.projectToScreen([3*level,0,0]);
    assert.ok(marker.x>=77.9&&marker.x<=822.1);
  }
  assert.ok(rig.projectToScreen([3,0,0]).x-450>=156);
  rig.revealOutside([6,0,0],[],{x:78,y:44},[[3,0,0]]);
  assert.deepEqual(rig.snapshot(),frame);
});

test('the first branch sets a symmetric working scale even with a tilted camera',()=>{
  const rig=makeRig();
  rig.animateTo({target:[0,0,0],distance:5,yaw:.2,pitch:.23,duration:0});
  const root=[.2,1,0],child=[2.9,1,0],before=rig.snapshot();
  rig.frameFirstBranch(root,[-2.5,1,0],{x:96,y:66});
  const frame=rig.snapshot();
  assert.equal(frame.pitch,before.pitch);assert.equal(frame.yaw,before.yaw);
  assert.equal(frame.distance,frame.fitDistance);
  assert.ok(frame.distance>before.distance);
  assert.ok(Math.abs(rig.projectToScreen(root).x-275)<.1);
  for(const position of [child,[-2.5,1,0]]){
    const p=rig.projectToScreen(position);
    assert.ok(p.x>=95.9&&p.x<=454.1&&p.y>=66&&p.y<=734);
  }
});

test('use the inside edge for the title when a full title margin would push visible peers outside',()=>{
  for(const [axis,sign,obstructed] of [[0,1,false],[0,-1,false],[1,1,false],[1,-1,false],[0,1,true]]){
    const rig=makeRig();
    rig.restore({...rig.snapshot(),target:[0,0,0],yaw:0,pitch:0,distance:20,fitDistance:20},0);
    const prior=rig.snapshot(),span=axis===0?550:800;
    // The peer is closer than the new topic. Only 43px at its depth can
    // be spent on panning. A third branch was already outside the view.
    const at=(pixels,depth=20)=>{
      const point=[0,0,20-depth];
      point[axis]=sign*pixels*rig.worldPerPixel(depth);
      return point;
    };
    const parent=at(0),peer=at(52-span/2,18),added=at(span/2+16),outside=at(-span);
    const controls=obstructed?[{x:510,y:380,width:40,height:40}]:[];
    rig.revealOutside(added,controls,{x:90,y:90},[parent],
      {markers:[outside,parent,added,peer],peerInset:9,subjectInset:16});
    rig.update(1/60);
    const edge=point=>{
      const {x,y}=rig.projectToScreen(point);
      return Math.min(x,550-x,y,800-y);
    };
    const current=rig.snapshot();
    for(const key of ['distance','fitDistance','yaw','pitch'])assert.equal(current[key],prior[key]);
    assert.ok(edge(added)>15.9,'new marker and ring');
    if(obstructed)assert.ok(rig.projectToScreen(added).x<494,'avoid pan under the toolbar');
    else assert.ok(edge(peer)>8.9,'preserve the other visible marker');
    assert.ok(edge(parent)>8.9);assert.ok(edge(outside)<0);
  }
});

test('an impossible set of peers cannot displace the edited topic or change its scale',()=>{
  const rig=makeRig();
  rig.restore({...rig.snapshot(),target:[0,0,0],yaw:0,pitch:0,distance:20,fitDistance:20},0);
  const unit=rig.worldPerPixel(),added=[460*unit,0,0],peer=[-260*unit,0,0],parent=[0,0,0];
  rig.revealOutside(added,[],{x:85,y:30},[parent],{markers:[peer],subjectInset:16,peerInset:9});
  rig.update(1/60);
  assert.equal(rig.snapshot().distance,20);
  assert.ok(rig.projectToScreen(peer).x<0);
  assert.ok(rig.projectToScreen(parent).x>4);
  assert.ok(Math.abs(rig.projectToScreen(added).x-465)<.01);
});

test('a branch reveal preserves peers in the outer rim on the other axis without zooming out',()=>{
  for(const sign of [-1,1]){
    const rig=makeRig();
    rig.restore({...rig.snapshot(),target:[0,0,0],yaw:0,pitch:0,distance:20,fitDistance:20},0);
    const unit=rig.worldPerPixel(20);
    const added=[280*unit,0,0],peer=[0,sign*398*unit,0],parent=[0,0,0],outside=[0,-sign*410*unit,0];
    rig.revealOutside(added,[],{x:70,y:30},[parent],{markers:[parent,added,peer,outside],subjectInset:16,peerInset:9});
    rig.update(1/60);
    const current=rig.snapshot(),{y}=rig.projectToScreen(peer);
    assert.equal(current.distance,20);
    assert.ok(Math.abs(400-Math.abs(400-y)-9)<.01,'pan just the missing seven pixels');
    assert.ok(Math.abs(rig.projectToScreen(outside).y-400)>400,'do not fit offscreen branches');
    assert.ok(Math.abs(rig.projectToScreen(added).x-480)<.01);
  }
});

test('a horizontal caption margin only expands a width-limited fit, with a bound on narrow screens',()=>{
  const fit=(x,y,horizontalInset)=>{
    const rig=makeRig();
    rig.fitBounds({min:[-x,-y,0],max:[x,y,0],center:[0,0,0],radius:Math.hypot(x,y)},
      {duration:0,padding:1.3,horizontalInset});
    rig.update(1/60);
    return rig.snapshot().fitDistance;
  };
  const normal=fit(5,1);
  assert.equal(fit(5,1,20),normal,'the default margin is already sufficient');
  assert.ok(Math.abs(normal/fit(5,1,75)-(550-2*75)*1.3/550)<1e-6);
  assert.equal(fit(1,10,75),fit(1,10),'a narrow tree constrained by height keeps its zoom');
  assert.ok(Math.abs(fit(5,1,1000)/normal-1.5/1.3)<1e-6,'never spend more than one sixth per edge');
});
