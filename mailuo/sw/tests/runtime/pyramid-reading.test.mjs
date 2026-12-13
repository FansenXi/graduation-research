import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../dist/project-files/src/index.js';

const bundle=await build({stdin:{contents:`
  export {CameraRig} from './apps/web-react/src/spatial/interaction/CameraRig.ts';
  export {layerTravelFraction,spaceZoomRatio,SPACE_ZOOM_THRESHOLD} from './apps/web-react/src/spatial/interaction/space-zoom.ts';
  export {readingOrbitLimits,readingStop} from './apps/web-react/src/spatial/pyramid.ts';
  export {focusReadingAdapter} from './apps/web-react/src/spatial/reading-layout.ts';
  export {hasReadingStack,planPreviewReading,readingContextOf,nodeDisplayRenderId} from './apps/web-react/src/preview-reading.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {CameraRig,layerTravelFraction,spaceZoomRatio,SPACE_ZOOM_THRESHOLD,readingOrbitLimits,readingStop,focusReadingAdapter,
  hasReadingStack,planPreviewReading,readingContextOf,nodeDisplayRenderId}=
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
  assert.equal(fromB.upRenderId,nodeDisplayRenderId('v','0'));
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
