import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {Module} from 'node:module';
import {resolve,dirname,basename} from 'node:path';
import {build} from 'esbuild';
import * as THREE from 'three';
import {WebGLAttributes} from '../../node_modules/three/src/renderers/webgl/WebGLAttributes.js';

// Exercise the real field update methods with a small hook harness. The fake
// renderer follows Three's relevant order: skip invisible objects, update
// attributes, then call onAfterRender, even when the instance count is zero.
// It counts application-to-WebGL bytes; it does not measure a GPU or paint.
const files=['NodeField.tsx','AuthoredNodeField.tsx','AuthoredEdgeField.tsx']
  .map(name=>resolve('apps/web-react/src/spatial/scene',name));
const plugin={name:'field-hooks',setup(api){
  // Optional negative control loads only these field implementations from an
  // earlier checkout, while retaining the same harness and dependencies.
  api.onLoad({filter:/(?:NodeField|AuthoredNodeField|AuthoredEdgeField)\.tsx$/},async args=>
    process.env.MAILUO_EMPTY_FIELD_BASELINE_DIR
      ?{contents:await readFile(resolve(process.env.MAILUO_EMPTY_FIELD_BASELINE_DIR,basename(args.path)),'utf8'),
        loader:'tsx',resolveDir:dirname(args.path)}:null);
  api.onResolve({filter:/^(react|@react-three\/fiber)$/},args=>files.includes(args.importer)
    ?{path:args.path,namespace:'field-mock'}:null);
  api.onLoad({filter:/.*/,namespace:'field-mock'},args=>({contents:args.path==='react'
    ?`export const forwardRef=f=>f;export const useCallback=f=>f;export const useMemo=f=>f();
       export const useRef=value=>({current:value});export const useState=value=>[typeof value==='function'?value():value];
       export const useEffect=()=>{};export const useImperativeHandle=(ref,f)=>{ref.current=f()};`
    :`export const useThree=()=>globalThis.__emptyFieldContext;`,loader:'js'}));
}};
const source=`export {NodeField} from './apps/web-react/src/spatial/scene/NodeField.tsx';
export {AuthoredNodeField} from './apps/web-react/src/spatial/scene/AuthoredNodeField.tsx';
export {AuthoredEdgeField} from './apps/web-react/src/spatial/scene/AuthoredEdgeField.tsx';`;
const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'tsx'},plugins:[plugin],
  bundle:true,platform:'node',format:'cjs',write:false,logLevel:'silent'});
const mod=new Module(resolve('tests/runtime/empty-field-harness.cjs'));
mod.filename=resolve('tests/runtime/empty-field-harness.cjs');mod.paths=Module._nodeModulePaths(dirname(mod.filename));
mod._compile(bundle.outputFiles[0].text,mod.filename);
const {NodeField,AuthoredNodeField,AuthoredEdgeField}=mod.exports;

function renderer(){
  let next=0,bound,events=[];
  const gpu=new Map(),programs=new Set();
  const gl={ARRAY_BUFFER:34962,FLOAT:5126,
    createBuffer:()=>({id:++next}),bindBuffer:(_target,value)=>{bound=value;},
    bufferData:(_target,array)=>{gpu.set(bound.id,Buffer.from(new Uint8Array(array.buffer,array.byteOffset,array.byteLength)));
      events.push({type:'data',bytes:array.byteLength});},
    bufferSubData:(_target,offset,array,start,count)=>{
      const source=Buffer.from(array.buffer,array.byteOffset,array.byteLength);
      const from=(start??0)*array.BYTES_PER_ELEMENT,to=count===undefined?source.length:from+count*array.BYTES_PER_ELEMENT;
      source.copy(gpu.get(bound.id),offset,from,to);events.push({type:'sub',bytes:to-from});
    }};
  const attributes=WebGLAttributes(gl);
  return {
    render(object){
      events=[];
      if(!object.visible)return [];
      programs.add(object.material);
      for(const attribute of Object.values(object.geometry.attributes))attributes.update(attribute,gl.ARRAY_BUFFER);
      object.onAfterRender();
      return events;
    },
    contents(attribute){return gpu.get(attributes.get(attribute).buffer.id);},
    get programCount(){return programs.size;},
  };
}
function meshFrom(element){
  const mesh=new THREE.Mesh(element.props.geometry,element.props.material);
  element.props.ref.current=mesh;
  if(element.props.onAfterRender)mesh.onAfterRender=element.props.onAfterRender;
  return mesh;
}
const view={pxPerWorld:1,zoom:1,focusDepth:45};
const adapter={visuals:{nodeTypes:{}},presentation:{}};
const node=(kind,position)=>({renderId:'node',kind,position,visualType:'default',state:'selected',emphasis:0,reviewWeight:1,semanticLevel:0});
const frames=(position)=>new Map([['node',{position,opacity:1,weight:1,emphasis:0,visible:true}]]);
const bytes=attribute=>Buffer.from(attribute.array.buffer,attribute.array.byteOffset,attribute.array.byteLength);
const summary=events=>({calls:events.length,bytes:events.reduce((sum,item)=>sum+item.bytes,0)});
function assertUploaded(gl,object){
  for(const [name,attribute] of Object.entries(object.geometry.attributes))
    assert.ok(gl.contents(attribute).equals(bytes(attribute)),`${name} does not match the uploaded buffer`);
}

function verifyCycles({object,update,attribute,expectedWarmCalls,expectedWarmBytes,expectedChangedCalls,expectedChangedBytes,counts}){
  const gl=renderer(),material=object.material,geometry=object.geometry;
  let disposals=0;material.addEventListener('dispose',()=>disposals++);
  update(false,[0,0,0]);
  assert.equal(object.visible,true,'first empty frame retains the existing program initialization');
  update(true,[2,3,0]);update(false,[0,0,0]);
  assert.equal(object.visible,true,'an unpainted non-empty state must not skip initial material initialization');
  const initial=gl.render(object);
  assert.deepEqual(summary(initial),{calls:expectedWarmCalls,bytes:expectedWarmBytes});
  assert.equal(object.visible,false,'empty objects are skipped after their first render');
  assert.equal(gl.programCount,1);
  update(false,[0,0,0]);const idle=gl.render(object);assert.deepEqual(idle,[]);

  update(true,[1,2,0]);assert.equal(object.visible,true);
  const live=gl.render(object);assert.deepEqual(summary(live),{calls:expectedChangedCalls,bytes:expectedChangedBytes});
  assert.equal(counts()>0,true);
  assertUploaded(gl,object);

  // A newer non-empty update can be pending when the object becomes empty.
  // No buffer is sent while hidden; reappearance uploads the newest data.
  const lastPainted=Buffer.from(gl.contents(attribute()));
  update(true,[4,5,0]);
  update(false,[0,0,0]);assert.equal(counts(),0);assert.equal(object.visible,false);
  const suspended=gl.render(object);assert.deepEqual(suspended,[]);
  assert.ok(gl.contents(attribute()).equals(lastPainted));
  update(true,[8,9,0]);assert.equal(object.visible,true);
  const resumed=gl.render(object);assert.deepEqual(summary(resumed),{calls:expectedChangedCalls,bytes:expectedChangedBytes});
  assertUploaded(gl,object);
  assert.equal(gl.programCount,1,'zero/non-zero transitions retain the same material');
  assert.equal(disposals,0);
  assert.equal(object.material,material);assert.equal(object.geometry,geometry);
  update(false,[0,0,0]);const after=gl.render(object);assert.deepEqual(after,[]);
  return {initial:summary(initial),idle:summary(idle),live:summary(live),
    suspended:summary(suspended),resumed:summary(resumed),after:summary(after)};
}

test('empty structural nodes retain their material and resume after a skipped update',t=>{
  const ref={current:null},element=NodeField({adapter,quality:{}},ref);
  const structural=meshFrom(element.props.children[1]);
  const update=(present,position)=>ref.current.update(present?[node('group',position)]:[],frames(position),{},view);
  const measured=verifyCycles({object:structural,update,attribute:()=>structural.geometry.getAttribute('aOffset'),
    expectedWarmCalls:9,expectedWarmBytes:1104,expectedChangedCalls:1,expectedChangedBytes:12,counts:()=>ref.current.counts().structural});
  t.diagnostic(JSON.stringify(measured));
});

test('empty ordinary records resume after all nodes switch to custom styles',t=>{
  const ref={current:null},element=NodeField({adapter,quality:{}},ref);
  const records=meshFrom(element.props.children[0]);
  const update=(present,position)=>ref.current.update(present?[node('record',position)]:[],frames(position),{},view);
  const measured=verifyCycles({object:records,update,attribute:()=>records.geometry.getAttribute('aOffset'),
    expectedWarmCalls:9,expectedWarmBytes:4256,expectedChangedCalls:1,expectedChangedBytes:12,counts:()=>ref.current.counts().records});
  t.diagnostic(JSON.stringify(measured));
});

test('empty custom-style nodes retain their material and resume after a skipped update',t=>{
  const styles=new Map([['node',{shape:'square',fill:'#4488aa'}]]),ref={current:null};
  const element=AuthoredNodeField({adapter,styles},ref),object=meshFrom(element);
  const update=(present,position)=>ref.current.update(present?[node('record',position)]:[],frames(position),view,new Set());
  const measured=verifyCycles({object,update,attribute:()=>object.geometry.getAttribute('aOffset'),
    expectedWarmCalls:10,expectedWarmBytes:3664,expectedChangedCalls:1,expectedChangedBytes:12,counts:()=>ref.current.counts()});
  t.diagnostic(JSON.stringify(measured));
});

test('custom markers preserve pending positions, sRGB colors, shapes and restored contexts',()=>{
  const nodes=Array.from({length:3},(_,i)=>({...node('record',[i,0,0]),renderId:`node${i}`,state:'default'}));
  const current=new Map(nodes.map(item=>[item.renderId,{position:[...item.position],opacity:1,weight:1,emphasis:0,visible:true}]));
  const styles=new Map(nodes.map(item=>[item.renderId,{shape:'square',fill:'#4488aa',stroke:'#220044'}]));
  const ref={current:null},object=meshFrom(AuthoredNodeField({adapter,styles},ref)),gl=renderer();
  const selected=new Set(),matches=new Set();let focusDepth=45;
  const update=()=>ref.current.update(nodes,current,{...view,focusDepth},selected,matches);
  const attr=name=>object.geometry.getAttribute(name),offset=()=>attr('aOffset');
  update();gl.render(object);assertUploaded(gl,object);
  update();assert.deepEqual(gl.render(object),[]);
  focusDepth=70;update();assert.equal(object.material.uniforms.uFocusDepth.value,70);assert.deepEqual(gl.render(object),[]);

  current.get('node0').position[0]=4;update();current.get('node2').position[0]=5;update();
  for(let i=0;i<100;i++){
    current.get('node0').position[0]=i%2?4:4.5;update();
    assert.equal(offset().updateRanges.length,1);
  }
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:36});assertUploaded(gl,object);
  current.get('node1').position[1]=-0;update();
  assert.equal(Object.is(offset().array[4],-0),true);
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:12});assertUploaded(gl,object);

  const initial=new Map(Object.entries(object.geometry.attributes).map(([name,value])=>[name,Buffer.from(bytes(value))]));
  const style=styles.get('node1');style.shape='diamond';style.fill='#d05c29';style.stroke='#223344';
  current.get('node1').opacity=.4;current.get('node1').weight=.5;update();gl.render(object);assertUploaded(gl,object);
  assert.equal(attr('aShape').getX(1),2);
  assert.equal(attr('aFill').getX(1),Math.fround(0xd0/255));
  assert.equal(attr('aFill').getY(1),Math.fround(0x5c/255));
  assert.equal(attr('aStroke').getZ(1),Math.fround(0x44/255));
  assert.equal(attr('aOpacity').getX(1),Math.fround(.4));
  selected.add('node0');matches.add('node2');update();gl.render(object);assertUploaded(gl,object);
  assert.equal(attr('aFill').getX(0),1);assert.equal(attr('aFill').getX(2),Math.fround(0x6d/255));

  // Several updates can restore original attributes before the next draw.
  selected.clear();matches.clear();update();
  style.shape='square';style.fill='#4488aa';style.stroke='#220044';update();
  current.get('node1').opacity=1;current.get('node1').weight=1;update();gl.render(object);assertUploaded(gl,object);
  for(const [name,value] of Object.entries(object.geometry.attributes))assert.ok(bytes(value).equals(initial.get(name)),name);

  const restored=renderer();update();assert.deepEqual(summary(restored.render(object)),{calls:10,bytes:3664});assertUploaded(restored,object);
  current.get('node2').position[2]=7;update();
  assert.deepEqual(summary(restored.render(object)),{calls:1,bytes:12});assertUploaded(restored,object);
});

test('custom markers grow while preserving their material and current attributes',()=>{
  const nodes=Array.from({length:80},(_,i)=>({...node('record',[i,0,0]),renderId:`node${i}`}));
  const current=new Map(nodes.map(item=>[item.renderId,{position:item.position,opacity:1,weight:1,emphasis:0,visible:true}]));
  const styles=new Map(nodes.map(item=>[item.renderId,{shape:'triangle',fill:'#557799'}]));
  const ref={current:null},object=meshFrom(AuthoredNodeField({adapter,styles},ref)),material=object.material,oldGeometry=object.geometry,gl=renderer();
  ref.current.update(nodes,current,view);assert.notEqual(object.geometry,oldGeometry);assert.equal(object.material,material);
  gl.render(object);assertUploaded(gl,object);assert.equal(ref.current.counts(),80);
  ref.current.update(nodes,current,view);assert.deepEqual(gl.render(object),[]);
});

test('empty authored edges retain their material and resume with current picking geometry',t=>{
  const camera=new THREE.PerspectiveCamera(40,1440/900,.1,600);
  camera.position.set(0,0,20);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
  globalThis.__emptyFieldContext={camera,size:{width:1440,height:900},gl:{getPixelRatio:()=>1,getViewport:v=>v.set(0,0,1440,900)}};
  const edge={renderId:'edge',relationId:'relation',endpointRenderIds:['a','b']};
  const styles=new Map([['edge',{color:'#7799bb',widthPx:2,opacity:1,pattern:'solid',arrow:'none'}]]),ref={current:null};
  const element=AuthoredEdgeField({styles,visibleRenderIds:new Set(['edge'])},ref),object=element.props.object;
  const update=(present,position)=>{
    const current=new Map([['a',{position:[0,0,0],opacity:1,visible:true}],['b',{position,opacity:1,visible:true}]]);
    ref.current.update(present?[edge]:[],current);
    assert.equal(ref.current.pickGeometry().length,present?1:0);
  };
  const measured=verifyCycles({object,update,attribute:()=>object.geometry.getAttribute('instanceStart').data,
    expectedWarmCalls:8,expectedWarmBytes:4256,expectedChangedCalls:1,expectedChangedBytes:24,counts:()=>ref.current.counts()});
  t.diagnostic(JSON.stringify(measured));
});

test('authored lines preserve interleaved updates, linear colors, style, picking and restored contexts',()=>{
  const camera=new THREE.PerspectiveCamera(40,1440/900,.1,600);
  camera.position.set(0,0,20);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
  globalThis.__emptyFieldContext={camera,size:{width:1440,height:900},gl:{getPixelRatio:()=>1,getViewport:v=>v.set(0,0,1440,900)}};
  const edges=Array.from({length:3},(_,i)=>({renderId:`edge${i}`,relationId:`relation${i}`,endpointRenderIds:[`a${i}`,`b${i}`]}));
  const current=new Map(),styles=new Map();
  for(let i=0;i<3;i++){
    current.set(`a${i}`,{position:[-3,i,0],opacity:1,visible:true});
    current.set(`b${i}`,{position:[3,i,0],opacity:1,visible:true});
    styles.set(`edge${i}`,{color:'#7799bb',widthPx:2,opacity:1,pattern:'solid',arrow:'none'});
  }
  const ref={current:null},object=AuthoredEdgeField({styles,visibleRenderIds:new Set(edges.map(edge=>edge.renderId))},ref).props.object;
  const gl=renderer(),update=()=>ref.current.update(edges,current),pos=()=>object.geometry.getAttribute('instanceStart').data;
  const colors=()=>object.geometry.getAttribute('instanceColorStart').data;
  update();gl.render(object);assertUploaded(gl,object);
  assert.equal(pos().updateRanges.length,0);assert.equal(colors().updateRanges.length,0);
  update();assert.deepEqual(gl.render(object),[]);
  const line=ref.current.pickGeometry()[1],middle={x:(line.from.x+line.to.x)/2,y:(line.from.y+line.to.y)/2};
  assert.equal(ref.current.pick(middle,()=>true).some(hit=>hit.renderId==='edge1'),true);

  // Disjoint changes during skipped draws are merged as segment strides.
  current.get('a0').position[0]=-4;update();current.get('a2').position[0]=-5;update();
  for(let i=0;i<100;i++){
    current.get('a0').position[0]=i%2?-4:-4.5;update();
    assert.equal(pos().updateRanges.length,1);
  }
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:72});assertUploaded(gl,object);
  current.get('b1').position[0]=4;update();current.get('b1').position[0]=3;update();
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:24});assertUploaded(gl,object);

  const style=styles.get('edge1');style.color='#d05c29';style.opacity=.45;style.widthPx=3.25;style.pattern='dotted';update();
  assert.deepEqual(summary(gl.render(object)),{calls:4,bytes:36});assertUploaded(gl,object);
  const expected=new THREE.Color(style.color),array=colors().array;
  assert.equal(array[6],Math.fround(expected.r));assert.equal(array[7],Math.fround(expected.g));assert.equal(array[8],Math.fround(expected.b));
  assert.equal(array[9],array[6]);assert.equal(array[10],array[7]);assert.equal(array[11],array[8]);
  assert.equal(object.geometry.getAttribute('instancePattern').getX(1),2);
  assert.equal(ref.current.pickGeometry().length,3);assert.equal(ref.current.pickGeometry()[1].pattern,'dotted');
  style.arrow='both';update();gl.render(object);assertUploaded(gl,object);
  assert.equal(ref.current.stats().segments,7);assert.equal(ref.current.pickGeometry()[1].arrows.length,4);

  // A restored context must allocate complete buffers from the current arrays.
  const restored=renderer();update();
  assert.deepEqual(summary(restored.render(object)),{calls:8,bytes:8352});assertUploaded(restored,object);
  style.color='#203040';update();
  assert.deepEqual(summary(restored.render(object)),{calls:1,bytes:120});assertUploaded(restored,object);
});

test('capacity growth after an empty frame retains the live node material',()=>{
  const ref={current:null},element=NodeField({adapter,quality:{}},ref),object=meshFrom(element.props.children[0]);
  const gl=renderer(),material=object.material,oldGeometry=object.geometry;
  ref.current.update([],new Map(),{},view);gl.render(object);
  const nodes=Array.from({length:80},(_,i)=>({...node('record',[i,2,0]),renderId:`record-${i}`}));
  const positions=new Map(nodes.map(item=>[item.renderId,{position:item.position,opacity:1,weight:1,emphasis:0,visible:true}]));
  ref.current.update(nodes,positions,{},view);
  assert.notEqual(object.geometry,oldGeometry);assert.equal(object.material,material);assert.equal(object.visible,true);
  gl.render(object);assertUploaded(gl,object);
  ref.current.update([],new Map(),{},view);assert.deepEqual(gl.render(object),[]);
  ref.current.update(nodes,positions,{},view);gl.render(object);assertUploaded(gl,object);
  assert.equal(gl.programCount,1);
});

test('node uploads preserve pending changes, exact float values, and restored contexts',()=>{
  const ref={current:null},element=NodeField({adapter,quality:{}},ref),object=meshFrom(element.props.children[0]);
  const nodes=Array.from({length:3},(_,i)=>({...node('record',[i,0,0]),renderId:`node-${i}`,state:'default'}));
  const current=new Map(nodes.map(item=>[item.renderId,{position:[...item.position],opacity:1,weight:1,emphasis:0}]));
  const update=(focusDepth=45)=>ref.current.update(nodes,current,{}, {...view,focusDepth});
  const offset=()=>object.geometry.getAttribute('aOffset');
  const gl=renderer();
  update();gl.render(object);assertUploaded(gl,object);
  for(const attribute of Object.values(object.geometry.attributes))assert.equal(attribute.updateRanges.length,0);

  // Uniforms can change even when no instance attribute needs uploading.
  update(70);assert.equal(object.material.uniforms.uFocusDepth.value,70);
  assert.deepEqual(gl.render(object),[]);
  current.get('node-1').position[0]=1+Number.EPSILON;
  update(70);assert.deepEqual(gl.render(object),[],'values with identical Float32 representation need no upload');

  // Disjoint writes accumulate across skipped frames; restoring a previous
  // value before the next draw must not discard the pending GPU update.
  const before=Buffer.from(gl.contents(offset()));
  current.get('node-0').position[0]=10;update();
  current.get('node-2').position[0]=20;update();
  for(let i=0;i<100;i++){
    current.get('node-0').position[0]=i%2?10:11;update();
    assert.equal(offset().updateRanges.length,1,'pending range storage stays bounded');
  }
  assert.ok(gl.contents(offset()).equals(before));
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:36});assertUploaded(gl,object);
  current.get('node-1').position[0]=8;update();
  current.get('node-1').position[0]=1;update();
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:12});assertUploaded(gl,object);

  current.get('node-1').position[1]=-0;update();
  assert.equal(Object.is(offset().array[4],-0),true);
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:12});assertUploaded(gl,object);
  current.get('node-1').position[1]=0;update();
  assert.equal(Object.is(offset().array[4],0),true);
  assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:12});assertUploaded(gl,object);
  current.get('node-1').position[2]=NaN;update();gl.render(object);assertUploaded(gl,object);
  update();assert.deepEqual(summary(gl.render(object)),{calls:1,bytes:12},'NaN is conservatively treated as changed');
  current.get('node-1').position[2]=0;update();gl.render(object);assertUploaded(gl,object);

  // A new renderer models a restored WebGL context: Three must create all
  // buffers from the current arrays even when the application did not change.
  const restored=renderer();update();
  assert.deepEqual(summary(restored.render(object)),{calls:9,bytes:4256});assertUploaded(restored,object);
  current.get('node-2').position[2]=7;update();
  assert.deepEqual(summary(restored.render(object)),{calls:1,bytes:12});assertUploaded(restored,object);
});

test('node transitions and search changes update their shader attributes',()=>{
  const ref={current:null},element=NodeField({adapter,quality:{}},ref),object=meshFrom(element.props.children[0]);
  const item={...node('record',[2,0,0]),state:'default'},frame={position:[2,0,0],opacity:1,weight:1,emphasis:0};
  const current=new Map([['node',frame]]),matches=new Set(),gl=renderer();
  const update=()=>ref.current.update([item],current,{},view,matches);
  const attr=name=>object.geometry.getAttribute(name);
  update();gl.render(object);assertUploaded(gl,object);
  const initial=new Map(Object.entries(object.geometry.attributes).map(([name,value])=>[name,Buffer.from(bytes(value))]));

  frame.opacity=.4;frame.weight=.5;frame.emphasis=.2;update();
  assert.deepEqual(summary(gl.render(object)),{calls:3,bytes:12});assertUploaded(gl,object);
  assert.equal(attr('aOpacity').getX(0),Math.fround(.4));
  assert.equal(attr('aEmphasis').getX(0),Math.fround(.2));
  item.semanticLevel=2;update();
  assert.deepEqual(summary(gl.render(object)),{calls:2,bytes:8});assertUploaded(gl,object);
  assert.equal(attr('aSemanticLevel').getX(0),2);

  matches.add('node');update();gl.render(object);assertUploaded(gl,object);
  assert.equal(attr('aHighlight').getX(0),1);
  assert.equal(attr('aOpacity').getX(0),1);
  assert.equal(attr('aColor').getX(0),Math.fround(0x6d/255));

  // Restore all inputs before drawing; the last frame and the GPU must both
  // match the original buffers, including the transition-related attributes.
  matches.clear();update();item.semanticLevel=0;update();
  frame.opacity=1;frame.weight=1;frame.emphasis=0;update();
  gl.render(object);assertUploaded(gl,object);
  for(const [name,value] of Object.entries(object.geometry.attributes))assert.ok(bytes(value).equals(initial.get(name)),name);
});
