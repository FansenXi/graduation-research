import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs,{cp,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import zlib from 'node:zlib';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {SNAPSHOT_INTERVAL} from '../../tools/history-journal.mjs';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');

test('a change during temporary file sync aborts a normal edit before the exclusive link',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-publish-sync-')),dir=join(root,'source');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
  const id='publication-race',store=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  let interrupted=false;
  const api=createWorkspaceHistoryApi({...store,async compareAndSwap(input){
    const external={requestId:input.requestId,digest:hash(input.requestId)};
    const attempt={...input,external:{...external}},before=await readdir(dir);
    const open=fs.open;
    try{
      fs.open=async(path,...args)=>{
        const handle=await open(path,...args);
        if(String(path).startsWith(join(dir,'.'))&&String(path).endsWith('.tmp')){
          const sync=handle.sync.bind(handle);
          handle.sync=async()=>{
            await sync();
            interrupted=true;
            attempt.external.digest=hash('changed');
          };
        }
        return handle;
      };
      syncBuiltinESMExports();
      await assert.rejects(store.compareAndSwap(attempt),/changed during validation/);
    }finally{
      fs.open=open;
      syncBuiltinESMExports();
    }
    assert.ok(interrupted);
    assert.deepEqual((await readdir(dir)).sort(),before.sort());
    assert.equal((await store.read(id)).revision,0);
    return store.compareAndSwap({...input,external});
  }});
  const session=await api.startWorkspaceSession(id,workspace);
  const value=structuredClone(session.workspace.records[0]);
  value.fields.name='普通修订';
  const action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]};
  const plan=await api.prepareHistoryAction(session,{workspaceId:id,expectedRevision:0,requestId:'first-change',action});
  await api.commitHistoryAction(session,plan);
  assert.ok(interrupted);
  assert.equal((await store.read(id)).revision,1);
});

test('a changed request during compression cannot publish, and a clean retry survives a cold read',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-staged-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
  workspace.opaque={note:'列🌲'.repeat(610000)};
  const dir=join(root,'source'),id='snapshot-race';
  const store=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  let interrupted=false;
  const api=createWorkspaceHistoryApi({...store,async compareAndSwap(input){
    const external={requestId:input.requestId,digest:hash(input.requestId)};
    const publish=()=>store.compareAndSwap({...input,external});
    if(input.expectedRevision===SNAPSHOT_INTERVAL-1){
      const before=await readdir(dir);
      const descriptor=Object.getOwnPropertyDescriptor(zlib,'createBrotliCompress');
      const attempt={...input,external:{...external}};
      try{
        Object.defineProperty(zlib,'createBrotliCompress',{...descriptor,value(options){
          interrupted=true;
          attempt.external.digest=hash('changed');
          return descriptor.value(options);
        }});
        syncBuiltinESMExports();
        await assert.rejects(store.compareAndSwap(attempt),/changed during validation/);
      }finally{
        Object.defineProperty(zlib,'createBrotliCompress',descriptor);
        syncBuiltinESMExports();
      }
      assert.ok(interrupted);
      assert.deepEqual((await readdir(dir)).sort(),before.sort());
      assert.equal((await store.read(id)).revision,SNAPSHOT_INTERVAL-1);
    }
    const result=await publish();
    if(interrupted)assert.equal((await publish()).status,'replayed');
    return result;
  }});
  let session=await api.startWorkspaceSession(id,workspace);
  for(let n=1;n<=SNAPSHOT_INTERVAL;n++){
    const value=structuredClone(session.workspace.records[0]);
    value.fields.name='修订 '+n;
    const action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]};
    const plan=await api.prepareHistoryAction(session,{workspaceId:id,expectedRevision:n-1,requestId:'edit-'+n,action});
    session=(await api.commitHistoryAction(session,plan)).session;
  }
  assert.ok(interrupted);
  const anchor=String(SNAPSHOT_INTERVAL).padStart(16,'0')+'.json';
  const frame=JSON.parse(await readFile(join(dir,anchor),'utf8'));
  assert.equal(frame.version,3);
  assert.equal(frame.kind,'snapshot');
  const copy=join(root,'cold');
  await cp(dir,copy,{recursive:true});
  const cold=createNodeWorkspaceHistoryStore(copy,{compactHistory:true});
  const {record}=await cold.inspect();
  assert.equal(record.sequence,SNAPSHOT_INTERVAL);
  assert.equal(record.externalReceipts.length,SNAPSHOT_INTERVAL);
  assert.equal(record.externalReceipts.at(-1).digest,hash('edit-'+SNAPSHOT_INTERVAL));
  assert.equal(hash(record.serialized),frame.sessionDigest);
  assert.deepEqual(JSON.parse(record.serialized).state.workspace,session.workspace);
});
