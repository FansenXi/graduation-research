import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createInMemoryWorkspaceHistoryStore,createWorkspaceHistoryApi,digestHistoryRequest,
  verifyWorkspaceHistoryTransition} from '../../dist/workspace-commands/src/index.js';

const original=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const workspaceId='prepared:document';
const mismatch=/transition does not match/;
function rename(id,name,revision=0,groupId){
  const row=original.records.find(record=>record.id===id);
  const value={...row,fields:{...row.fields,name}};
  return {workspaceId,requestId:'edit:'+revision,expectedRevision:revision,
    action:{kind:'edit',...(groupId?{groupId}:{}),operations:[{type:'record.upsert',expectedRevision:0,value}]}};
}
async function edit(api,session,request){
  const preview=await api.prepareHistoryAction(session,request);
  return (await api.commitHistoryAction(session,preview)).session;
}

for(const compactHistory of [false,true]){
  const mode=compactHistory?'compact':'public';
  test(mode+' live publication binds both envelopes and the entire request, even across identical IDs',async()=>{
    // Two stores apply the same request at the same revision. Only a field on
    // an untouched person differs. Both histories have valid checksums.
    const request=rename('a','校订稿');
    const other=structuredClone(original);
    other.records.find(r=>r.id==='b').fields.name='另一份原稿';
    const peer=createWorkspaceHistoryApi({...createInMemoryWorkspaceHistoryStore(),compactHistory});
    const before=await peer.startWorkspaceSession(workspaceId,other);
    const after=await edit(peer,before,request);
    const store=createInMemoryWorkspaceHistoryStore();
    let verified;
    const api=createWorkspaceHistoryApi({...store,compactHistory,async compareAndSwap(input){
      const baseline=await store.read(workspaceId);
      await assert.rejects(verifyWorkspaceHistoryTransition(peer.serializeWorkspaceSession(before),
        input.nextSerialized,input.request,undefined,input.focusOwner),mismatch);
      await assert.rejects(store.compareAndSwap({...input,nextSerialized:peer.serializeWorkspaceSession(after)}),mismatch);

      // An envelope extension changes the receipt, even when its operation
      // would produce the same visible result. Recompute the outer digest.
      const changed={...input.request,extension:{name:'另一份原稿'}};
      const requestDigest=await digestHistoryRequest(changed);
      assert.notEqual(requestDigest,input.requestDigest);
      await assert.rejects(store.compareAndSwap({...input,request:changed,requestDigest}),mismatch);
      assert.deepEqual(await store.read(workspaceId),baseline);

      const transient=structuredClone(input.request);
      const inFlight=verifyWorkspaceHistoryTransition(baseline.serialized,input.nextSerialized,transient,undefined,input.focusOwner);
      transient.action.operations[0].value.fields.name='核对中被修改';
      await assert.rejects(inFlight,/changed|transition does not match/);
      verified=await verifyWorkspaceHistoryTransition(baseline.serialized,input.nextSerialized,input.request,undefined,input.focusOwner);
      return store.compareAndSwap(input);
    }});
    const base=await api.startWorkspaceSession(workspaceId,original);
    const saved=await edit(api,base,request);
    assert.deepEqual(verified.current.workspace,original);
    assert.deepEqual(verified.next.workspace,saved.workspace);
    assert.equal(saved.workspace.records[0].fields.name,'校订稿');
    for(const snapshot of [base,saved,verified.current,verified.next]){
      assert.throws(()=>{snapshot.workspace.records[1].fields.name='修改共享字段';},TypeError);
      assert.throws(()=>{snapshot.workspace.relations[0].roles.target.push('c');},TypeError);
    }
    assert.equal(saved.workspace.records[1].fields.name,original.records[1].fields.name);
    assert.equal(after.workspace.records[1].fields.name,'另一份原稿');
    assert.equal((await store.read(workspaceId)).serialized,api.serializeWorkspaceSession(saved));
  });

  test(mode+' a matching receipt digest does not authorize rewriting an opaque field-source payload',async()=>{
    const source=structuredClone(original);
    source.records[0].mailuoFieldSources={future:1,opaque:'x'};
    const request=rename('a','校订稿');
    request.action.operations[0].value.mailuoFieldSources=structuredClone(source.records[0].mailuoFieldSources);
    const store=createInMemoryWorkspaceHistoryStore();
    let checked=false;
    const api=createWorkspaceHistoryApi({...store,compactHistory,async compareAndSwap(input){
      const baseline=await store.read(workspaceId);
      const changed=structuredClone(input);
      // Receipts sort keys, but an unrecognized source attachment is only
      // preserved when its serialized representation stays unchanged.
      changed.request.action.operations[0].value.mailuoFieldSources={opaque:'x',future:1};
      assert.equal(await digestHistoryRequest(changed.request),input.requestDigest);
      await assert.rejects(store.compareAndSwap(changed),/字段文献关联包含无法识别的数据/);
      assert.deepEqual(await store.read(workspaceId),baseline);
      checked=true;
      return store.compareAndSwap(input);
    }});
    const base=await api.startWorkspaceSession(workspaceId,source);
    const saved=await edit(api,base,request);
    assert.ok(checked);
    assert.equal(saved.workspace.records[0].fields.name,'校订稿');
    assert.equal(JSON.stringify(saved.workspace.records[0].mailuoFieldSources),JSON.stringify(source.records[0].mailuoFieldSources));
  });

  test(mode+' only the active focus owner may replace a grouped edit, and retries preserve newer history',async()=>{
    const store=createInMemoryWorkspaceHistoryStore();
    let checked=false;
    const api=createWorkspaceHistoryApi({...store,compactHistory,async compareAndSwap(input){
      if(input.expectedRevision===1&&!checked){
        const baseline=await store.read(workspaceId);
        // A different owner could legitimately edit b as a separate step.
        // It cannot publish the candidate that also discards the edit to a.
        await assert.rejects(store.compareAndSwap({...input,focusOwner:'other-client'}),mismatch);
        assert.deepEqual(await store.read(workspaceId),baseline);
        checked=true;
      }
      return store.compareAndSwap(input);
    }});
    const base=await api.startWorkspaceSession(workspaceId,original);
    const first=await edit(api,base,rename('a','第一稿',0,'selection'));
    const second=rename('b','定稿',1,'selection');
    const plan=await api.prepareHistoryAction(first,second);
    const {session:saved}=await api.commitHistoryAction(first,plan);
    assert.ok(checked);
    assert.equal(first.workspace.records[0].fields.name,'第一稿');
    assert.deepEqual(saved.workspace.records[0],original.records[0]);
    assert.equal(saved.workspace.records[1].fields.name,'定稿');
    const undone=await edit(api,saved,{workspaceId,requestId:'undo',expectedRevision:2,action:{kind:'undo'}});
    assert.deepEqual(undone.workspace,original);
    assert.equal(undone.canUndo,false);
    const replay=await api.commitHistoryAction(first,plan);
    assert.deepEqual(replay.receipt,{requestId:second.requestId,committedRevision:2,replayed:true});
    assert.equal(api.serializeWorkspaceSession(replay.session),api.serializeWorkspaceSession(undone));
    assert.equal(replay.session.canRedo,true);
  });
}
