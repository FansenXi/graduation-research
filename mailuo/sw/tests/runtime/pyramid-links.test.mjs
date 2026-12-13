import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {PerspectiveCamera,Vector3} from 'three';

const bundle=await build({stdin:{contents:`
  export {pyramidLinkPaths} from './apps/web-react/src/spatial/scene/pyramid-links.ts';
  export {readingLinkSegments,readingTrailSegments,readingRings} from './apps/web-react/src/spatial/scene/reading-links.ts';
  export {readingTargetAt} from './apps/web-react/src/spatial/interaction/reading-targets.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {pyramidLinkPaths,readingLinkSegments,readingTrailSegments,readingRings,readingTargetAt}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

// One book and one person at different depths. A third record projects
// directly onto their chord but has no reading correspondence to either.
function fixture(){
  const width=604,height=680,view={width,height};
  const camera=new PerspectiveCamera(40,width/height,.1,600);
  camera.position.set(2,4,14);
  camera.lookAt(0,0,0);
  camera.setViewOffset(width,height,25,20,width,height);
  camera.updateMatrixWorld();
  const unproject=(x,y,z)=>new Vector3(2*x/width-1,1-2*y/height,z).unproject(camera).toArray();
  const project=position=>{
    const p=new Vector3(...position).project(camera);
    return {x:(1+p.x)*width/2,y:(1-p.y)*height/2};
  };
  const frames=new Map([
    ['person',{position:unproject(230,200,.981),visible:true}],
    ['book',{position:unproject(370,500,.99),visible:true}],
    ['other',{position:unproject(300,350,.986),visible:true}],
  ]);
  const nodes=[...frames.keys()].map(renderId=>({renderId,kind:'record'}));
  const context={scope:'pyramid',layerId:'people',subjectRenderId:'person',
    mappingRenderIds:new Set(['book']),targetRenderIds:new Set(['book'])};
  function path(ctx=context,lastBends){
    const segments=readingLinkSegments(frames,ctx);
    const via=pyramidLinkPaths(segments,nodes,frames,camera,view,readingRings(ctx),lastBends);
    return segments.map(link=>({...link,layerId:ctx.layerId,via:via.get(link)}));
  }
  return {context,frames,nodes,project,unproject,path,camera,view};
}

test('pyramid links avoid unrelated records and keep both original positions under perspective',()=>{
  const {frames,project,path}=fixture(),before=structuredClone(frames);
  const [link]=path();
  assert.equal(link.from,frames.get('person').position);
  assert.equal(link.to,frames.get('book').position);
  assert.ok(link.via?.length);
  const pts=[link.from,...link.via,link.to].map(project);
  for(let i=1;i<pts.length;i++){
    const a=pts[i-1],b=pts[i];
    for(let t=0;t<=1;t+=.025){
      assert.ok(Math.hypot(a.x+t*(b.x-a.x)-300,a.y+t*(b.y-a.y)-350)>=9.99);
    }
  }
  assert.deepEqual(frames,before);
});

test('only the visible bend can be picked, preserving closer relation hits and route identity',()=>{
  const {context,path,project}=fixture(),links=path();
  const via=links[0].via,point=project(via[Math.floor(via.length/2)]);
  assert.equal(readingTargetAt(point,context,links,project),'book');
  assert.equal(readingTargetAt({x:300,y:350},context,links,project),undefined);
  assert.equal(readingTargetAt(point,context,links,project,0),undefined);
  assert.equal(readingTargetAt(point,{...context,subjectRenderId:'other'},links,project),undefined);
  assert.equal(readingTargetAt(point,{...context,mappingRenderIds:new Set()},links,project),undefined);
});

test('traversing the same route upwards keeps its bend and follows the current frame',()=>{
  const {context,path,frames,project}=fixture();
  const reverse={...context,subjectRenderId:'book',mappingRenderIds:new Set(['person']),targetRenderIds:new Set(['person'])};
  const forward=path()[0].via,backward=path(reverse)[0].via.toReversed();
  assert.equal(forward.length,backward.length);
  for(const [i,p] of forward.entries()){
    const a=project(p),b=project(backward[i]);
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<1e-6);
  }
  frames.get('book').position[0]+=2;
  assert.equal(path()[0].via,undefined);
});

test('hidden records and relation hubs cannot force a detour or become a destination',()=>{
  const {frames,nodes,path}=fixture();
  frames.get('other').visible=false;
  assert.equal(path()[0].via,undefined);
  frames.get('other').visible=true;
  nodes[2].kind='aggregate';
  assert.equal(path()[0].via,undefined);
  frames.get('book').visible=false;
  assert.deepEqual(path(),[]);
});

test('subpixel motion does not flip the route across a record while its current side is clear',()=>{
  const {frames,path,project,unproject}=fixture(),bends=new Map();
  let previous;
  for(let i=0;i<=40;i++){
    frames.get('other').position=unproject(296+i*.2,350,.986);
    const via=path(undefined,bends)[0].via;
    const mid=project(via[Math.floor(via.length/2)]);
    if(previous)assert.ok(Math.hypot(previous.x-mid.x,previous.y-mid.y)<=4.01);
    previous=mid;
  }
});

test('a trail and a direct link ending at one display keep separate obstacle routes and pointer corridors',()=>{
  const {context,frames,nodes,project,unproject,camera,view}=fixture();
  frames.set('start',{position:unproject(520,500,.984),visible:true});
  nodes.push({renderId:'start',kind:'record'});
  const ctx={...context,trailRenderIds:['start','book'],previousRenderId:'book'};
  const [direct]=readingLinkSegments(frames,ctx),[past]=readingTrailSegments(frames,ctx);
  const routes=pyramidLinkPaths([direct,past],nodes,frames,camera,view,readingRings(ctx));
  assert.ok(routes.get(direct)?.length,'direct link must detour around the record on its chord');
  assert.equal(routes.get(past),undefined,'older segment has no obstacle');
  const uploaded=[{...direct,via:routes.get(direct),layerId:ctx.layerId}];
  assert.equal(readingTargetAt({x:445,y:500},ctx,uploaded,project),undefined);
  assert.equal(readingTargetAt(project(routes.get(direct)[7]),ctx,uploaded,project),'book');
});
