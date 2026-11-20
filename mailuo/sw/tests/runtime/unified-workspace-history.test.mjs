import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
const workspaceId='test:ordered-history';
const position=(workspace,id)=>workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.id===id).position;
const name=workspace=>workspace.records.find(item=>item.id==='person:a').fields.name;
const viewEdit=operations=>({type:'view.edit',viewId:'view:layers',operations});
const move={type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:{x:45,y:30}}]};

function initialV2Workspace(){
  const v2=clone(input);
  v2.formatVersion='0.5.2';
  v2.exchange={format:'mailuo-exchange',version:1};
  v2.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',pages:[{pageId:'p1',text:'通信依据'}]}];
  v2.citations=[{id:'citation:one',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'version:one',pageId:'p1',range:{start:0,end:2},excerpt:'通信'},status:'unverified'}];
  v2.extension={unrelated:{empty:[],value:null}};
  return v2;
}
async function initialWorkspace(){return migrateWorkspaceV2ToV3(initialV2Workspace());}

function request(session,requestId,action){
  return {workspaceId,expectedRevision:session.revision,requestId,action};
}
const visible=session=>clone({workspaceId:session.workspaceId,revision:session.revision,workspace:session.workspace,
  canUndo:session.canUndo,canRedo:session.canRedo});
async function act(api,session,requestId,action){
  const before=visible(session);
  const plan=await api.prepareHistoryAction(session,request(session,requestId,action));
  assert.deepEqual(visible(session),before,'preview must not mutate the session');
  const result=await api.commitHistoryAction(session,plan);
  assert.equal(result.revision,before.revision+1,'each committed user action advances the session revision once');
  return result;
}
const edit=operations=>({kind:'edit',operations});
const undo={kind:'undo'},redo={kind:'redo'};

test('record and display edits undo and redo in the actual order',async()=>{
  const initial=await initialWorkspace(),untouched=clone(initial);
  assert.equal(typeof commands.createWorkspaceHistoryApi,'function','ordered history service must be available');
  const api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  assert.equal(session.canUndo,false);assert.equal(session.canRedo,false);
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  session=await act(api,session,'rename',edit([rename]));
  const renamed=clone(session.workspace);
  session=await act(api,session,'move',edit([viewEdit([move])]));
  const moved=clone(session.workspace);
  assert.equal(name(moved),'甲修订');assert.deepEqual(position(moved,'node:a:letters'),{x:45,y:30});
  assert.deepEqual(position(moved,'node:a:people'),{x:15,y:120});
  assert.deepEqual(moved.relations,initial.relations);assert.deepEqual(moved.citations,initial.citations);
  assert.deepEqual(moved.sourceVersions,initial.sourceVersions);assert.deepEqual(moved.extension,initial.extension);
  session=await act(api,session,'undo-move',undo);
  assert.deepEqual(session.workspace,renamed,'first undo must restore only the later display move');
  session=await act(api,session,'undo-rename',undo);
  assert.deepEqual(session.workspace,initial,'second undo must restore the earlier record edit');
  session=await act(api,session,'redo-rename',redo);
  assert.deepEqual(session.workspace,renamed);
  session=await act(api,session,'redo-move',redo);
  assert.deepEqual(session.workspace,moved);
  assert.deepEqual(initial,untouched,'history must not mutate the caller-owned initial document');
});

test('one compound graph and view edit is one reversible user action',async()=>{
  const initial=await initialWorkspace(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const configuration=clone(initial.views[0].authoredDisplay);
  configuration.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:225,y:20},fixed:true});
  const create={type:'record.upsert',value:{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}};
  session=await act(api,session,'create-c',edit([create,viewEdit([{type:'view.setting',key:'authoredDisplay',value:configuration}])]));
  const created=clone(session.workspace);
  assert.equal(created.records.find(record=>record.id==='person:c').fields.name,'丙');
  assert.equal(created.views[0].authoredDisplay.nodeDisplays.find(node=>node.id==='node:c:letters').entityId,'person:c');
  session=await act(api,session,'undo-create',undo);
  assert.deepEqual(session.workspace,initial,'one undo must restore both graph and display');
  session=await act(api,session,'redo-create',redo);
  assert.deepEqual(session.workspace,created);
});

test('stale previews and repeated request IDs cannot duplicate or overwrite edits',async()=>{
  const initial=await initialWorkspace(),api=commands.createWorkspaceHistoryApi();
  const start=await api.startWorkspaceSession(workspaceId,initial);
  const stale=await api.prepareHistoryAction(start,request(start,'stale',edit([viewEdit([move])])));
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  const prepared=await api.prepareHistoryAction(start,request(start,'rename-once',edit([rename])));
  await assert.rejects(api.commitHistoryAction(start,{...prepared,action:undo}),/preview|request|plan|invalid|预览|请求/i);
  assert.deepEqual(start.workspace,initial,'a modified preview must leave the baseline unchanged');
  const changed=await api.commitHistoryAction(start,prepared),saved=visible(changed);
  await assert.rejects(api.commitHistoryAction(changed,stale),/revision|stale|changed|版本|变化/i);
  assert.deepEqual(visible(changed),saved);
  assert.deepEqual(visible(await api.commitHistoryAction(changed,prepared)),saved,'identical retry must not reapply');
  const reused={...request(changed,'rename-once',edit([viewEdit([move])]))};
  await assert.rejects(async()=>api.commitHistoryAction(changed,await api.prepareHistoryAction(changed,reused)),/request|duplicate|请求|重复/i);
  assert.deepEqual(visible(changed),saved);
});

test('an edit after undo clears the abandoned redo branch and cache round-trip preserves the active history',async()=>{
  const initial=await initialWorkspace(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  session=await act(api,session,'rename',edit([rename]));
  session=await act(api,session,'move',edit([viewEdit([move])]));
  session=await act(api,session,'undo-move',undo);
  assert.equal(session.canRedo,true);
  session=await act(api,session,'move-elsewhere',edit([viewEdit([{...move,items:[{id:'node:a:letters',position:{x:70,y:40}}]}])]));
  assert.equal(session.canRedo,false);
  await assert.rejects(api.prepareHistoryAction(session,request(session,'redo-abandoned',redo)),/redo|history|重做|历史/i);
  const restored=await api.restoreWorkspaceSession(api.serializeWorkspaceSession(session));
  assert.deepEqual(restored.workspace,session.workspace);
  assert.equal(restored.canUndo,true);assert.equal(restored.canRedo,false);
  const afterUndo=await act(api,restored,'undo-restored-move',undo);
  assert.equal(name(afterUndo.workspace),'甲修订');
  assert.deepEqual(position(afterUndo.workspace,'node:a:letters'),{x:10,y:20});
  assert.deepEqual(afterUndo.workspace.citations,initial.citations);
  assert.deepEqual(afterUndo.workspace.sourceVersions,initial.sourceVersions);
});

test('a V2 project remains V2 during ordinary editing and undo',async()=>{
  const initial=initialV2Workspace(),untouched=clone(initial),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  session=await act(api,session,'v2-move',edit([viewEdit([move])]));
  assert.equal(session.workspace.formatVersion,'0.5.2');
  assert.deepEqual(position(session.workspace,'node:a:letters'),{x:45,y:30});
  assert.deepEqual(session.workspace.exchange,initial.exchange);
  assert.deepEqual(session.workspace.citations,initial.citations);
  session=await act(api,session,'v2-undo',undo);
  assert.deepEqual(session.workspace,initial);
  assert.deepEqual(initial,untouched,'opening and editing must not rewrite the source document');
});
