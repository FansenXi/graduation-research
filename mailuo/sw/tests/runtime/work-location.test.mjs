import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';

const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const compiled=await build({entryPoints:['apps/web-react/src/work-location.ts'],bundle:true,platform:'node',format:'cjs',write:false});
const location={workspaceId:'workspace',viewId:'view:layers',recordId:'person:a',displayId:'node:a:people',reading:'focus'};
function fixture(){
  const values=new Map(),module={exports:{}};
  const localStorage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  runInNewContext(compiled.outputFiles[0].text,{module,localStorage,structuredClone});
  const workspace={id:location.workspaceId,viewEditors:structuredClone(input.views).reverse().map(view=>({view}))};
  return {workspace,values,localStorage,...module.exports};
}

test('last place is session-local, even for two copies with the same workspace and record IDs',()=>{
  const {workspace,values,rememberWorkLocation,readWorkLocation}=fixture();
  rememberWorkLocation('first',{...location,title:'不可存档',note:'正文绝不保存在偏好中'});
  assert.deepEqual(JSON.parse([...values.values()][0]),location);
  assert.equal(readWorkLocation('another',workspace),undefined);
  assert.equal(readWorkLocation('first',{...workspace,id:'changed'}),undefined);
  const place=readWorkLocation('first',workspace);
  assert.equal(place.node.id,location.displayId);
  assert.equal(place.node.layerId,'layer:people');
  assert.equal(place.reading,'focus');
});

test('use the current layer of an exact appearance, never a replacement or an alternate copy',()=>{
  const {workspace,rememberWorkLocation,readWorkLocation}=fixture();
  rememberWorkLocation('a',location);
  const config=workspace.viewEditors.find(v=>v.view.id===location.viewId).view.authoredDisplay;
  const node=config.nodeDisplays.find(n=>n.id===location.displayId);
  node.layerId='layer:letters';
  assert.equal(readWorkLocation('a',workspace).node.layerId,'layer:letters');
  node.layerId='missing';
  assert.equal(readWorkLocation('a',workspace),undefined);
  node.layerId='layer:people';node.entityId='person:b';
  assert.equal(readWorkLocation('a',workspace),undefined);
  config.nodeDisplays=config.nodeDisplays.filter(n=>n.id!==location.displayId);
  assert.equal(readWorkLocation('a',workspace),undefined);
});

test('invalid or unavailable local preferences do not prevent opening or editing',()=>{
  const {workspace,values,localStorage,rememberWorkLocation,readWorkLocation}=fixture();
  rememberWorkLocation('a',{...location,reading:'invalid'});
  assert.equal(readWorkLocation('a',workspace),undefined);
  values.set([...values.keys()][0],'{');
  assert.equal(readWorkLocation('a',workspace),undefined);
  localStorage.getItem=localStorage.setItem=()=>{throw Error('storage disabled');};
  assert.equal(readWorkLocation('a',workspace),undefined);
  assert.doesNotThrow(()=>rememberWorkLocation('a',location));
});

test('camera is scoped to the session, view and reading mode and invalid cameras are ignored',()=>{
  const {workspace,values,rememberWorkLocation,rememberWorkCamera,readWorkLocation}=fixture();
  const camera={position:[1,2,12],target:[1,2,0],distance:12,yaw:0,pitch:0,zoom:.7,fitDistance:16,extraZoom:1,readingDepth:-2};
  rememberWorkLocation('a',location);
  rememberWorkCamera('a','workspace','view:layers','focus',camera);
  assert.deepEqual(JSON.parse(JSON.stringify(readWorkLocation('a',workspace).camera)),camera);
  rememberWorkLocation('a',{...location,displayId:'node:a:people'});
  assert.deepEqual(JSON.parse(JSON.stringify(readWorkLocation('a',workspace).camera)),camera);
  rememberWorkCamera('b','workspace','other','focus',{...camera,distance:4});
  assert.equal(readWorkLocation('a',workspace).camera.distance,12);
  const value=JSON.parse([...values.values()][0]);value.camera.distance=-1;
  values.set([...values.keys()][0],JSON.stringify(value));
  assert.equal(readWorkLocation('a',workspace).camera,undefined);
  rememberWorkLocation('a',{...location,reading:undefined});
  assert.equal(readWorkLocation('a',workspace).camera,undefined);
});

test('a view with no previously selected topic can still remember its camera',()=>{
  const {workspace,values,rememberWorkCamera,readWorkLocation}=fixture();
  const camera={position:[0,0,10],target:[0,0,0],distance:10,yaw:0,pitch:0,zoom:.52,fitDistance:10};
  rememberWorkCamera('empty-selection','workspace','view:layers',undefined,camera);
  const result=readWorkLocation('empty-selection',workspace);
  assert.equal(result.viewId,'view:layers');assert.equal(result.node,undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(result.camera)),camera);
  values.set('mailuo.work-location.v1:empty-selection','{');
  rememberWorkCamera('empty-selection','workspace','view:layers',undefined,camera);
  assert.equal(readWorkLocation('empty-selection',workspace).camera.distance,10);
});

test('reading layer and open docks survive a view-only camera save',()=>{
  const {workspace,rememberWorkCamera,readWorkLocation}=fixture();
  const camera={position:[0,0,10],target:[0,0,0],distance:10,yaw:0,pitch:0,zoom:.52,fitDistance:10,readingDepth:-3};
  const state={layerId:'layer:people',hierarchy:true,details:false};
  rememberWorkCamera('read','workspace','view:layers','pyramid',camera,state);
  const result=readWorkLocation('read',workspace);
  assert.deepEqual(JSON.parse(JSON.stringify(result.readingState)),state);
  assert.equal(result.node,undefined);assert.equal(result.camera.readingDepth,-3);
  rememberWorkCamera('other','workspace','view:layers','pyramid',camera,{...state,layerId:'missing'});
  assert.equal(readWorkLocation('other',workspace).readingState,undefined);
});
