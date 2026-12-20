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
  return {workspace,values,localStorage,...module.exports,
    readWorkLocation:(session,data,hasRecord=id=>input.records.some(r=>r.id===id))=>
      module.exports.readWorkLocation(session,data,hasRecord)};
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

test('the reading pane restores only an open line with the same display and relation',()=>{
  const {workspace,values,rememberWorkLocation,readWorkLocation}=fixture();
  const line={id:'display:letter:letters',relationId:'relation:letter'};
  const state={details:true,hierarchy:true,dockTab:'topics',line};
  const open=(changes={})=>{
    rememberWorkLocation('read',{...location,reading:'all',readingState:{...state,...changes}});
    return readWorkLocation('read',workspace);
  };
  const result=open({line:{...line,notes:'正文不留在偏好里'},query:'搜索词'});
  assert.equal(result.line.id,line.id);
  assert.equal(result.readingState.dockTab,'topics');
  assert.doesNotMatch([...values.values()][0],/正文|搜索词/);
  assert.equal(readWorkLocation('another',workspace),undefined);
  assert.equal(open({details:false}).line,undefined);
  for(const bad of [{...line,id:'missing'},{...line,relationId:'rebound'},{id:line.id}]){
    const place=open({line:bad,dockTab:'removed'});
    assert.equal(place.line,undefined);assert.equal(place.readingState.dockTab,undefined);
    assert.equal(place.node.id,location.displayId);
  }
});

test('views without a selected record keep their place in the trail, incomplete selections do not',()=>{
  const {workspace,rememberWorkLocation,readWorkLocation}=fixture();
  const overview={viewId:location.viewId,recordId:'',layerId:'layer:people',scope:'all',
    hierarchy:false,details:false,expanded:false,kind:'lookup',
    camera:{position:[0,0,10],target:[0,0,0],distance:10,yaw:0,pitch:0,zoom:.52,fitDistance:10}};
  const trail=middle=>{
    rememberWorkLocation('read',{...location,readingResume:{visits:[overview,middle,overview]}});
    return readWorkLocation('read',workspace).readingResume.visits;
  };
  assert.equal(trail(overview).length,3);
  for(const changes of [{displayId:location.displayId},{recordId:location.recordId},{layerId:'absent'},{kind:'inspect'}]){
    assert.equal(trail({...overview,...changes}).length,1);
  }
});

test('reading focus and bounded return frames are scoped and validated against exact appearances',()=>{
  const {workspace,rememberWorkLocation,readWorkLocation,values}=fixture();
  const camera={position:[0,0,10],target:[0,0,0],distance:10,yaw:0,pitch:0,zoom:.52,fitDistance:10};
  const frame={viewId:'view:layers',displayId:'node:a:people',recordId:'person:a',layerId:'layer:people',
    scope:'focus',hierarchy:false,details:true,expanded:false,camera,kind:'inspect',
    focus:{displayId:'node:a:people',recordId:'person:a'},dockTab:'search'};
  const focus={displayId:'node:a:people',recordId:'person:a'};
  rememberWorkLocation('read',{...location,readingResume:{focus,visits:Array(40).fill(frame)}});
  let saved=readWorkLocation('read',workspace);
  assert.equal(saved.readingResume.visits.length,24);assert.equal(saved.readingResume.focus.displayId,focus.displayId);
  assert.equal(saved.readingResume.visits[0].focus.displayId,focus.displayId);assert.equal(saved.readingResume.visits[0].dockTab,'search');
  assert.equal(readWorkLocation('other',workspace),undefined);
  assert.equal(readWorkLocation('read',{...workspace,id:'other'}),undefined);
  const raw=JSON.parse(values.get('mailuo.work-location.v1:read'));
  raw.readingResume.focus.recordId='person:b';raw.readingResume.visits[22].displayId='missing';
  values.set('mailuo.work-location.v1:read',JSON.stringify(raw));
  saved=readWorkLocation('read',workspace);
  assert.equal(saved.readingResume.focus,undefined);assert.equal(saved.readingResume.visits.length,1);
  raw.readingResume.visits=[frame,{viewId:'broken'},frame];
  values.set('mailuo.work-location.v1:read',JSON.stringify(raw));
  assert.equal(readWorkLocation('read',workspace).readingResume.visits.length,1);
  values.set('mailuo.work-location.v1:read',' '.repeat(65537));assert.equal(readWorkLocation('read',workspace),undefined);
});

test('short and long reading trails retain their ordered return frames without mutating the session trail',()=>{
  const {values,rememberWorkLocation}=fixture();
  const camera={position:[0,0,10],target:[0,0,0],distance:10,yaw:0,pitch:0,zoom:.52,fitDistance:10};
  const frame={viewId:'view:layers',displayId:'node:a:people',recordId:'person:a',layerId:'layer:people',
    scope:'focus',hierarchy:false,details:true,expanded:false,camera,kind:'inspect'};
  for(const length of [0,3,24,40]){
    const trail=Array.from({length},(_,i)=>({...frame,focus:{displayId:`display:${i}`,recordId:'person:a'}}));
    const before=structuredClone(trail);
    rememberWorkLocation('ordered',{...location,readingResume:{visits:trail}});
    const saved=JSON.parse(values.get('mailuo.work-location.v1:ordered')).readingResume.visits;
    assert.deepEqual(saved.map(v=>v.focus.displayId),trail.slice(-24).map(v=>v.focus.displayId));
    assert.deepEqual(trail,before);
  }
});

test('unavailable preference storage and malformed reading frames degrade safely',()=>{
  const {workspace,localStorage,values,rememberWorkLocation,readWorkLocation}=fixture();
  const malformed={...location,readingResume:{focus:{displayId:'node:a:people',recordId:'person:a'},visits:[null,{kind:'route'}]}};
  values.set('mailuo.work-location.v1:read',JSON.stringify(malformed));
  assert.equal(readWorkLocation('read',workspace).readingResume.visits.length,0);
  localStorage.getItem=localStorage.setItem=()=>{throw Error('denied');};
  assert.equal(readWorkLocation('read',workspace),undefined);
  assert.doesNotThrow(()=>rememberWorkLocation('read',malformed));
});

test('serialized reading preference has a fixed size bound',()=>{
  const {values,rememberWorkLocation}=fixture();
  const camera={position:[0,0,10],target:[0,0,0],distance:10,yaw:0,pitch:0,zoom:.52,fitDistance:10};
  const id='x'.repeat(512),frame={viewId:id,displayId:id,recordId:id,layerId:id,scope:'focus',hierarchy:true,
    details:true,expanded:true,camera,kind:'route',direction:'enter',landingDisplayId:id,focus:{displayId:id,recordId:id}};
  rememberWorkLocation('large',{...location,readingResume:{visits:Array(200).fill(frame)}});
  const raw=values.get('mailuo.work-location.v1:large');assert.ok(raw.length<=65536);assert.ok(JSON.parse(raw).readingResume.visits.length<=24);
});

test('resuming across a deleted record keeps only the valid suffix and does not copy records',()=>{
  const {workspace,readWorkLocation,rememberWorkLocation,rememberWorkCamera,localStorage}=fixture();
  const camera={position:[0,0,10],target:[0,0,0],distance:10,yaw:0,pitch:0,zoom:1,fitDistance:10};
  const frame={viewId:location.viewId,recordId:'person:a',displayId:'node:a:people',layerId:'layer:people',
    scope:'focus',hierarchy:false,details:true,expanded:false,camera,kind:'inspect'};
  const deleted={recordId:'person:b',displayId:'node:b:people'};
  const trail=[frame,{...frame,...deleted},...Array(20).fill({...frame,focus:deleted})];
  rememberWorkLocation('reader',{...location,readingResume:{visits:trail,focus:deleted}});
  const read=localStorage.getItem;
  let reads=0;
  localStorage.getItem=k=>{reads++;return read(k);};
  rememberWorkCamera('reader',workspace.id,location.viewId,'focus',camera);
  assert.equal(reads,1);
  let views=0;
  const view=workspace.viewEditors.find(v=>v.view.id===location.viewId).view;
  const selected={...workspace,viewEditors:[{get view(){views++;return view;}}]};
  const saved=readWorkLocation('reader',selected,id=>id!=='person:b');
  assert.equal(saved.readingResume.focus,undefined);
  assert.equal(saved.readingResume.visits.length,20);
  assert.ok(saved.readingResume.visits.every(v=>!v.focus&&v.location));
  assert.ok(views<=2,'same view was read '+views+' times');
  assert.equal(readWorkLocation('reader',selected,()=>false),undefined);
});

test('the second side of a comparison is a concrete display in the same view and session',()=>{
  const {workspace,rememberWorkLocation,readWorkLocation,values}=fixture();
  const comparison={recordId:'person:b',displayId:'node:b:letters',scrollTop:672,
    open:['direct','primary'],evidence:['person:b'],locations:[],anchor:{recordId:'person:b',offset:-12.5}};
  const saved={...location,readingState:{details:true,hierarchy:false},
    readingResume:{visits:[],comparison:{...comparison,note:'不存正文'}}};
  rememberWorkLocation('compare',saved);
  assert.ok(!values.get('mailuo.work-location.v1:compare').includes('不存正文'));
  const place=()=>readWorkLocation('compare',workspace);
  assert.deepEqual(JSON.parse(JSON.stringify(place().readingResume.comparison)),comparison);
  assert.equal(readWorkLocation('other',workspace),undefined);
  assert.equal(readWorkLocation('compare',workspace,id=>id!=='person:b').readingResume.comparison,undefined);
  const view=workspace.viewEditors.find(editor=>editor.view.id===location.viewId).view;
  const nodes=view.authoredDisplay.nodeDisplays;
  assert.ok(nodes.some(n=>n.entityId==='person:b'&&n.id!==comparison.displayId));
  const peer=nodes.find(n=>n.id===comparison.displayId);
  peer.entityId='person:a';
  assert.equal(place().node.id,location.displayId);
  assert.equal(place().readingResume.comparison,undefined);
  peer.entityId='person:b';
  rememberWorkLocation('compare',{...saved,readingState:{details:false,hierarchy:false}});
  assert.equal(place().readingResume.comparison,undefined);
  rememberWorkLocation('compare',{...saved,readingResume:{visits:[]}});
  assert.equal(place().readingResume.comparison,undefined);
});

test('ignore invalid comparison state while retaining the valid primary location',()=>{
  const {workspace,rememberWorkLocation,readWorkLocation}=fixture();
  const base={recordId:'person:b',displayId:'node:b:people',scrollTop:0,open:[],locations:[],evidence:[]};
  function write(comparison){
    rememberWorkLocation('bad',{...location,readingState:{details:true,hierarchy:false},
      readingResume:{visits:[],comparison}});
    const place=readWorkLocation('bad',workspace);
    assert.equal(place.node.id,location.displayId);
    return place.readingResume.comparison;
  }
  for(const input of [null,{},location,{...base,open:null},{...base,recordId:'person:a'},
    {...base,displayId:'x'.repeat(513)},{...base,displayId:'removed'}])
    assert.equal(write(input),undefined);
  const value=write({...base,open:['primary','unknown','primary'],evidence:Array(75).fill('one'),
    locations:[42,'person:b',{}],scrollTop:Infinity,anchor:{recordId:'person:b',offset:-1e15}});
  assert.equal(value.evidence.length,32);assert.equal(value.scrollTop,0);
  assert.equal(value.anchor,undefined);assert.deepEqual(Array.from(value.locations),['person:b']);
  assert.deepEqual(Array.from(value.open),['primary']);
});
