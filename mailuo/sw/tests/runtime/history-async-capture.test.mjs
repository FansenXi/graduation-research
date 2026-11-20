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
