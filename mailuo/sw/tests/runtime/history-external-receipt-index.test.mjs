import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const hash=text=>createHash('sha256').update(text).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':
  value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);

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
