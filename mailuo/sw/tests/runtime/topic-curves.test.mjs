import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const result=await build({entryPoints:['apps/web-react/src/spatial/scene/topic-curves.ts'],
  bundle:true,platform:'node',format:'esm',write:false});
const {TopicCurves}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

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
