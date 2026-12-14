import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function initial(){
  const result=structuredClone(fixture);result.formatVersion='0.5.2';result.exchange={format:'mailuo-exchange',version:1};
  return migrateWorkspaceV2ToV3(result);
}
function request(workspace){return {workspaceId:'history:test',expectedRevision:0,requestId:'request:original',
  action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,
    value:{...structuredClone(workspace.records[0]),fields:{name:'预览甲'}}}]}};}

test('prepared request ID and nested action cannot change during an asynchronous commit',async()=>{
  for(const target of ['request-id','action']){
    const workspace=await initial(),api=commands.createWorkspaceHistoryApi();
    const session=await api.startWorkspaceSession('history:test',workspace),input=request(workspace);
    const plan=await api.prepareHistoryAction(session,input),pending=api.commitHistoryAction(session,plan);
    assert.throws(()=>{
      if(target==='request-id')plan.requestId='request:changed';
      else plan.action.operations[0].value.fields.name='预览乙';
    },TypeError);
    const result=await pending;
    assert.equal(result.receipt.requestId,'request:original');
    assert.equal(result.session.workspace.records[0].fields.name,'预览甲');
    const replay=await api.commitHistoryAction(result.session,plan);
    assert.equal(replay.receipt.replayed,true);assert.equal(replay.receipt.committedRevision,1);
  }
});

test('prepared preview remains immutable while the storage CAS is waiting',async()=>{
  let entered,release;
  const started=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const inner=commands.createInMemoryWorkspaceHistoryStore();
  const store={read:id=>inner.read(id),create:(id,serialized)=>inner.create(id,serialized),
    compareAndSwap:async input=>{entered();await gate;return inner.compareAndSwap(input);}};
  const workspace=await initial(),api=commands.createWorkspaceHistoryApi(store);
  const session=await api.startWorkspaceSession('history:test',workspace),plan=await api.prepareHistoryAction(session,request(workspace));
  const pending=api.commitHistoryAction(session,plan);
  await started;
  try{
    assert.throws(()=>{plan.action.operations[0].value.fields.name='预览乙';},TypeError);
    assert.throws(()=>{plan.requestId='request:changed';},TypeError);
  }finally{release();}
  const result=await pending;
  assert.equal(result.receipt.requestId,'request:original');
  assert.equal(result.session.workspace.records[0].fields.name,'预览甲');
});

test('a private view edit stays detached from its caller and a copied preview cannot publish it',async()=>{
  const workspace=await initial(),api=commands.createWorkspaceHistoryApi();
  const session=await api.startWorkspaceSession('history:test',workspace);
  const view=workspace.views[0],value=structuredClone(view.authoredDisplay);
  const name='独立图层改名';
  value.layers[0].name=name;
  const action={kind:'edit',operations:[{type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value}]}]};
  const input={...request(workspace),action};
  const hold=api.prepareHistoryAction(session,input);
  value.layers[0].name='调用方在等待期间写入';
  await assert.rejects(hold,/request changed/);
  value.layers[0].name=name;
  const plan=await api.prepareHistoryAction(session,input);
  const layer=plan.action.operations[0].operations[0].value.layers[0];
  assert.notEqual(layer,value.layers[0]);
  assert.equal(Object.isFrozen(value.layers[0]),false);
  assert.throws(()=>{layer.name='冻结后改动';},TypeError);
  value.layers[0].name='预览后改动';
  assert.equal(layer.name,name);
  await assert.rejects(api.commitHistoryAction(session,structuredClone(plan)),/preview or request changed/);
  const otherApi=commands.createWorkspaceHistoryApi();
  const other=await otherApi.startWorkspaceSession('history:test',workspace);
  await assert.rejects(otherApi.commitHistoryAction(other,plan),/preview or request changed/);
  const saved=await api.commitHistoryAction(session,plan);
  assert.equal(saved.session.workspace.views[0].authoredDisplay.layers[0].name,name);
  assert.equal((await api.commitHistoryAction(saved.session,plan)).receipt.replayed,true);
  assert.deepEqual(session.workspace,workspace);
});
