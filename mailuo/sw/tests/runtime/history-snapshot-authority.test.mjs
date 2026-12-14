import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createWorkspaceHistoryApi,createInMemoryWorkspaceHistoryStore,digestHistoryRequest,verifyWorkspaceHistoryTransition} from '../../dist/workspace-commands/src/index.js';
import {prepareTrustedE7HistoryMigration,inspectTrustedWorkspaceHistorySession,inspectCurrentHistoryForCreate} from '../../dist/workspace-commands/src/workspace-history.js';

const fixture=name=>readFile(new URL(`../fixtures/history-e7/${name}`,import.meta.url),'utf8');
const canonical=v=>Array.isArray(v)?`[${v.map(canonical).join(',')}]`:v&&typeof v==='object'?`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`:JSON.stringify(v);
const encode=env=>{env.checksum=createHash('sha256').update(canonical(env.state)).digest('hex');return JSON.stringify(env);};
function authority(serialized){let value={serialized,revision:JSON.parse(serialized).state.revision};return {async read(){return structuredClone(value);},async create(){throw Error('existing');},async compareAndSwap(input){const existing=JSON.parse(value.serialized).state.receipts.find(item=>item.requestId===input.requestId);if(existing)return existing.requestDigest===input.requestDigest?{status:'replayed',committedRevision:existing.committedRevision,currentSerialized:value.serialized}:{status:'request-conflict',currentSerialized:value.serialized};const {next}=await verifyWorkspaceHistoryTransition(value.serialized,input.nextSerialized,input.request,undefined,input.focusOwner);value={serialized:input.nextSerialized,revision:next.revision};return {status:'committed',committedRevision:next.revision,currentSerialized:value.serialized};}};}
const move=async(api,s,kind,id)=>(await api.commitHistoryAction(s,await api.prepareHistoryAction(s,{workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:id,action:{kind}}))).session;

for(const name of ['history-layer-direct-past.json','history-layer-direct-future.json','history-transition-opaque-past.json','history-transition-opaque-future.json','history-citation-past-02.json','history-citation-future-02.json','history-ordinary-past.json','history-ordinary-future.json','history-layer-ui-past.json','history-node-delete-past.json','history-relation-delete-past.json','history-reconnect-past.json','current-copy-history-v1.json','current-boundary-history-v1.json','current-past-future-history-v1.json'])test(`published snapshots survive migration and undo/redo: ${name}`,async()=>{
 const raw=await fixture(name),old=JSON.parse(raw).state,migrated=await prepareTrustedE7HistoryMigration(raw),now=JSON.parse(migrated).state;
 assert.deepEqual(now,{...old,untrustedRequestIds:[]});
 const api=createWorkspaceHistoryApi(authority(migrated));let session=await api.loadWorkspaceSession(old.workspaceId);
 const first=session.canUndo?'undo':'redo',second=first==='undo'?'redo':'undo';session=await move(api,session,first,'test-first');session=await move(api,session,second,'test-second');assert.deepEqual(session.workspace,old.workspace);
});

test('external receipts remain untrusted despite forged provenance; new requests remain retryable',async()=>{
 const text=await fixture('history-ordinary-past.json'),external=JSON.parse(text);external.state.untrustedRequestIds=[];
 const store=createInMemoryWorkspaceHistoryStore(),api=createWorkspaceHistoryApi(store),session=await api.restoreWorkspaceSession(encode(external)),normalized=JSON.parse(api.serializeWorkspaceSession(session));
 assert.deepEqual(normalized.state.receipts,external.state.receipts);assert.deepEqual(normalized.state.untrustedRequestIds,external.state.receipts.map(r=>r.requestId));
 const receipt=external.state.receipts[0];
 for(const expectedRevision of [receipt.committedRevision-1,session.revision])await assert.rejects(api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision,requestId:receipt.requestId,action:{kind:'undo'}}),/结果未知/);
 const attempt={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:receipt.requestId,action:{kind:'undo'}};
 const oldSerialized=api.serializeWorkspaceSession(session),status=await store.compareAndSwap({workspaceId:session.workspaceId,expectedRevision:session.revision,expectedDigest:'0'.repeat(64),requestId:receipt.requestId,requestDigest:await digestHistoryRequest(attempt),request:attempt,nextSerialized:oldSerialized});
 assert.equal(status.status,'result-unknown');assert.equal((await store.read(session.workspaceId)).serialized,oldSerialized);
 const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'local-undo',action:{kind:'undo'}},plan=await api.prepareHistoryAction(session,request),result=await api.commitHistoryAction(session,plan);
 const replay=await api.commitHistoryAction(result.session,await api.prepareHistoryAction(result.session,request));assert.equal(replay.receipt.replayed,true);
 assert.deepEqual(JSON.parse(api.serializeWorkspaceSession(replay.session)).state.untrustedRequestIds,normalized.state.untrustedRequestIds);
 const forged=JSON.parse(api.serializeWorkspaceSession(session));forged.state.untrustedRequestIds=[];await assert.rejects(inspectCurrentHistoryForCreate(encode(forged)),/local receipts/);
});

test('untrusted old semantic history cannot bypass current import and edited copy snapshots cannot disconnect',async()=>{
 const old=await fixture('history-transition-opaque-past.json');await assert.rejects(createWorkspaceHistoryApi().restoreWorkspaceSession(old),/依赖|reference/i);
 const copy=JSON.parse(await fixture('current-copy-history-v1.json'));copy.state.past.at(-1).copyHistory.before.records[0].fields.name='改变';
 await assert.rejects(prepareTrustedE7HistoryMigration(encode(copy)),/copy history/);
});

for(const name of ['history-layer-direct-past.json','history-transition-opaque-past.json','history-citation-past-02.json'])test(`new request retains current validation: ${name}`,async()=>{
 const entry=JSON.parse(await fixture(name)).state.past[0],api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('new-current',entry.before);
 const request={workspaceId:session.workspaceId,expectedRevision:0,requestId:'current-check',action:entry.action};
 if(name==='history-layer-direct-past.json'){
   const result=await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request));assert.notDeepEqual(result.session.workspace,entry.after);
 }else{
   await assert.rejects(api.prepareHistoryAction(session,request),/依赖|reference|conflict/i);assert.deepEqual(session.workspace,entry.before);
 }
});

test('migrated stored receipts remain trusted for exact replay',async()=>{
 const old=JSON.parse(await fixture('history-ordinary-past.json')),migrated=await prepareTrustedE7HistoryMigration(encode(old)),inspection=await inspectTrustedWorkspaceHistorySession(migrated);
 assert.deepEqual(inspection.untrustedRequestIds,[]);assert.deepEqual(inspection.receipts,old.state.receipts);
 const api=createWorkspaceHistoryApi(authority(migrated)),session=await api.loadWorkspaceSession(old.state.workspaceId),request={workspaceId:session.workspaceId,expectedRevision:0,requestId:old.state.receipts[0].requestId,action:old.state.past[0].action};
 const result=await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request));assert.equal(result.receipt.replayed,true);assert.deepEqual(result.session.workspace,old.state.workspace);
});

test('an old group ID does not silently merge a new edit into migrated history',async()=>{
 const old=JSON.parse(await fixture('history-ordinary-past.json'));old.state.past[0].action.groupId='former-focus';
 const migrated=await prepareTrustedE7HistoryMigration(encode(old)),api=createWorkspaceHistoryApi(authority(migrated));let session=await api.loadWorkspaceSession(old.state.workspaceId);
 const record=session.workspace.records[0],request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'new-focus',action:{kind:'edit',groupId:'former-focus',operations:[{type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:{...record.fields,name:'新的焦点'}}}]}};
 session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
 assert.equal(JSON.parse(api.serializeWorkspaceSession(session)).state.past.length,old.state.past.length+1);
 session=await move(api,session,'undo','undo-new-focus');assert.deepEqual(session.workspace,old.state.workspace);
});

test('a new host after reload does not reuse the previous focus group',async()=>{
 const initial=JSON.parse(await fixture('history-ordinary-past.json')).state.past[0].before,store=createInMemoryWorkspaceHistoryStore();
 const first=createWorkspaceHistoryApi(store);let session=await first.startWorkspaceSession('focus-reload',initial),base=session.workspace.records[0];
 const edit=(s,id,record,name)=>({workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:id,action:{kind:'edit',groupId:'same-field',operations:[{type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:{...record.fields,name}}}]}});
 for(const [id,name] of [['focus-a','甲1'],['focus-b','甲12']]){const request=edit(session,id,base,name);session=(await first.commitHistoryAction(session,await first.prepareHistoryAction(session,request))).session;}
 assert.equal(JSON.parse(first.serializeWorkspaceSession(session)).state.past.length,1);const beforeReload=structuredClone(session.workspace);
 const second=createWorkspaceHistoryApi(store);session=await second.loadWorkspaceSession('focus-reload');const request=edit(session,'focus-c',session.workspace.records[0],'刷新后');
 session=(await second.commitHistoryAction(session,await second.prepareHistoryAction(session,request))).session;
 assert.equal(JSON.parse(second.serializeWorkspaceSession(session)).state.past.length,2);
 session=await move(second,session,'undo','undo-after-reload');assert.deepEqual(session.workspace,beforeReload);
});

test('another tab does not merge a focus and a stale tab cannot replace its edit or redo',async()=>{
 const initial=JSON.parse(await fixture('history-ordinary-past.json')).state.past[0].before,store=createInMemoryWorkspaceHistoryStore(),first=createWorkspaceHistoryApi(store),second=createWorkspaceHistoryApi(store);
 let a=await first.startWorkspaceSession('focus-tabs',initial),record=a.workspace.records[0];
 const edit=(s,id,r,name)=>({workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:id,action:{kind:'edit',groupId:'same-focus',operations:[{type:'record.upsert',expectedRevision:r.revision??0,value:{...r,fields:{...r.fields,name}}}]}});
 const original=edit(a,'tab-a',record,'甲的一次输入');a=(await first.commitHistoryAction(a,await first.prepareHistoryAction(a,original))).session;
 let b=await second.loadWorkspaceSession('focus-tabs');const next=edit(b,'tab-b',b.workspace.records[0],'乙的一次输入');b=(await second.commitHistoryAction(b,await second.prepareHistoryAction(b,next))).session;
 assert.equal(JSON.parse(second.serializeWorkspaceSession(b)).state.past.length,2);
 const replay=await first.commitHistoryAction(a,await first.prepareHistoryAction(a,original));assert.equal(replay.receipt.replayed,true);assert.deepEqual(replay.session.workspace,b.workspace);
 const stale=edit(a,'tab-a-stale',record,'不应覆盖');await assert.rejects(first.commitHistoryAction(a,await first.prepareHistoryAction(a,stale)),/stale|revision/i);
 b=await move(second,b,'undo','tab-undo');const current=await first.loadWorkspaceSession('focus-tabs');assert.equal(current.canRedo,true);assert.deepEqual(current.workspace,a.workspace);
 b=await move(second,b,'redo','tab-redo');assert.equal(b.workspace.records[0].fields.name,'乙的一次输入');
});

test('history receipts may be out of order but must cover exactly 1..revision without duplicate requests',async()=>{
  const original=JSON.parse(await fixture('history-ordinary-future.json'));
  assert.equal(original.state.revision,2);
  const ordered=original.state.receipts;
  ordered.sort((a,b)=>b.committedRevision-a.committedRevision);
  assert.deepEqual((await inspectTrustedWorkspaceHistorySession(encode(original))).receipts.map(r=>r.committedRevision),[2,1]);
  for(const patch of [{committedRevision:0},{committedRevision:1},{committedRevision:3},
    {committedRevision:1.5},{requestId:ordered[1].requestId},{requestDigest:'f'.repeat(63)}]){
    const candidate=structuredClone(original);
    Object.assign(candidate.state.receipts[0],patch);
    await assert.rejects(inspectTrustedWorkspaceHistorySession(encode(candidate)),/invalid history session receipt/);
  }
  const missing=structuredClone(original);missing.state.receipts.pop();
  await assert.rejects(inspectTrustedWorkspaceHistorySession(encode(missing)),/invalid history session receipts/);
});

test('a request action must use an actual known string kind and own allowed keys',async()=>{
  const request={workspaceId:'r',requestId:'req',expectedRevision:0};
  for(const action of [{kind:['undo']},{kind:'constructor'},{kind:'__proto__'},
    {kind:'undo',extra:true},JSON.parse('{"kind":"redo","__proto__":{}}')]){
    await assert.rejects(digestHistoryRequest({...request,action}),/invalid history request action/);
  }
  assert.match(await digestHistoryRequest({...request,action:{kind:'undo'}}),/^[a-f0-9]{64}$/);
});

test('compact appends preserve reordered imported receipts, provenance and earlier snapshots',async()=>{
  const original=JSON.parse(await prepareTrustedE7HistoryMigration(await fixture('history-ordinary-future.json')));
  original.state.receipts.sort((a,b)=>b.committedRevision-a.committedRevision);
  const prior=original.state.receipts,external=prior.map(r=>r.requestId);
  const store=createInMemoryWorkspaceHistoryStore();
  store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store);
  let session=await api.restoreWorkspaceSession(encode(original));
  const start=session.workspace;
  for(let i=0;i<6;i++){
    const before=session,serialized=api.serializeWorkspaceSession(before);
    session=await move(api,before,i%2?'undo':'redo','local-'+i);
    assert.equal(api.serializeWorkspaceSession(before),serialized);
    const text=api.serializeWorkspaceSession(session),data=JSON.parse(text);
    assert.equal(data.version,3);
    assert.deepEqual(data.state.receipts.slice(0,2),prior);
    assert.deepEqual(data.state.receipts.slice(2).map(r=>r.committedRevision),Array.from({length:i+1},(_,k)=>3+k));
    assert.deepEqual(data.state.untrustedRequestIds,external);
    assert.equal(data.checksum,createHash('sha256').update(canonical(data.state)).digest('hex'));
  }
  assert.deepEqual(session.workspace,start);
  await assert.rejects(move(api,session,'redo',external[0]),/结果未知/);
  const damaged=JSON.parse(api.serializeWorkspaceSession(session));
  damaged.state.receipts[0].requestDigest='x'.repeat(64);
  await assert.rejects(inspectTrustedWorkspaceHistorySession(encode(damaged)),/invalid history session receipt/);
  damaged.state.receipts[0]=prior[0];
  damaged.state.untrustedRequestIds.push('unknown');
  await assert.rejects(inspectTrustedWorkspaceHistorySession(encode(damaged)),/invalid untrusted history receipts/);
});
