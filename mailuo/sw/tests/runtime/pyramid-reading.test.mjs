import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../dist/project-files/src/index.js';

const bundle=await build({stdin:{contents:`
  export {CameraRig} from './apps/web-react/src/spatial/interaction/CameraRig.ts';
  export {overheadSpread,overheadFocus,OverheadClearance,PREVIEW_TRAVEL} from './apps/web-react/src/spatial/overhead-focus.ts';
  export {rewindLayerTravel,layerTravelFraction,spaceZoomRatio,SPACE_ZOOM_THRESHOLD} from './apps/web-react/src/spatial/interaction/space-zoom.ts';
  export {readingOrbitLimits,readingStop} from './apps/web-react/src/spatial/pyramid.ts';
  export {overheadLanding} from './apps/web-react/src/spatial/overhead.ts';
  export {focusReadingAdapter} from './apps/web-react/src/spatial/reading-layout.ts';
  export {canvasReading,hasReadingStack,planPreviewReading,readingContextOf,nodeDisplayRenderId} from './apps/web-react/src/preview-reading.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {CameraRig,overheadFocus,overheadSpread,OverheadClearance,PREVIEW_TRAVEL,rewindLayerTravel,layerTravelFraction,spaceZoomRatio,SPACE_ZOOM_THRESHOLD,readingOrbitLimits,readingStop,focusReadingAdapter,
  canvasReading,overheadLanding,hasReadingStack,planPreviewReading,readingContextOf,nodeDisplayRenderId}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const record=(id,layerId,x,y)=>({renderId:id,layerId,kind:'record',position:[x,-y,0]});
const adapter=(layers,nodes,edges=[])=>({authoredLayers:true,projection:{nodes,layers,edges}});
const scope={scope:'pyramid',targetRenderIds:new Set()};
const viewport=(width,height)=>({width,height:height-88,canvasHeight:height});
const rigFor=(width,height)=>{
  const camera=new CameraRig({dom:{},width,height,fov:40,near:.1,far:600,
    motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52,panSpeed:1},reducedMotion:true});
  camera.setViewOffset({x:0,y:0,width,height:height-88},{width,height});
  camera.enterReadingView();
  return camera;
};

test('Newton reading progressively widens in the actual camera at all four stops, keeping the toolbar and footer clear',async()=>{
  const uri=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const {workspace,manifest}=await decodeProject(await readFile(uri));
  const config=workspace.views.find(v=>v.id===manifest.defaultViewId).authoredDisplay;
  const {layers,nodeDisplays}=config;
  const source=adapter(layers,nodeDisplays.map(n=>record(n.id,n.layerId,n.position.x,n.position.y)));
  const before=structuredClone(source);
  for(const [width,height] of [[410,530],[564,690],[878,822],[1300,740],[960,690],[1380,822]]){
    const camera=rigFor(width,height);
    const view=viewport(width,height);
    const layout=focusReadingAdapter(source,scope,width/height,40,view);
    assert.deepEqual(layout.readingPlanes.map(p=>p.count),[3,11,18,20]);
    const viewports=[];
    for(const layer of layers){
      const projected=focusReadingAdapter(source,{...scope,layerId:layer.id,
        subjectRenderId:nodeDisplays.find(n=>n.layerId===layer.id).id},width/height,40,view);
      assert.deepEqual(projected.projection.nodes,layout.projection.nodes,'selecting a display must not move any world position');
      camera.restore({...camera.snapshot(),...readingStop(layout.readingPlanes,layer.id)},0);
      let span=0,priorBottom=44;
      for(const band of layers){
        const points=layout.projection.nodes.filter(n=>n.layerId===band.id).map(n=>camera.projectToScreen(n.position));
        const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
        const nextSpan=Math.max(...xs)-Math.min(...xs);
        assert.ok(nextSpan>span);
        assert.ok(Math.min(...ys)>priorBottom+14);
        assert.ok(points.every(p=>p.visible&&p.x>10&&p.x<width-10&&p.y<height-40));
        priorBottom=Math.max(...ys);
        span=nextSpan;
      }
      const top=layout.readingPlanes[0].corners.map(p=>camera.projectToScreen(p));
      const base=layout.readingPlanes.at(-1).corners.map(p=>camera.projectToScreen(p));
      viewports.push({span,upperHeight:top[2].y-top[0].y,baseHeight:base[2].y-base[0].y});
      // Exercise the real gesture and camera clamps, including the original
      // problematic drag and a sustained drag to each orbit limit.
      const limits=readingOrbitLimits(layout.readingPlanes,layer.id,width/height);
      const start=camera.snapshot();
      for(const [dx,dy] of [[130,53],[500,500],[-500,500],[500,-500],[-500,-500]]){
        camera.restore(start);
        camera.orbitBy(dx,dy,limits);
        camera.update(1/60);
        assert.ok(Math.abs(camera.snapshot().yaw)>.1,'keep useful parallax');
        const points=layout.projection.nodes.map(n=>camera.projectToScreen(n.position));
        for(const [i,p] of points.entries()){
          assert.ok(p.visible&&p.x>5&&p.x<width-5&&p.y>44&&p.y<height-40,
            'orbit clipped '+width+' '+layer.id+' '+[dx,dy,p.x,p.y]);
          for(const b of points.slice(i+1))assert.ok(Math.hypot(p.x-b.x,p.y-b.y)>=10,
            'orbit collapsed markers at '+width+' '+layer.id+' '+[dx,dy]);
        }
      }
    }
    const first=viewports[0],last=viewports.at(-1);
    assert.ok(last.upperHeight<first.upperHeight*.6,'upper levels should recede');
    assert.ok(last.baseHeight>first.baseHeight,'keep usable depth on the nearest plane');
    assert.ok(last.span>first.span*1.30,'move into the details');
    assert.ok(last.span>width*.8,'use the space across the canvas');
    for(let i=1;i<viewports.length;i++)assert.ok(viewports[i].span>viewports[i-1].span);
    camera.dispose();
  }
  assert.deepEqual(source,before);
});

test('empty and single-point layers do not create placeholders, merged identities or invalid hub branches',()=>{
  const layers=['one','empty','many'].map(id=>({id}));
  const nodes=[record('a','one',0,0),record('b','many',20,0),record('c','many',20,35),
    {kind:'aggregate',renderId:'hub',layerId:'one',position:[0,0,0]}];
  const edges=['a','b','c'].map(id=>({endpointRenderIds:['hub',id]}));
  const source=adapter(layers,nodes,edges);
  const out=focusReadingAdapter(source,scope,1,40,viewport(640,640));
  assert.deepEqual(out.readingPlanes.map(n=>n.id),['one','many']);
  assert.equal(out.projection.edges,edges);
  const points=out.projection.nodes.map(n=>n.position);
  assert.ok(points.flat().every(Number.isFinite));
  assert.equal(new Set(points.map(p=>p.join(','))).size,4);
  assert.ok(!hasReadingStack({nodeDisplays:[]}));
  assert.ok(!hasReadingStack({nodeDisplays:nodes.slice(1,3)}));
  assert.ok(hasReadingStack({nodeDisplays:nodes.slice(0,3)}));
  assert.equal(focusReadingAdapter(source,undefined,1,40),source);
});

test('only an explicit adjacent route can drive the automatic step, even when empty levels are not drawn',()=>{
  const layers=['a','b','c','d'].map(id=>({id,visible:true}));
  const nodeDisplays=['a','b','b','d'].map((layerId,i)=>({layerId,id:String(i)}));
  const config={layers,nodeDisplays,relationDisplays:[]};
  const route=(i,direction)=>({node:nodeDisplays[i],layer:layers.find(l=>l.id===nodeDisplays[i].layerId),direction,mappingIds:['route'+i]});
  const plan=(id,routes)=>readingContextOf(planPreviewReading({config,viewId:'v',selectedDisplayId:id,routes,scope:'pyramid'}));
  const fromA=plan('0',[route(3,'enter'),route(2,'enter'),route(1,'enter')]);
  assert.equal(fromA.nextRenderId,nodeDisplayRenderId('v','2'));
  assert.equal(fromA.targetRenderIds.size,3);
  const fromB=plan('1',[route(0,'exit'),route(3,'enter')]);
  assert.equal(fromB.nextRenderId,undefined);
  assert.equal(fromB.upRenderId,undefined);
  assert.ok(fromB.targetRenderIds.has(nodeDisplayRenderId('v','0')));
  assert.ok(fromB.targetRenderIds.has(nodeDisplayRenderId('v','3')));
});

test('wheel advances stay between successive stops, with no bounce or dependence on event granularity',()=>{
  const planes=[{id:'one'},{id:'two'},{id:'three'}];
  const camera=rigFor(700,740);
  const a=readingStop(planes,'one'),b=readingStop(planes,'two');
  for(const n of [1,3,22]){
    for(const [start,end,sign] of [[a,b,-1],[b,a,1]]){
      camera.restore({...camera.snapshot(),...start});
      let ratio=1;
      for(let i=1;i<=n;i++){
        const next=spaceZoomRatio(ratio,SPACE_ZOOM_THRESHOLD**(sign/n));
        camera.approachReadingStop(end,layerTravelFraction(ratio,next));
        camera.update(1/60);
        const actual=camera.snapshot();
        for(const k of ['distance','pitch'])assert.ok(Math.abs(actual[k]-(start[k]+(end[k]-start[k])*i/n))<1e-8);
        ratio=next;
      }
    }
  }
  camera.dispose();
});

test('overhead glass exposes one authored destination without changing step order, even on a branch preview',()=>{
  const layers=['upper','middle','base'].map(id=>({id,visible:true}));
  const nodeDisplays=['upper','middle','base','base'].map((layerId,i)=>({layerId,id:String(i)}));
  const config={layers,nodeDisplays,relationDisplays:[]};
  const route=(i,direction)=>({node:nodeDisplays[i],layer:layers.find(l=>l.id===nodeDisplays[i].layerId),direction,mappingIds:['step'+i]});
  const ctx=readingContextOf(planPreviewReading({config,viewId:'v',selectedDisplayId:'1',scope:'overhead',returnDisplayId:'0',
    routes:[route(0,'exit'),route(3,'enter'),route(2,'enter')]}));
  const id=i=>nodeDisplayRenderId('v',String(i));
  assert.equal(ctx.nextRenderId,id(3));
  assert.equal(ctx.upRenderId,id(0));
  const before=structuredClone(ctx);
  const source=planPreviewReading({config,viewId:'v',selectedDisplayId:'0',scope:'overhead',routes:[route(1,'enter')]});
  const landing=canvasReading(ctx,id(2),source);
  assert.equal(landing.layerId,'upper');
  assert.equal(landing.subjectRenderId,id(1));
  assert.equal(landing.nextRenderId,id(1),'finish the selected landing before exposing the next fork');
  assert.equal(landing.mappingRenderIds.size,0);
  assert.equal(landing.targetRenderIds.size,0);
  const unrelated=planPreviewReading({config,viewId:'v',selectedDisplayId:'0',scope:'overhead',routes:[]});
  assert.equal(canvasReading(ctx,undefined,unrelated).nextRenderId,undefined,'an unmapped pick does not invent a step');
  for(const [preview,expected] of [[undefined,3],[id(2),2],['stale',3],[id(0),0]]){
    const canvas=canvasReading(ctx,preview);
    assert.deepEqual([...canvas.targetRenderIds],[id(expected)]);
    assert.deepEqual([...canvas.mappingRenderIds],[id(expected)]);
    assert.equal(canvas.nextRenderId,id(3));
    assert.equal(canvas.upRenderId,id(0));
  }
  assert.deepEqual(ctx,before);
  const end=readingContextOf(planPreviewReading({config,viewId:'v',selectedDisplayId:'3',scope:'overhead',routes:[route(1,'exit')]}));
  assert.equal(canvasReading(end).targetRenderIds.size,0);
  assert.equal(canvasReading(end).upRenderId,undefined);
  const expanded={...ctx,scope:'pyramid'};
  assert.equal(canvasReading(expanded),expanded);
});

test('overhead stops keep wider planes below the reader and the landing clear of the current layer',()=>{
  const layers=['a','b','c','d'].map(id=>({id}));
  const nodes=layers.flatMap(({id})=>[record(id+'1',id,-1,-1),record(id+'2',id,1,1)]);
  const source=adapter(layers,nodes),original=structuredClone(source);
  for(const [width,height] of [[410,530],[1024,694],[1440,826]]){
    const camera=rigFor(width,height);
    const view=viewport(width,height);
    const layout=focusReadingAdapter(source,{...scope,scope:'overhead',layerId:'a'},width/height,40,view);
    const planes=layout.readingPlanes;
    for(const [i,plane] of planes.entries()){
      const here=readingStop(planes,plane.id);
      camera.restore({...camera.snapshot(),...here},0);
      const span=band=>camera.projectToScreen(band.corners[2]).x-camera.projectToScreen(band.corners[3]).x;
      for(let j=i+1;j<planes.length;j++)assert.ok(span(planes[j])>span(planes[j-1]));
      const peers=layout.projection.nodes.filter(n=>n.layerId===plane.id).map(n=>camera.projectToScreen(n.position));
      assert.ok(peers.every(p=>p.x>0&&p.x<width&&p.y>50&&p.y<height-30));
      if(!planes[i+1])continue;
      const next=planes[i+1],there=readingStop(planes,next.id);
      const dest=layout.projection.nodes.find(n=>n.layerId===next.id);
      const landing=depth=>overheadLanding(dest.position,next,depth,here.target[2]-there.target[2]);
      assert.ok(camera.projectToScreen(landing(here.readingDepth)).y>Math.max(...peers.map(p=>p.y))+15);
      assert.deepEqual(landing(there.readingDepth),dest.position);
      assert.ok(there.target[2]+there.distance*Math.cos(there.pitch)<camera.snapshot().position[2]);
    }
  }
  assert.deepEqual(source,original);
});

test('optical focus survives pan, free zoom and reversal, and resets outside reading',()=>{
  const layers=['a','b','c','d'].map(id=>({id}));
  const source=adapter(layers,layers.map(({id})=>record(id,id,0,0)));
  const {readingPlanes}=focusReadingAdapter(source,{...scope,scope:'overhead'},1,40,viewport(760,760));
  const camera=rigFor(760,760);
  const a=readingStop(readingPlanes,'a'),b=readingStop(readingPlanes,'b');
  camera.restore({...camera.snapshot(),...a},0);
  camera.panBy(50,180);camera.update(.1);
  camera.zoomAt(.8,{x:370,y:640});camera.update(.1);
  assert.notEqual(camera.snapshot().target[2],a.target[2]);
  assert.equal(camera.snapshot().readingDepth,a.readingDepth);
  const before=camera.snapshot();
  camera.approachReadingStop(b,layerTravelFraction(1,1.3,.38));camera.update(.1);
  const progress=camera.snapshot().readingDepth;
  assert.ok(progress<a.readingDepth&&progress>b.readingDepth*.4);
  camera.approachReadingStop(a,layerTravelFraction(1.3,.7,.38));camera.update(.1);
  assert.ok(camera.snapshot().readingDepth>progress);
  camera.restore(before,420);
  assert.deepEqual(camera.snapshot(),before,'reduced motion must restore both camera and depth immediately');
  camera.exitReadingView();
  assert.equal(camera.snapshot().readingDepth,undefined);
});

test('the approved exponential separates depth from tint and preserves the near silhouette',()=>{
  for(const [layers,expected] of [[0,0],[.5,.35],[1,.70],[2,1.4666666666666666],[3,3],[4,4]]){
    assert.ok(Math.abs(overheadSpread(layers)-expected)<1e-10);
  }
  assert.ok(overheadSpread(2)<(overheadSpread(1)+overheadSpread(3))/2);
  assert.ok(overheadSpread(1)<1,'near marker must retain its shape below the optical cutoff');
  assert.ok(overheadSpread(100)<=4);
  const far=overheadFocus(3);
  assert.ok(Math.abs(far.glass-.58)<1e-9);
  assert.equal(far.haze,far.glass);
  assert.equal(overheadFocus(5).glass,0);
});

test('one continuous optical handoff in both directions, including the navigation threshold',()=>{
  const stop=overheadFocus(0);
  assert.equal(stop.sharp,1);
  assert.equal(stop.haze,0);
  for(let i=0;i<=1000;i++){
    const travel=i/1000;
    const from=overheadFocus(-travel),to=overheadFocus(1-travel);
    assert.ok(Math.abs(from.sharp+to.sharp-1)<1e-10);
    assert.ok(Math.abs(to.haze/to.glass+to.sharp-1)<1e-10);
    if(travel<=PREVIEW_TRAVEL)assert.equal(to.sharp,0);
  }
  for(const boundary of [-1,-PREVIEW_TRAVEL,0,1-PREVIEW_TRAVEL,1,2,3,4,5]){
    const a=overheadFocus(boundary-1e-7),b=overheadFocus(boundary+1e-7);
    for(const field of ['spread','sharp','haze','glass'])assert.ok(Math.abs(a[field]-b[field])<1e-6,field+' at '+boundary);
  }
  for(let d=0;d<4;d+=.01)assert.ok(overheadSpread(d+.01)>=overheadSpread(d));
});

test('reversing an unfinished dive unwinds its travel even when the top has no parent',()=>{
  const first=rewindLayerTravel(1.44,1.2);
  assert.ok(Math.abs(first.fraction-.5)<1e-10);
  assert.equal(first.ratio,1.2);
  assert.deepEqual(rewindLayerTravel(first.ratio,1.2),{fraction:1,ratio:1});
  assert.equal(rewindLayerTravel(1,.8),undefined);
  assert.equal(rewindLayerTravel(1.2,.9),undefined);
  assert.deepEqual(rewindLayerTravel(.85,.75),{fraction:1,ratio:1});
});

test('a committed dive interrupted by pointer input still resolves into focus',()=>{
  const camera=rigFor(1024,724);
  camera.setReducedMotion(false);
  const a={...camera.snapshot(),target:[0,0,0],readingDepth:0};
  const b={...a,target:[0,0,-2.5],readingDepth:-2.5};
  camera.restore(a,0);
  camera.restore(b,460);
  camera.update(.13);
  const paused=camera.snapshot().readingDepth;
  assert.ok(paused<0&&paused>-2.5);
  camera.interrupt();
  assert.equal(camera.snapshot().readingDepth,paused);
  for(let i=0;i<60;i++)camera.update(.05);
  assert.equal(camera.snapshot().readingDepth,-2.5);
  camera.restore(a,460);camera.update(.1);
  assert.ok(camera.snapshot().readingDepth<0&&camera.snapshot().readingDepth>-2.5);
  camera.setReducedMotion(true);
  assert.equal(camera.snapshot().readingDepth,0);
  camera.dispose();
});

test('overlapping ghosts yield to a nearer layer without moving or masking their own peers',()=>{
  const grid=new OverheadClearance(7);
  grid.add(-1,0,2,1);
  assert.equal(grid.transmission(5,0,3),0);
  assert.equal(grid.transmission(13,0,3),.5);
  assert.equal(grid.transmission(20,0,3),1);
  assert.equal(grid.transmission(-1,0,2),1);
  assert.equal(grid.transmission(-1,0,1),1);
  grid.clear();
  grid.add(-1,0,2,.35);
  assert.equal(grid.transmission(-1,0,3),.65);
  grid.clear();
  assert.equal(grid.transmission(-1,0,3),1);
});
