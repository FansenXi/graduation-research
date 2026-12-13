import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({stdin:{contents:`
  export {readingTargetAt} from './apps/web-react/src/spatial/interaction/reading-targets.ts';
  export {CameraRig} from './apps/web-react/src/spatial/interaction/CameraRig.ts';
  export {stackFrame} from './apps/web-react/src/spatial/interaction/stack-frame.ts';
  export {screenToLayer3D} from './apps/web-react/src/canvas-node-coordinates.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {readingTargetAt,CameraRig,stackFrame,screenToLayer3D}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const context={layerId:'events',subjectRenderId:'event',mappingRenderIds:new Set(['halley','newton']),
  targetRenderIds:new Set(['halley','newton','related'])};
const link=(id,end)=>({from:[0,0,0],to:end,layerId:'events',fromRenderId:'event',toRenderId:id});
const routes=[link('halley',[10,10,0]),link('newton',[11,10,0])];
const project=([x,y])=>({x:20+10*x,y:50+10*y});

test('the nearest painted reading link wins inside its CSS-pixel corridor, including gaps',()=>{
  assert.equal(readingTargetAt({x:70,y:100},context,routes,project),'halley');
  assert.equal(readingTargetAt({x:75,y:100},context,routes,project),'newton');
  assert.equal(readingTargetAt({x:50,y:100},context,routes,project),undefined);
  assert.equal(readingTargetAt({x:161,y:191},context,routes,project),undefined);
  assert.equal(readingTargetAt({x:70,y:100},context,routes,()=>undefined),undefined);
  assert.equal(readingTargetAt({x:70,y:100},context,routes,()=>({x:70,y:100})),undefined);
});

test('only current explicit author mappings are interactive, never local relations or stale frames',()=>{
  const hit=ctx=>readingTargetAt({x:70,y:100},ctx,routes,project);
  for(const ctx of [undefined,{...context,subjectRenderId:undefined},{...context,subjectRenderId:'changed'},
    {...context,layerId:'people'},{...context,mappingRenderIds:undefined},{...context,targetRenderIds:new Set()}])
    assert.equal(hit(ctx),undefined);
  assert.equal(readingTargetAt({x:70,y:100},context,[link('related',[10,10,0])],project),undefined);
});

test('a genuine relation crossing a reading link keeps its hit when as close or closer',()=>{
  assert.equal(readingTargetAt({x:70,y:100},context,routes,project,0),undefined);
  assert.equal(readingTargetAt({x:70,y:103},context,routes,project,1),undefined);
  assert.equal(readingTargetAt({x:70,y:103},context,routes,project,9),'halley');
});

test('four edit planes follow reading order, fit the visible area and retain the exact drag inverse',()=>{
  const layers=[3,-2.5,-8,-13.5];
  const points=layers.flatMap((z,i)=>[[-2.7,i?-2.6:0,z],[2.7,i?.6:0,z],[.2,0,z]]);
  const before=structuredClone(points);
  for(const [width,height] of [[560,710],[970,856]]){
    const rect={left:100,top:50,width,height};
    const rig=new CameraRig({dom:{},width,height,fov:40,near:.1,far:600,
      motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52},reducedMotion:true});
    rig.setAuthoredStack(true);
    const region={x:43,y:0,width:width-43,height:height-74};
    rig.setViewOffset(region,{width,height});
    const frame=stackFrame(points,40,height,region);
    rig.restore({...rig.snapshot(),...frame,fitDistance:frame.distance});
    const projected=points.map(p=>rig.projectToScreen(p));
    assert.ok(!rig.isReadingView());
    for(const [i,p] of projected.entries()){
      assert.ok(p.x>=region.x&&p.x<=width&&p.y>=0&&p.y<=region.height);
      const [x,y,z]=points[i];
      const restored=screenToLayer3D({client:{x:p.x+rect.left,y:p.y+rect.top},rect,camera:rig.camera,
        layer:{depth:z,origin:{x:.5,y:.25},unitScale:.01}});
      assert.ok(Math.abs(restored.x-(x-.5)*100)<1e-6);
      assert.ok(Math.abs(restored.y-(.25-y)*100)<1e-6);
    }
    for(let i=1;i<layers.length;i++){
      const band=z=>projected.filter((_,j)=>points[j][2]===z).map(p=>p.y);
      assert.ok(Math.min(...band(layers[i]))-Math.max(...band(layers[i-1]))>=23.99);
    }
    rig.dispose();
  }
  assert.deepEqual(points,before);
  assert.equal(stackFrame(points.slice(0,3),40,700,{width:560,height:700}),undefined);
});
