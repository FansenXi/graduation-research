import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createInMemoryWorkspaceHistoryStore,createWorkspaceHistoryApi,verifyWorkspaceHistoryTransition,
  inspectWorkspaceHistorySession} from '../../dist/workspace-commands/src/index.js';

const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const id='history:validation-reuse';
const nameOf=session=>session.workspace.records.find(record=>record.id==='a').fields.name;
function edit(name,requestId='rename'){
  const value=structuredClone(workspace.records.find(record=>record.id==='a'));
  value.fields.name=name;
  return {workspaceId:id,expectedRevision:0,requestId,action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value}]}};
}

test('a live publication still checks the exact envelope and independently verifies its request',async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),publish=store.compareAndSwap;
  let checked=false;
  store.compareAndSwap=async input=>{
    const current=(await store.read(id)).serialized;
    const duplicate=input.nextSerialized.replace('"revision":1','"revision":1,"revision":1');
    assert.notEqual(duplicate,input.nextSerialized);
    await assert.rejects(inspectWorkspaceHistorySession(duplicate),/duplicate/i);
    await assert.rejects(verifyWorkspaceHistoryTransition(current,input.nextSerialized,edit('伪造'),undefined,input.focusOwner),
      /transition does not match/);
    const {next}=await verifyWorkspaceHistoryTransition(current,input.nextSerialized,input.request,undefined,input.focusOwner);
    assert.throws(()=>{next.workspace.records.find(record=>record.id==='a').fields.name='越界'});
    assert.deepEqual(next.untrustedRequestIds,[]);
    const untrusted=await inspectWorkspaceHistorySession(input.nextSerialized);
    assert.deepEqual(untrusted.untrustedRequestIds,[input.requestId]);
    checked=true;
    return publish(input);
  };
  const api=createWorkspaceHistoryApi(store),base=await api.startWorkspaceSession(id,workspace);
  const request=edit('新名称'),plan=await api.prepareHistoryAction(base,request);
  request.action.operations[0].value.fields.name='改动调用方对象';
  const {session}=await api.commitHistoryAction(base,plan);
  assert(checked);
  assert.equal(nameOf(session),'新名称');
  assert.equal(nameOf(base),nameOf({workspace}));
  assert.equal(nameOf(await api.loadWorkspaceSession(id)),'新名称');
});

test('overlapping commits of one preview publish once, even when a different session is loaded',async()=>{
  const api=createWorkspaceHistoryApi(),base=await api.startWorkspaceSession(id,workspace);
  const before=api.serializeWorkspaceSession(base);
  const first=await api.prepareHistoryAction(base,edit('甲'));
  const other=await api.prepareHistoryAction(base,edit('乙','other'));
  await api.startWorkspaceSession('another',workspace);
  const results=await Promise.all([api.commitHistoryAction(base,first),api.commitHistoryAction(base,first)]);
  assert.deepEqual(results.map(result=>result.receipt.replayed).sort(),[false,true]);
  await assert.rejects(api.commitHistoryAction(base,other),/stale/);
  const edited=await api.loadWorkspaceSession(id),saved=JSON.parse(api.serializeWorkspaceSession(edited));
  assert.equal(nameOf(edited),'甲');
  assert.equal(saved.state.past.length,1);
  assert.equal(saved.state.receipts.length,1);
  assert.equal(api.serializeWorkspaceSession(base),before);
  const undo=await api.prepareHistoryAction(edited,{workspaceId:id,expectedRevision:1,requestId:'undo',action:{kind:'undo'}});
  const undone=(await api.commitHistoryAction(edited,undo)).session;
  assert.equal(nameOf(undone),nameOf({workspace}));
  assert.equal(nameOf(edited),'甲');
  assert.equal(undone.canRedo,true);
});
