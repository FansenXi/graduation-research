import {OrthographicCamera,Vector3} from 'three';
import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const result=await build({entryPoints:['apps/web-react/src/spatial/scene/topic-curves.ts'],
  bundle:true,platform:'node',format:'esm',write:false});
const {TopicCurves,topicDirections}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

function scene(count){
  const field=new TopicCurves(),frames=new Map(),links=[];
  for(let i=0;i<count;i++){
    links.push({parent:'p'+i,child:'c'+i});
    frames.set('p'+i,{position:[i,0,0],opacity:1});
    frames.set('c'+i,{position:[i,2,0],opacity:1});
  }
  const update=selected=>field.update(links,frames,selected);
  const flush=()=>{for(const attribute of Object.values(field.geometry.attributes))attribute.onUploadCallback();};
  return {field,frames,links,update,flush};
}

test('drag and selection upload independent pending ranges across skipped frames',()=>{
  const {field,frames,update,flush}=scene(4);
  update();
  const {position,color}=field.geometry.attributes;
  flush();
  const initial=[position.version,color.version];
  update();
  assert.deepEqual([position.version,color.version],initial);
  frames.get('c1').position[0]=4;
  update();
  assert.deepEqual(position.updateRanges,[{start:96,count:96}]);
  assert.deepEqual(color.updateRanges,[]);
  frames.get('p3').position[1]=8;
  const selected=new Set(['p2']);
  update(selected);
  assert.deepEqual(position.updateRanges,[{start:96,count:288}]);
  assert.deepEqual(color.updateRanges,[{start:256,count:128}]);
  assert.equal(color.array[259],1);
  flush();
  update(selected);
  assert.deepEqual(position.updateRanges,[]);
  assert.deepEqual(color.updateRanges,[]);
});

test('visibility, reordering and resize preserve the drawn prefix and release replaced attributes',()=>{
  const {field,frames,links,update,flush}=scene(24);
  field.update([],frames);
  assert.equal(field.geometry.drawRange.count,0);
  update();flush();
  const first=field.geometry.attributes.position;
  links.reverse();
  frames.get('p23').opacity=0;
  frames.delete('c22');
  update();
  assert.equal(field.geometry.drawRange.count,32*22);
  assert.equal(first.array[0],21);
  const released=[];
  field.geometry.addEventListener('dispose',()=>released.push(field.geometry.attributes.position));
  links.length=1;
  update();
  assert.deepEqual(released,[first]);
  assert.equal(field.geometry.drawRange.count,0);
  frames.get('p23').opacity=1;
  update();
  assert.equal(field.geometry.drawRange.count,32);
  assert.equal(field.geometry.attributes.position.array[0],23);
  assert.equal(field.geometry.attributes.color.array[3],Math.fround(.78));
});

test('an endpoint change smaller than a Float32 step can move an interior vertex',()=>{
  const {field,frames,update,flush}=scene(1);
  frames.get('p0').position[0]=1;
  frames.get('c0').position[0]=.000013;
  update();flush();
  const {position}=field.geometry.attributes,prior=position.array[21];
  frames.get('p0').position[0]=1+2**-25;
  update();
  assert.equal(position.array[0],1);
  assert.notEqual(position.array[21],prior);
  assert.deepEqual(position.updateRanges,[{start:0,count:96}]);
});

test('hierarchy hints only follow the inspected display and yield to authored links on the same pair',()=>{
  const links=[{parent:'root',child:'middle'},{parent:'middle',child:'leaf'},{parent:'leaf',child:'outside'}];
  const branches=new Map([['hub',[{endpointRenderIds:['hub','middle']},{endpointRenderIds:['hub','root']}]]]);
  assert.deepEqual([...topicDirections(links,'middle',new Set(),branches)],links.slice(0,2));
  assert.deepEqual([...topicDirections(links,'middle',new Set(['hub']),branches)],[links[1]]);
  assert.deepEqual([...topicDirections(links,'root',new Set(['hub']),branches)],[]);
  assert.deepEqual([...topicDirections(links,'other-occurrence',new Set(),branches)],[]);
});

test('a cue follows the child on either side, remains constant in pixels and needs no upload at rest',()=>{
  const {field,frames,links,flush}=scene(1);
  const camera=new OrthographicCamera(-2,2,1,-1,.01,100);
  camera.position.z=4;camera.updateMatrixWorld();
  const view={camera,width:640,height:320,directions:new Set(links)};
  const draw=()=>field.update(links,frames,new Set(['p0']),view);
  const projected=i=>new Vector3().fromBufferAttribute(field.geometry.attributes.position,i).project(camera)
    .multiply(new Vector3(view.width/2,view.height/2,0));
  for(const side of [-1,1]){
    const end=frames.get('c0');end.position=[side,0,0];
    for(const zoom of [1,1.5]){
      camera.zoom=zoom;camera.updateProjectionMatrix();draw();flush();
      assert.equal(field.geometry.drawRange.count,36);
      const tip=projected(33);
      assert.ok(tip.distanceTo(projected(35))<.001&&tip.x*side>60&&tip.x*side<160*zoom);
      for(const i of [32,34])assert.ok(Math.abs((tip.x-projected(i).x)*side-7)<.01);
      assert.ok(Math.abs(projected(32).distanceTo(projected(34))-8)<.01);
      const {position,color}=field.geometry.attributes;
      const versions=[position.version,color.version];
      draw();
      assert.deepEqual([position.version,color.version],versions);
    }
  }
  camera.zoom=.2;camera.updateProjectionMatrix();draw();
  assert.equal(field.geometry.drawRange.count,32);
  camera.zoom=1;camera.updateProjectionMatrix();draw();
  assert.equal(field.geometry.drawRange.count,36);
  field.update(links,frames);
  assert.equal(field.geometry.drawRange.count,32);
  field.geometry.dispose();
});
