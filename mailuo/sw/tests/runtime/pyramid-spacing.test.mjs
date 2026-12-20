import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../dist/project-files/src/index.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';

const bundle=await build({stdin:{contents:`
  export {CameraRig} from './apps/web-react/src/spatial/interaction/CameraRig.ts';
  export {readingStop,pyramidLayout} from './apps/web-react/src/spatial/pyramid.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {CameraRig,readingStop,pyramidLayout}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const viewport={width:564,height:602,canvasHeight:690};
function measure(t,nodes,layers){
  const {width,height,canvasHeight}=viewport;
  const camera=new CameraRig({dom:{},width,height:canvasHeight,fov:40,near:.1,far:600,
    motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52,panSpeed:1},reducedMotion:true});
  t.after(()=>camera.dispose());
  camera.setViewOffset({x:0,y:0,width,height},{width,height:canvasHeight});
  camera.enterReadingView();
  const original=structuredClone(nodes);
  const {planes,positions}=pyramidLayout(nodes,layers,viewport,40);
  assert.deepEqual(nodes,original);
  const groups=planes.map(layer=>nodes.filter(n=>n.kind==='record'&&n.layerId===layer.id));
  let minimum=Infinity;
  const spans=[];
  for(const layer of planes){
    camera.restore({...camera.snapshot(),...readingStop(planes,layer.id)},0);
    for(const records of groups){
      const points=records.map(n=>camera.projectToScreen(positions.get(n.renderId)));
      const xs=points.map(p=>p.x);
      if(layer===planes[0])spans.push(Number((Math.max(...xs)-Math.min(...xs)).toFixed(1)));
      for(const [i,a] of points.entries()){
        assert.ok(a.visible&&a.x>=5&&a.x<=width-5&&a.y>=44&&a.y<=canvasHeight-40);
        for(const b of points.slice(i+1))minimum=Math.min(minimum,Math.hypot(a.x-b.x,a.y-b.y));
      }
    }
  }
  return {minimum,spans};
}

const project=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
const {workspace}=await decodeProject(await readFile(project));
const {views,editor}=await decodeWorkspaceV3(JSON.stringify(workspace));
for(const view of views.filter(v=>v.authoredDisplay?.layers.length>1)){
  test('Newton narrow canvas keeps marker centres apart at every stop in '+view.id,async t=>{
    const prepared=await prepareAuthoredSpatial({view,snapshot:editor.snapshot,schema:editor.schema.toJSON()});
    const {projection}=composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true,useAuthoredLayerSpace:true,
      sessionRevealedLayerIds:new Set(view.authoredDisplay.layers.map(layer=>layer.id))});
    const {minimum,spans}=measure(t,projection.nodes,projection.layers);
    t.diagnostic('minimum '+minimum.toFixed(2)+' px; first spans '+spans.join(', '));
    assert.ok(minimum>=10,'minimum marker spacing '+minimum+' px');
    if(view.id==='view:three-discoveries'){
      // At the entrance the lowest plane now reserves room to expand.
      assert.deepEqual(spans,[169.3,231.5,290.8,365]);
      assert.ok(minimum>=11.99,'leave two extra pixels between markers for an orbit');
    }
  });
}

test('a row of coincident displays keeps individual positions',t=>{
  const layers=[{id:'a'},{id:'b'}];
  const nodes=Array.from({length:18},(_,i)=>({kind:'record',renderId:'r'+i,layerId:i<8?'a':'b',position:[0,0,0]}));
  assert.ok(measure(t,nodes,layers).minimum>=10);
  nodes[0].position=[100,0,0];
  nodes[8].position=[-100,0,0];
  assert.ok(measure(t,nodes,layers).minimum>=10);
  const forward=pyramidLayout(nodes,layers,viewport,40);
  const reversed=pyramidLayout(nodes.slice().reverse(),layers,viewport,40);
  assert.deepEqual(forward.positions,reversed.positions);
});

test('a dense stack reserves an editable aperture per level and lets long rows extend beyond the viewport',t=>{
  const layers=['a','b','c','d'].map(id=>({id}));
  const {width,height,canvasHeight}=viewport;
  const camera=new CameraRig({dom:{},width,height:canvasHeight,fov:40,near:.1,far:600,
    motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52,panSpeed:1},reducedMotion:true});
  t.after(()=>camera.dispose());
  camera.setViewOffset({x:0,y:0,width,height},{width,height:canvasHeight});
  camera.enterReadingView();
  for(const columns of [8,64]){
    const nodes=layers.flatMap(({id})=>Array.from({length:64},(_,i)=>({
      kind:'record',layerId:id,renderId:id+'-'+i,position:[i%columns,-Math.floor(i/columns),0]})));
    const original=structuredClone(nodes);
    const {planes,positions}=pyramidLayout(nodes,layers,viewport,40);
    assert.deepEqual(nodes,original);
    for(const layer of layers){
      camera.restore({...camera.snapshot(),...readingStop(planes,layer.id)},0);
      const projected=nodes.map(n=>({...camera.projectToScreen(positions.get(n.renderId)),layer:n.layerId}));
      const inside=p=>p.visible&&p.x>=0&&p.x<=width&&p.y>=44&&p.y<=canvasHeight-40;
      const active=projected.filter(p=>p.layer===layer.id);
      assert.ok(projected.filter(inside).length<nodes.length);
      assert.ok(active.some(inside));
      assert.equal(active.every(inside),columns===8);
      for(const [i,a] of active.entries())for(const b of active.slice(i+1))
        assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=17.99);
    }
  }
});

test('vertical stacks use available terrace width without reversing the authored sequence',t=>{
  const layers=[{id:'old'},{id:'new'}];
  for(const size of [2,3,6]){
    const nodes=layers.flatMap(({id})=>Array.from({length:size},(_,i)=>({
      kind:'record',renderId:id+i,layerId:id,position:[17,-10*i,0],
    })));
    const {spans,minimum}=measure(t,nodes,layers);
    assert.ok(minimum>=12);
    assert.ok(spans[0]>viewport.width*.2&&spans[1]>spans[0]*1.4,'both terraces should spread, with more room below');
    const {positions}=pyramidLayout(nodes,layers,viewport,40);
    assert.deepEqual(pyramidLayout(nodes.slice().reverse(),layers,viewport,40).positions,positions);
    for(const {id} of layers)for(let i=1;i<size;i++){
      assert.ok(positions.get(id+(i-1))[0]<positions.get(id+i)[0]);
    }
  }
});

test('an outline gets room for branches above a sparse layer without moving when a different title is picked',()=>{
  const levels=[{id:'upper'},{id:'lower'}];
  const make=(layerId,count)=>Array.from({length:count},(_,i)=>({
    kind:'record',layerId,renderId:layerId+i,position:[i%3,-Math.floor(i/3),0]}));
  const upper=make('upper',18),lower=make('lower',3);
  const plain=pyramidLayout([...upper,...lower],levels,viewport,40);
  const records=[...upper.map((n,i)=>({...n,topic:i%3?{parentRenderId:'upper'+(i-i%3),childCount:0}:{childCount:2}})),...lower];
  const input=structuredClone(records);
  const {positions,planes}=pyramidLayout(records,levels,viewport,40);
  assert.deepEqual(records,input);
  const span=points=>Math.max(...points.map(p=>p[0]))-Math.min(...points.map(p=>p[0]));
  assert.ok(span(planes[0].corners)>span(plain.planes[0].corners));
  assert.ok(span(planes[1].corners)>span(planes[0].corners));
  assert.ok(planes[0].topicTitleCapacity>viewport.width);
  assert.equal(planes[1].topicTitleCapacity,undefined);
  for(const index of [1,10,18]){
    const selected=records.map((n,i)=>({...n,state:i===index?'selected':'default',priority:i===index?100:10}));
    assert.deepEqual(pyramidLayout(selected,levels,viewport,40),{positions,planes});
  }
});
