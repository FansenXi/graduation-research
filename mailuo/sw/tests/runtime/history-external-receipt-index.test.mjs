import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {findHistoryReceipt} from '../../dist/workspace-commands/src/workspace-history.js';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';
import {readFrame} from '../../tools/history-journal.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const hash=text=>createHash('sha256').update(text).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':
  value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);

test('observing encoding never grants a mutable handle to a retained external receipt',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-private-receipts-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'store'),store=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  const api=createWorkspaceHistoryApi({...store,compareAndSwap:input=>store.compareAndSwap({...input,
    external:{requestId:input.requestId,digest:hash('ext-'+input.requestId)}})});
  let session=await api.startWorkspaceSession('private-receipts',fixture);
  const observed=new Set(),stringify=JSON.stringify;
  try{
    JSON.stringify=function(value,...args){
      if(value?.serialized===null&&value.externalReceipts?.length)observed.add(value.externalReceipts);
      return stringify(value,...args);
    };
    for(let i=1;i<=3;i++){
      const value=structuredClone(session.workspace.records[0]);
      value.fields.name='回执 '+i;
      const action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]};
      const step=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:i-1,requestId:'请求-'+i,action});
      session=(await api.commitHistoryAction(session,step)).session;
    }
  }finally{JSON.stringify=stringify;}
  for(const items of observed){
    Reflect.set(items[0],'requestId','改动旧回执');
    Reflect.set(items,items.length-1,items[0]);
  }
  const stored=(await readFrame(3,n=>readFile(join(dir,String(n).padStart(16,'0')+'.json')))).record;
  assert.deepEqual(stored.externalReceipts.map(x=>x.requestId),['请求-1','请求-2','请求-3']);
  const current=(await store.inspect()).record;
  assert.deepEqual(current.externalReceipts,stored.externalReceipts);
  current.externalReceipts[0].requestId='修改导出的副本';
  assert.deepEqual((await store.inspect()).record.externalReceipts,stored.externalReceipts);
});

test('external receipts are matched to unique trusted history receipts on cold reads',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-external-receipts-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'original'),store=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  const api=createWorkspaceHistoryApi({...store,compareAndSwap:input=>store.compareAndSwap({...input,
    external:{requestId:input.requestId,digest:hash('external '+input.requestId)}})});
  let session=await api.startWorkspaceSession('receipt-index',fixture);
  for(let i=1;i<=3;i++){
    const row=structuredClone(session.workspace.records.find(item=>item.id==='a'));
    row.fields.name='项目 '+i;
    const action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:row.revision??0,value:row}]};
    const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'request-'+i,action});
    session=(await api.commitHistoryAction(session,plan)).session;
  }
  const original=(await store.inspect()).record;
  assert.equal(original.externalReceipts.length,3);
  const cases=[
    ['unknown',record=>{record.externalReceipts[0].requestId='missing';}],
    ['different revision',record=>{record.externalReceipts[0].committedRevision=2;}],
    ['duplicate',record=>{record.externalReceipts.push({...record.externalReceipts[0]});}],
    ['malformed digest',record=>{record.externalReceipts[0].digest='not-a-digest';}],
    ['untrusted provenance',record=>{
      const envelope=JSON.parse(record.serialized);
      envelope.state.untrustedRequestIds=['request-1'];
      envelope.checksum=hash(canonical(envelope.state));
      record.serialized=JSON.stringify(envelope);
    }],
  ];
  for(const [name,mutate] of cases){
    const target=join(root,name.replaceAll(' ','-'));await cp(dir,target,{recursive:true});
    const changed=structuredClone(original);mutate(changed);
    // A standalone full generation is an accepted legacy storage form. It
    // isolates receipt validation from a journal checksum failure.
    const path=join(target,'0000000000000003.json'),bytes=Buffer.from(JSON.stringify(changed)+'\n');
    await writeFile(path,bytes);
    await assert.rejects(createNodeWorkspaceHistoryStore(target,{compactHistory:true}).inspect(),/invalid external request receipt/,name);
    assert.deepEqual(await readFile(path),bytes);
  }
  const target=join(root,'opaque');await cp(dir,target,{recursive:true});
  const extra=structuredClone(original);
  extra.externalReceipts[0].opaque=JSON.parse('{"__proto__":{"keep":true},"serialized":null,"2":"扩展"}');
  await writeFile(join(target,'0000000000000003.json'),JSON.stringify(extra)+'\n');
  const cold=await createNodeWorkspaceHistoryStore(target,{compactHistory:true}).inspect();
  assert.deepEqual(cold.record.externalReceipts,extra.externalReceipts);
  assert.deepEqual(cold.inspection.workspace,session.workspace);
});

test('a generic receipt cannot satisfy an external publication with the same underlying action',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-receipt-race-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const store=createNodeWorkspaceHistoryStore(join(root,'history'),{compactHistory:true});
  let sent;
  const api=createWorkspaceHistoryApi({...store,compareAndSwap:input=>{
    sent=structuredClone(input);
    return store.compareAndSwap(input);
  }});
  const session=await api.startWorkspaceSession('receipt-race',fixture);
  const row=structuredClone(session.workspace.records.find(item=>item.id==='a'));
  row.fields.name='先发布的普通操作';
  const action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:row.revision??0,value:row}]};
  const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:0,requestId:'common',action});
  await api.commitHistoryAction(session,plan);
  const external={requestId:sent.requestId,digest:hash('external')};
  assert.equal((await store.compareAndSwap({...sent,external})).status,'request-conflict');
  assert.equal((await store.compareAndSwap(sent)).status,'replayed');
  assert.equal((await store.inspectReceipt(sent.requestId)).external,undefined);
});

test('absence of a request is scoped to the exact immutable generation, including after a checkpoint or a peer write',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-receipt-scope-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'history'),workspaceId='same-document',requestId='复核-🚀';
  const store=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  const peer=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  const api=createWorkspaceHistoryApi({...peer,compareAndSwap:input=>peer.compareAndSwap({...input,
    external:{requestId:input.requestId,digest:hash('external '+input.requestId)}})});
  let session=await api.startWorkspaceSession(workspaceId,fixture);
  const publish=async id=>{
    const row=structuredClone(session.workspace.records[0]);
    row.fields.name=id;
    const action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:row.revision??0,value:row}]};
    const plan=await api.prepareHistoryAction(session,{workspaceId,expectedRevision:session.revision,requestId:id,action});
    session=(await api.commitHistoryAction(session,plan)).session;
  };
  await publish('first');
  const original=(await store.inspect()).inspection.receipts;
  assert.equal(findHistoryReceipt(original,requestId),undefined);
  assert.ok(store.commitCandidate(workspaceId,1,requestId));
  const metadata='checkpoint-only';
  assert.equal((await store.inspectReceipt(metadata)).recorded,false);
  await peer.checkpoint({name:'手稿',expectedRevision:1,requestId:metadata});
  assert.equal((await store.inspectReceipt(metadata)).recorded,true);
  const hint=store.commitCandidate(workspaceId,1,requestId);
  assert.ok(hint);
  await publish(requestId);
  assert.equal(store.reuseRead(workspaceId,hint,requestId),undefined);
  const seen=await store.inspectReceipt(requestId);
  assert.equal(seen.recorded,true);
  assert.equal(seen.external.digest,hash('external '+requestId));
  assert.equal(seen.external.committedRevision,2);
  assert.equal(store.commitCandidate(workspaceId,2,requestId),undefined);
  assert.equal(findHistoryReceipt(original,requestId),undefined);
  const updated=(await store.inspect()).inspection.receipts;
  assert.equal(findHistoryReceipt(updated,requestId).committedRevision,2);
  assert.equal(findHistoryReceipt(updated,'first').committedRevision,1);
});

test('caller-owned receipt rows never qualify for a remembered miss, even under a frozen list',()=>{
  const row={requestId:'before',requestDigest:hash('request'),committedRevision:1};
  const items=Object.freeze([row]);
  assert.equal(findHistoryReceipt(items,'after'),undefined);
  row.requestId='after';
  assert.equal(findHistoryReceipt(items,'after'),row);
});
