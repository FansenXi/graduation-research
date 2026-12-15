import assert from 'node:assert/strict';
import test from 'node:test';
import {Module} from 'node:module';
import {dirname,resolve} from 'node:path';
import {build} from 'esbuild';
import {PerspectiveCamera,Vector3} from 'three';

const bundle=await build({stdin:{contents:`
  export {authoredHubPosition,createAuthoredHubPositioner} from './packages/view-engine/src/authored-hub-position.ts';
  export {layoutAuthoredDisplays} from './packages/layout-engine/src/index.ts';
`,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false});
const {authoredHubPosition,createAuthoredHubPositioner,layoutAuthoredDisplays}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

function distanceToSegment(point,from,to){
  const dx=to.x-from.x,dy=to.y-from.y;
  const t=Math.max(0,Math.min(1,((point.x-from.x)*dx+(point.y-from.y)*dy)/(dx*dx+dy*dy)));
  return Math.hypot(point.x-from.x-t*dx,point.y-from.y-t*dy);
}

function graph(nodes,memberIds){
  return {nodes:[...nodes.map(node=>({renderId:`record:${node.id}`,kind:'record',nodeDisplayId:node.id,
    entityId:node.entityId,layerId:'layer'})),{renderId:'hub',kind:'aggregate',displayId:'display',relationId:'relation',
    layerId:'layer',memberRenderIds:memberIds.map(id=>`record:${id}`)}],
  edges:memberIds.map((id,index)=>({renderId:`branch:${index}`,displayId:'display',branchId:`role:${index}`,
    relationId:'relation',source:'hub',target:`record:${id}`})),hubs:[],layers:[],warnings:[]};
}
function config(nodes,mode){return {format:'mailuo-authored-display',version:1,
  layers:[{id:'layer',name:'主线',visible:true,mailuoLayoutMode:mode}],nodeDisplays:nodes,relationDisplays:[],transitions:[]};}
const node=(id,parent,position)=>({id,entityId:id,layerId:'layer',...(parent?{mailuoParentDisplayId:parent}:{}),...(position?{position,fixed:true}:{})});

test('manual node positions remain exact while a branch detours around an unrelated topic',async()=>{
  const nodes=[node('parent',null,{x:75,y:0}),node('right','parent',{x:150,y:0}),node('left','parent',{x:-150,y:0})];
  const before=structuredClone(nodes),layout=await layoutAuthoredDisplays('view',config(nodes,'manual'),graph(nodes,['left','right']));
  const parent=layout.nodePositions.get('parent'),hub=layout.positionsByRenderId.get('hub');
  assert.deepEqual(nodes,before);
  for(const item of nodes)assert.deepEqual(layout.nodePositions.get(item.id),item.position);
  assert.equal(distanceToSegment(parent,{x:0,y:0},layout.nodePositions.get('right')),0,'the previous midpoint route crosses the parent');
  for(const id of ['left','right'])assert.ok(distanceToSegment(parent,hub,layout.nodePositions.get(id))>=24);
});

test('automatic left and right topic trees keep their positions while the two branches avoid intermediate topics',async()=>{
  const nodes=[node('root'),node('right','root'),node('left','root'),node('right-leaf','right'),node('left-leaf','left')];
  const layout=await layoutAuthoredDisplays('view',config(nodes,'auto'),graph(nodes,['left-leaf','right-leaf']));
  assert.deepEqual(Object.fromEntries(layout.nodePositions),{root:{x:0,y:0},right:{x:150,y:0},left:{x:-150,y:0},
    'right-leaf':{x:300,y:0},'left-leaf':{x:-300,y:0}});
  const hub=layout.positionsByRenderId.get('hub');
  for(const id of ['root','right','left'])for(const endpoint of ['right-leaf','left-leaf'])
    assert.ok(distanceToSegment(layout.nodePositions.get(id),hub,layout.nodePositions.get(endpoint))>=24,`${id}, ${endpoint}`);
});

test('clear relations retain their existing hub, including a centered topic already avoided by the old layout',()=>{
  const left={x:-150,y:0},right={x:150,y:0},parent={x:0,y:0};
  assert.deepEqual(authoredHubPosition([left,right],[left,right],[]),{x:0,y:0});
  const hub=authoredHubPosition([left,right],[left,right,parent],[]);
  assert.ok(Math.abs(hub.x)<1e-10);assert.equal(Math.abs(hub.y),32);
  assert.ok(distanceToSegment(parent,hub,left)>=24);
});

test('a new hub cannot create a collision on a previously clear branch',()=>{
  const left={x:-150,y:0},right={x:150,y:0},block={x:75,y:0},other={x:-70,y:38};
  const initial={x:0,y:0},hub=authoredHubPosition([left,right],[left,right,block,other],[]);
  assert.ok(distanceToSegment(other,initial,left)>=24);
  assert.ok(distanceToSegment(other,hub,left)>=24);
  assert.ok(distanceToSegment(block,hub,right)>=24);
});

test('the record index follows in-place position changes',()=>{
  const left={x:-150,y:0},right={x:150,y:0},other={x:75,y:100},records=[left,right,other];
  assert.deepEqual(authoredHubPosition([left,right],records,[]),{x:0,y:0});
  other.y=0;
  const moved=authoredHubPosition([left,right],records,[]);
  assert.ok(distanceToSegment(other,moved,right)>=24);
  records.pop();
  assert.deepEqual(authoredHubPosition([left,right],records,[]),{x:0,y:0});
});

test('a dense obstructed graph keeps a bounded search and does not move any record',()=>{
  const left={x:-5000,y:0},right={x:5000,y:0};
  const records=[left,right,...Array.from({length:2000},(_,i)=>({x:600+(i%100)*40,y:Math.floor(i/100)*2}))];
  const before=structuredClone(records),hub=authoredHubPosition([left,right],records,[]);
  assert.deepEqual(hub,{x:0,y:0});
  assert.deepEqual(records,before);
});

test('one layer index is reused for many relations without revisiting every record',()=>{
  let reads=0;
  const records=Array.from({length:2000},(_,i)=>({get x(){reads++;return i*104;},get y(){reads++;return 0;}}));
  const positionHub=createAuthoredHubPositioner(records),initialReads=reads;
  for(let i=0;i<1000;i++){
    const hub=positionHub([{x:i*104,y:0},{x:(i+1)*104,y:0}],[]);
    assert.deepEqual(hub,{x:i*104+52,y:0});
  }
  assert.equal(reads,initialReads);
});

test('large finite coordinates do not stall the spatial index',()=>{
  const origin=2**59,records=Array.from({length:20},(_,i)=>({x:origin+i*1024,y:origin}));
  const hub=authoredHubPosition(records.slice(0,2),records,[]);
  assert.ok(Number.isFinite(hub.x)&&Number.isFinite(hub.y));
});

test('the moved hub drives the same drawn, selected and clickable lines',async()=>{
  const plugin={name:'routing-field-hooks',setup(api){
    api.onResolve({filter:/^(react|@react-three\/fiber)$/},args=>args.importer.endsWith('AuthoredEdgeField.tsx')
      ?{path:args.path,namespace:'routing-field-mock'}:null);
    api.onLoad({filter:/.*/,namespace:'routing-field-mock'},args=>({contents:args.path==='react'
      ?`export const forwardRef=f=>f;export const useMemo=f=>f();export const useRef=value=>({current:value});
        export const useEffect=()=>{};export const useImperativeHandle=(ref,f)=>{ref.current=f()};`
      :`export const useThree=()=>globalThis.__routingFieldContext;`,loader:'js'}));
  }};
  const compiled=await build({stdin:{contents:`export {AuthoredEdgeField} from './apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx';`,
    resolveDir:process.cwd(),loader:'tsx'},plugins:[plugin],bundle:true,platform:'node',format:'cjs',write:false});
  const mod=new Module(resolve('tests/runtime/routing-field-harness.cjs'));
  mod.filename=resolve('tests/runtime/routing-field-harness.cjs');mod.paths=Module._nodeModulePaths(dirname(mod.filename));
  mod._compile(compiled.outputFiles[0].text,mod.filename);
  const camera=new PerspectiveCamera(40,878/826,.1,600);
  camera.position.set(0,0,5);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
  globalThis.__routingFieldContext={camera,size:{width:878,height:826},gl:{getPixelRatio:()=>1,getViewport:v=>v.set(0,0,878,826)}};
  const left={x:-150,y:0},right={x:150,y:0},parent={x:75,y:0};
  const hub=authoredHubPosition([left,right],[left,right,parent],[]);
  const world=p=>[p.x/100,-p.y/100,0];
  const frames=new Map([['hub',world(hub)],['left',world(left)],['right',world(right)],['parent',world(parent)]]
    .map(([id,position])=>[id,{position,opacity:1,visible:true}]));
  const edges=['left','right'].map(id=>({renderId:`edge-${id}`,relationId:'relation',endpointRenderIds:['hub',id]}));
  const styles=new Map(edges.map(edge=>[edge.renderId,{color:'#7799bb',widthPx:2,opacity:1,pattern:'solid',arrow:'none'}]));
  const ref={current:null},object=mod.exports.AuthoredEdgeField({styles,visibleRenderIds:new Set(edges.map(edge=>edge.renderId))},ref).props.object;
  const update=selected=>ref.current.update(edges,frames,selected,undefined,new Set(['left','right','parent']));
  update();
  const lines=ref.current.pickGeometry(),rightLine=lines.find(line=>line.renderId==='edge-right');
  const parentScreen=new Vector3(...world(parent)).project(camera),atParent={x:(parentScreen.x+1)*439,y:(1-parentScreen.y)*413};
  assert.deepEqual(ref.current.pick(atParent,()=>true),[]);
  const middle={x:(rightLine.from.x+rightLine.to.x)/2,y:(rightLine.from.y+rightLine.to.y)/2};
  assert.equal(ref.current.pick(middle,()=>true)[0].renderId,'edge-right');
  const positions=object.geometry.getAttribute('instanceStart').data.array;
  const before=Array.from(positions.slice(0,12));
  update(new Set(edges.map(edge=>edge.renderId)));
  assert.deepEqual(ref.current.pickGeometry(),lines);
  assert.equal(ref.current.pick(middle,()=>true)[0].renderId,'edge-right');
  // Selected highlights repeat the very same world segments uploaded for the ordinary line.
  assert.deepEqual(Array.from(positions.slice(0,6)),before.slice(0,6));
  assert.deepEqual(Array.from(positions.slice(6,12)),before.slice(0,6));
  assert.deepEqual(Array.from(positions.slice(12,18)),before.slice(6,12));
  assert.deepEqual(Array.from(positions.slice(18,24)),before.slice(6,12));
  delete globalThis.__routingFieldContext;
});
