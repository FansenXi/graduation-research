import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {catalogHistory,createNodeWorkspaceHistoryStore,matchesCatalogHistory} from '../../tools/workspace-history-node-store.mjs';
import {createStoreHistoryFootprint,historyFootprint,packRecord,readFrame,SNAPSHOT_INTERVAL} from '../../tools/history-journal.mjs';
import {createReceiptByteIndex} from '../../tools/history-receipt-bytes.mjs';

const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const id='journal:independent-session';
const path=(dir,n)=>join(dir,String(n).padStart(16,'0')+'.json');
const open=(dir,compactHistory=true)=>createNodeWorkspaceHistoryStore(dir,{compactHistory});
const recordName=session=>session.workspace.records.find(row=>row.id==='a').fields.name;

async function temporary(t){
  const root=await mkdtemp(join(tmpdir(),'mailuo-journal-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return join(root,'history');
}
async function plan(api,session,requestId,name){
  const record=structuredClone(session.workspace.records.find(row=>row.id==='a'));
  record.fields.name=name;
  const request={workspaceId:id,expectedRevision:session.revision,requestId,action:{kind:'edit',
    operations:[{type:'record.upsert',expectedRevision:record.revision??0,value:record}]}};
  const prepared=await api.prepareHistoryAction(session,request);
  return ()=>api.commitHistoryAction(session,prepared);
}
async function seed(t,count){
  const dir=await temporary(t),store=open(dir),api=createWorkspaceHistoryApi(store);
  let session=await api.startWorkspaceSession(id,workspace);
  for(let i=1;i<=count;i++){
    const commit=await plan(api,session,'request-'+i,'条目'+i);
    session=(await commit()).session;
  }
  return {dir,store,api,session};
}

// A newly opened handle may share the last validated generation. Use a new
// directory for a cold read so neither path can hide a damaged dependency.
async function expectDamage(dir,store,number,damage,reason){
  const original=await store.inspect();
  const target=path(dir,number),bytes=await readFile(target);
  if(damage) await writeFile(target,damage(bytes));
  else await rename(target,dir+'-saved');
  await assert.rejects(store.inspect(),reason);
  const cold=dir+'-cold-'+number+(damage?'-corrupted':'-missing');
  await cp(dir,cold,{recursive:true});
  await assert.rejects(open(cold).inspect(),reason);
  if(damage) await writeFile(target,bytes);
  else await rename(dir+'-saved',target);
  assert.equal((await store.inspect()).record.serialized,original.record.serialized);
}

// Preserve the length and reseal the individual frame. A successor must
// still reject this replacement through its original parent digest.
function replaceDigest(bytes){
  const {checksum,...body}=JSON.parse(bytes);
  assert.equal(checksum.length,64);
  body.sessionDigest=(body.sessionDigest[0]==='0'?'1':'0')+body.sessionDigest.slice(1);
  const changed=Buffer.from(JSON.stringify({...body,checksum:createHash('sha256').update(JSON.stringify(body)).digest('hex')})+'\n');
  assert.equal(changed.length,bytes.length);
  assert.notDeepEqual(changed,bytes);
  return changed;
}

test('warm and cold reads validate the tip, intervening deltas and their full base',async t=>{
  const {dir,store,api,session}=await seed(t,3);
  for(const n of [1,2,3]) assert.equal(JSON.parse(await readFile(path(dir,n))).kind,'delta');
  await expectDamage(dir,store,2,replaceDigest,/checksum|chain/);
  await expectDamage(dir,store,3,replaceDigest,/checksum|chain/);
  await expectDamage(dir,store,0,bytes=>Buffer.from(bytes.toString().replace('原甲','改甲')),/checksum|chain/);
  for(const n of [0,2]) await expectDamage(dir,store,n,null,/missing history store generation/);
  assert.equal((await store.read(id)).serialized,api.serializeWorkspaceSession(session));
});

test('a missing last file leaves the complete prefix and invalidates its pending preview',async t=>{
  const {dir,api,session}=await seed(t,3);
  const pending=await plan(api,session,'pending','待提交');
  // A contiguous prefix alone has no evidence that a later tip ever existed.
  await rename(path(dir,3),dir+'-removed');
  await cp(dir,dir+'-restart',{recursive:true});
  const recovered=await open(dir+'-restart').inspect();
  assert.equal(recovered.inspection.revision,2);
  assert.equal(recordName(recovered.inspection),'条目2');
  await assert.rejects(pending,/stale|baseline changed/);
  assert.equal((await readdir(dir)).length,3);
  await rename(dir+'-removed',path(dir,3));
  assert.equal(recordName(await api.loadWorkspaceSession(id)),'条目3');
});

test('a periodic snapshot is independent of earlier frame contents and anchors its own descendants',async t=>{
  const {dir,store,api,session:initial}=await seed(t,0);
  const saved=await store.checkpoint({expectedRevision:0,requestId:'pin',name:'起点'});
  let session=initial;
  for(let n=1;n<=SNAPSHOT_INTERVAL;n++){
    const commit=await plan(api,session,'change-'+n,'阶段'+n);
    session=(await commit()).session;
  }
  // The named checkpoint advances the file sequence but not the revision.
  const anchor=SNAPSHOT_INTERVAL;
  assert.equal(JSON.parse(await readFile(path(dir,anchor))).kind,'snapshot');
  assert.equal(JSON.parse(await readFile(path(dir,anchor+1))).kind,'delta');
  await writeFile(path(dir,anchor-1),'damaged before snapshot');
  const expected=api.serializeWorkspaceSession(session);
  assert.equal((await store.read(id)).serialized,expected);
  const cold=dir+'-restart';
  await cp(dir,cold,{recursive:true});
  assert.equal((await open(cold).read(id)).serialized,expected);
  assert.deepEqual((await open(cold).readCheckpoint(id,saved.checkpoint.id)).workspace,workspace);
  await expectDamage(dir,store,anchor,replaceDigest,/checksum|chain/);
  await expectDamage(dir,store,anchor,null,/missing history store generation/);
  const reopened=createWorkspaceHistoryApi(open(cold));
  const current=await reopened.loadWorkspaceSession(id);
  const undo=await reopened.prepareHistoryAction(current,{workspaceId:id,expectedRevision:current.revision,requestId:'undo',action:{kind:'undo'}});
  const undone=await reopened.commitHistoryAction(current,undo);
  assert.equal(recordName(undone.session),'阶段'+(SNAPSHOT_INTERVAL-1));
});

test('two different requests against one revision publish a single winner',async t=>{
  const {dir,store,api,session}=await seed(t,1);
  const other=createWorkspaceHistoryApi(open(dir));
  const a=await plan(api,session,'left','左'),b=await plan(other,await other.loadWorkspaceSession(id),'right','右');
  const results=await Promise.allSettled([a(),b()]);
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  const winner=results.find(item=>item.status==='fulfilled').value;
  assert.match(results.find(item=>item.status==='rejected').reason.message,/stale|baseline changed/);
  const final=await store.inspect();
  assert.equal(final.record.sequence,2);
  assert.equal(final.inspection.receipts.length,2);
  assert.equal(recordName(final.inspection),winner.receipt.requestId==='left'?'左':'右');
});

test('simultaneous identical requests replay once and later retries return the newest state',async t=>{
  const {dir,store,api,session}=await seed(t,1);
  const peer=createWorkspaceHistoryApi(open(dir));
  const a=await plan(api,session,'shared','相同'),b=await plan(peer,await peer.loadWorkspaceSession(id),'shared','相同');
  const both=await Promise.all([a(),b()]);
  assert.deepEqual(both.map(item=>item.receipt.replayed).sort(),[false,true]);
  assert.ok(both.every(item=>item.receipt.committedRevision===2));
  assert.equal((await store.inspect()).record.sequence,2);
  const newer=await plan(api,both[0].session,'newer','最新');
  await newer();
  const replay=await b();
  assert.deepEqual(replay.receipt,{requestId:'shared',committedRevision:2,replayed:true});
  assert.equal(replay.session.revision,3);
  assert.equal(recordName(replay.session),'最新');
  assert.equal((await store.inspect()).record.sequence,3);
});

test('ordinary full v2 generations remain byte-identical when an editor continues with journal deltas',async t=>{
  const dir=await temporary(t),legacy=createWorkspaceHistoryApi();
  await mkdir(dir);
  const initial=await legacy.startWorkspaceSession(id,workspace);
  const first=await plan(legacy,initial,'legacy','已有编辑');
  const old=(await first()).session;
  const originals=[initial,old].map((session,sequence)=>JSON.stringify({
    format:'mailuo-node-workspace-history',version:2,sequence,workspaceId:id,documentId:workspace.id,
    serialized:legacy.serializeWorkspaceSession(session),checkpoints:[],metadataReceipts:[],
  })+'\n');
  for(const [n,text] of originals.entries()) await writeFile(path(dir,n),text,{flag:'wx'});
  const store=open(dir),api=createWorkspaceHistoryApi(store);
  const resume=await api.loadWorkspaceSession(id);
  assert.equal(recordName(resume),'已有编辑');
  const change=await plan(api,resume,'append','继续编辑');
  await change();
  assert.equal(JSON.parse(await readFile(path(dir,2))).kind,'delta');
  const publicStore=open(dir,false);
  const {record,inspection}=await publicStore.inspect();
  assert.equal(JSON.parse(record.serialized).version,2);
  assert.equal(inspection.revision,2);
  assert.equal(recordName(inspection),'继续编辑');
  assert.deepEqual(inspection.receipts.map(item=>item.requestId),['legacy','append']);
  for(const [n,text] of originals.entries()) assert.equal(await readFile(path(dir,n),'utf8'),text);
});

test('journal frames preserve exact JSON bytes and account for both compact and expanded cache views',async t=>{
  const {dir,store,api,session:initial}=await seed(t,1);
  await store.checkpoint({expectedRevision:1,requestId:'mark',name:'引用 "字节" 🟡'});
  const read=n=>readFile(path(dir,n));
  const measure=(record,image)=>{
    const metadata=JSON.stringify({...record,serialized:null});
    const expected=Buffer.byteLength(record.serialized)+Buffer.byteLength(metadata)+
      (image?Buffer.byteLength(JSON.stringify(image)):0);
    assert.equal(historyFootprint(record,image),expected);
  };
  const {record:anchor}=await store.inspect();
  measure(anchor);
  measure(anchor,packRecord(anchor).image);
  let session=initial;
  for(let n=3;n<=SNAPSHOT_INTERVAL+1;n++){
    const commit=await plan(api,session,'edit-'+n,'换行\n"引文" 🟡 '+n);
    session=(await commit()).session;
  }
  for(const n of [SNAPSHOT_INTERVAL,SNAPSHOT_INTERVAL+1]){
    const bytes=await read(n),{checksum,...body}=JSON.parse(bytes);
    assert.equal(body.kind,n===SNAPSHOT_INTERVAL?'snapshot':'delta');
    assert.equal(checksum,createHash('sha256').update(JSON.stringify(body)).digest('hex'));
    assert.deepEqual(bytes,Buffer.from(JSON.stringify({...body,checksum})+'\n'));
    const {record,image}=await readFrame(n,read);
    assert.equal(image.serialized.version,3);
    measure(record,image);
    if(n===SNAPSHOT_INTERVAL+1){
      const expanded=(await open(dir,false).inspect()).record;
      assert.equal(JSON.parse(expanded.serialized).version,2);
      assert.notEqual(expanded.serialized.length,record.serialized.length);
      measure(expanded,image);
      measure(expanded,packRecord(expanded).image);
    }
  }
});

test('one receipt inspection is reusable only for its own store, request and transaction',async t=>{
  const {dir,store,session}=await seed(t,2);
  const receipt=await store.inspectReceipt('fresh');
  assert.equal(receipt.recorded,false);
  assert.equal(open(dir).reuseRead(id,receipt),undefined);
  assert.equal(store.reuseRead(id,structuredClone(receipt)),undefined);
  assert.equal(store.reuseRead('other',receipt),undefined);
  const rejected=await store.inspectReceipt('old');
  assert.equal(store.reuseRead(id,rejected,'different'),undefined);
  assert.equal(store.reuseRead(id,rejected,'old'),undefined);
  assert.equal(store.reuseRead(id,await store.inspectReceipt('request-1')),undefined);
  // The digest, revision and payload supplied by callers are never consulted.
  Object.assign(receipt,{revision:71,digest:'0'.repeat(64),serialized:'invented'});
  const reads=[],reuse=[];
  const api=createWorkspaceHistoryApi({...store,
    read(...args){reads.push(args[0]);return store.read(...args)},
    reuseRead(...args){
      const snapshot=store.reuseRead(...args);
      if(snapshot)reuse.push(args[2]??'load');
      return snapshot;
    }});
  const loaded=await api.loadWorkspaceSession(id,receipt);
  assert.deepEqual(loaded,session);
  assert.equal(store.reuseRead(id,receipt),undefined);
  const request={workspaceId:id,requestId:'fresh',expectedRevision:session.revision,action:{kind:'undo'}};
  const prepared=await api.prepareHistoryAction(loaded,request);
  const result=await api.commitHistoryAction(loaded,prepared,receipt);
  assert.deepEqual(reads,[]);
  assert.deepEqual(reuse,['load','fresh']);
  assert.equal(recordName(result.session),'条目1');
  assert.equal(store.reuseRead(id,receipt,'fresh'),undefined);
  const replay=await api.commitHistoryAction(loaded,prepared,receipt);
  assert.deepEqual(replay.receipt,{requestId:'fresh',replayed:true,committedRevision:3});
  assert.deepEqual(reads,[id]);
  const live=await api.loadWorkspaceSession(id);
  const redo=await api.prepareHistoryAction(live,{...request,requestId:'redo',expectedRevision:3,action:{kind:'redo'}});
  assert.equal(recordName((await api.commitHistoryAction(live,redo)).session),'条目2');
  assert.deepEqual(reads,[id,id]);
  assert.deepEqual(reuse,['load','fresh','redo']);
});

test('publication rechecks every ancestor after a warm receipt even with a matching revision and length',async t=>{
  const {dir,store,api}=await seed(t,3);
  const receipt=await store.inspectReceipt('pending');
  const loaded=await api.loadWorkspaceSession(id,receipt);
  const pending=await plan(api,loaded,'pending','丢弃');
  const saved=await readFile(path(dir,1));
  await writeFile(path(dir,1),replaceDigest(saved));
  await assert.rejects(pending,/checksum|chain/);
  assert.equal((await readdir(dir)).length,4);
  await writeFile(path(dir,1),saved);
  assert.equal(recordName(await api.loadWorkspaceSession(id)),'条目3');
});

test('a different process may publish after inspection and still wins against a stale local plan',async t=>{
  const {dir,store,api}=await seed(t,2);
  const receipt=await store.inspectReceipt('pending');
  const loaded=await api.loadWorkspaceSession(id,receipt);
  const pending=await plan(api,loaded,'pending','丢弃');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  // A separate Node instance cannot invalidate the hint via module globals.
  await promisify(execFile)(process.execPath,['--input-type=module','-e',`
    import {createWorkspaceHistoryApi} from '${new URL('../../dist/workspace-commands/src/index.js',import.meta.url).href}';
    import {catalogHistory,createNodeWorkspaceHistoryStore,matchesCatalogHistory} from '${new URL('../../tools/workspace-history-node-store.mjs',import.meta.url).href}';
    const api=createWorkspaceHistoryApi(createNodeWorkspaceHistoryStore(process.argv[1],{compactHistory:true}));
    const current=await api.loadWorkspaceSession(process.argv[2]);
    const request={workspaceId:current.workspaceId,expectedRevision:2,requestId:'peer',action:{kind:'undo'}};
    await api.commitHistoryAction(current,await api.prepareHistoryAction(current,request));
  `,dir,id]);
  await assert.rejects(pending,/stale|baseline changed/);
  assert.equal((await readdir(dir)).length,4);
  const after=await store.inspect();
  assert.equal(recordName(after.inspection),'条目1');
  assert.equal(after.inspection.receipts.at(-1).requestId,'peer');
});

test('directory continuity excludes staging files, gaps and far-future generation numbers',async t=>{
  const {dir,store}=await seed(t,2);
  await writeFile(join(dir,'.write.tmp'),'in progress');
  assert.equal((await store.read(id)).revision,2);
  await writeFile(path(dir,Number.MAX_SAFE_INTEGER),'far future');
  await assert.rejects(store.read(id),/missing history store generation/);
  await rm(path(dir,Number.MAX_SAFE_INTEGER));
  await rename(path(dir,1),join(dir,'.partial.tmp'));
  await assert.rejects(store.read(id),/missing history store generation/);
  await mkdir(path(dir,1));
  await assert.rejects(store.read(id),/invalid history generation/);
});

test('a warm chain checks all files with bounded concurrency and drains reads before rejecting damage',async()=>{
  const values=Array.from({length:SNAPSHOT_INTERVAL},(_,i)=>Buffer.from('verified bytes #'+i));
  const chain=values.map((value,sequence)=>({sequence,digest:createHash('sha256').update(value).digest('hex')}));
  const tip=chain.length-1;
  const cached={record:{sequence:tip},chain};
  let active=0,peak=0;
  const seen=[];
  const read=async n=>{
    seen.push(n);active++;peak=Math.max(active,peak);
    await new Promise(resolve=>setImmediate(resolve));
    active--;return values[n];
  };
  assert.equal(await readFrame(tip,read,cached),cached);
  assert.equal(active,0);
  assert.ok(peak>1&&peak<=4);
  assert.deepEqual(seen.sort((a,b)=>a-b),chain.map(link=>link.sequence));
  values[0]=Buffer.from('modified');
  await assert.rejects(readFrame(tip,read,cached),/checksum|chain/);
  assert.equal(active,0);
});

test('short deltas can finish while the anchor is pending, without exceeding the read limit',async()=>{
  const values=Array.from({length:SNAPSHOT_INTERVAL},(_,i)=>Buffer.from('generation '+i));
  const chain=values.map((v,sequence)=>({sequence,digest:createHash('sha256').update(v).digest('hex')}));
  const tip=chain.length-1,cached={record:{sequence:tip},chain};
  const block=Promise.withResolvers(),seen=new Set();
  let active=0,peak=0;
  const pending=readFrame(tip,async n=>{
    assert.ok(!seen.has(n));seen.add(n);active++;peak=Math.max(active,peak);
    if(n===0)await block.promise;
    active--;return values[n];
  },cached);
  await new Promise(resolve=>setImmediate(resolve));
  const scheduled=seen.size,waiting=active;
  block.resolve();
  assert.equal(await pending,cached);
  assert.equal(scheduled,chain.length);
  assert.equal(waiting,1);assert.ok(peak<=4);assert.equal(active,0);
});

test('out-of-order read failures drain the pending anchor and preserve chain-order diagnostics',async()=>{
  const tip=7,bytes=Buffer.from('generation'),digest=createHash('sha256').update(bytes).digest('hex');
  const chain=Array.from({length:tip+1},(_,sequence)=>({sequence,digest}));
  const block=Promise.withResolvers(),cached={record:{sequence:tip},chain};
  let settled=false;
  const error=Error('anchor unreadable');
  const pending=readFrame(tip,async n=>{
    if(n===0){await block.promise;throw error;}
    if(n===2)throw Error('later failure');
    return bytes;
  },cached).then(()=>assert.fail('unexpected success'),reason=>{settled=true;return reason;});
  await new Promise(resolve=>setImmediate(resolve));
  const early=settled;block.resolve();
  assert.equal(await pending,error);
  assert.equal(early,false);
});

test('a compressed anchor can be reopened without earlier files and rejects malformed or oversized packed data',async t=>{
  const dir=await temporary(t),store=open(dir),api=createWorkspaceHistoryApi(store);
  const extra=JSON.parse('{"__proto__":{"keep":"扩展"},"z":123,"first":false}');
  extra.notes='一段足够长的历史记录。'.repeat(4000);
  let state=await api.startWorkspaceSession(id,{...workspace,extra});
  for(let i=1;i<=SNAPSHOT_INTERVAL+1;i++)state=(await(await plan(api,state,'pack-'+i,'项'+i))()).session;
  const saved=api.serializeWorkspaceSession(state);
  const n=SNAPSHOT_INTERVAL;
  const bytes=await readFile(path(dir,n)),frame=JSON.parse(bytes);
  assert.equal(frame.kind,'snapshot');
  assert.equal(frame.version,2);
  assert.equal(frame.codec,'deflate-raw');
  assert.ok(bytes.length<frame.rawLength);
  const read=seq=>readFile(path(dir,seq));
  const reopened=await readFrame(n+1,seq=>{assert.ok(seq>=n);return read(seq);});
  assert.equal(reopened.record.serialized,saved);
  const cold=dir+'-packed';
  await cp(dir,cold,{recursive:true});
  assert.equal((await open(cold).read(id)).serialized,saved);
  const {checksum,...body}=frame;
  const modified=changes=>{
    const next={...body,...changes};
    return Buffer.from(JSON.stringify({...next,checksum:createHash('sha256').update(JSON.stringify(next)).digest('hex')})+'\n');
  };
  const garbage=Buffer.concat([Buffer.from(body.data,'base64'),Buffer.of(1)]).toString('base64');
  for(const changes of [{version:3},{kind:'delta'},{codec:'unsupported'},{image:{}},{rawLength:2**31},
    {rawLength:body.rawLength+1},{rawLength:body.rawLength-1},{data:garbage},{data:body.data.slice(4)},
    {data:body.data+' '},{sessionDigest:'0'.repeat(64)}]){
    await assert.rejects(readFrame(n,async()=>modified(changes)));
  }
  await assert.rejects(readFrame(n,async()=>Buffer.from(JSON.stringify({...frame,checksum:'0'.repeat(64)}))),/checksum/);
});

test('external receipt bytes match complete UTF-8 encoding across appends, restarts, checkpoints and extensions',async t=>{
  const {store}=await seed(t,1);
  const {record}=await store.inspect();
  const index=createReceiptByteIndex(),estimate=createStoreHistoryFootprint(index.bytes);
  const compare=(receipts,checkpoints=[])=>{
    const next={...record,externalReceipts:receipts,checkpoints};
    for(const image of [undefined,packRecord(next).image]){
      const bytes=Buffer.byteLength(JSON.stringify({...next,serialized:null}))+Buffer.byteLength(next.serialized)
        +(image?Buffer.byteLength(JSON.stringify(image)):0);
      assert.equal(estimate(next,image),bytes);
    }
  };
  let items;
  const receipt=n=>({requestId:'请求 “'+n+'” 🧭\n"\\'+String.fromCharCode(0xd800+n),digest:'9'.repeat(64),committedRevision:n});
  for(let i=1;i<=24;i++){
    items=index.append(items,receipt(i));
    assert.equal(index.bytes(items),Buffer.byteLength(JSON.stringify(items))-2);
    assert.ok(Object.isFrozen(items)&&Object.isFrozen(items[i-1]));
    compare(items);compare(items,[{workspace,name:'检查点 '+i}]);
    if(i===12){
      items=JSON.parse(JSON.stringify(items));assert.equal(index.bytes(items),undefined);
      index.adopt(items);compare(items);
    }
  }
  const unknown=index.append(items,{...receipt(25),more:{note:'原文'}});
  index.adopt(unknown);assert.equal(index.bytes(unknown),undefined);
  compare(unknown);unknown.at(-1).more.note+='改变长度';compare(unknown);
  const next=index.append(unknown,receipt(26));assert.equal(index.bytes(next),undefined);compare(next);
  const saved={...record,externalReceipts:items};
  try{
    Object.defineProperty(Array.prototype,'toJSON',{value(){return 'changed';},configurable:true});
    assert.equal(estimate(saved),historyFootprint(saved));
  }finally{delete Array.prototype.toJSON;}
});

test('private checkpoint byte accounting matches full UTF-8 metadata at every publication',async t=>{
  const {store}=await seed(t,1);
  const {record}=await store.inspect();
  const estimate=createStoreHistoryFootprint();
  let checkpoints=[];
  const check=next=>{
    for(const image of [undefined,packRecord(next).image]){
      const bytes=Buffer.byteLength(JSON.stringify({...next,serialized:null}))+Buffer.byteLength(next.serialized)
        +(image?Buffer.byteLength(JSON.stringify(image)):0);
      assert.equal(estimate(next,image),bytes);
    }
  };
  for(let n=0;n<=24;n++){
    const current={...record,sequence:n+1,checkpoints,extra:{引用:'续写'.repeat(n)},externalReceipts:Array(n).fill({requestId:'记录 '+n})};
    check(current);
    check({...current,sequence:n+10,externalReceipts:[]});
    check(structuredClone(current));
    checkpoints=[...checkpoints,{name:'北方 🧭 "\n'+n,workspace,payload:{serialized:null,n}}];
  }
});

test('named snapshots share payloads only inside one verified generation and reopen as independent workspaces',async t=>{
  const {dir,store,api,session:initial}=await seed(t,0);
  const saved=[];
  let session=initial;
  const save=async n=>{
    const request={expectedRevision:session.revision,requestId:'author-'+n,name:'保存 “'+n+'” 🧭'};
    const {checkpoint,replayed}=await store.checkpoint(request);
    assert.equal(replayed,false);
    saved.push({request,checkpoint,expected:structuredClone(session.workspace)});
  };
  for(let n=0;n<19;n++){
    if(n>0&&n!==2)session=(await (await plan(api,session,'change-'+n,'记录 '+n+' · 🧭'))()).session;
    await save(n);
  }
  const latest=saved.length+session.revision;
  const body=JSON.parse(await readFile(path(dir,latest)));
  assert.equal(body.kind,'snapshot');
  // The last named snapshot is self-contained, even after a long sequence
  // of ordinary edits mixed with checkpoints. It reads no prior generation.
  const reads=[];
  const {record}=await readFrame(latest,n=>{reads.push(n);return readFile(path(dir,n));});
  assert.deepEqual(reads,[latest]);
  assert.equal(record.version,3);
  assert.ok(!Array.isArray(record.checkpoints[0].workspace));
  assert.ok(Array.isArray(record.checkpoints[1].workspace));
  assert.deepEqual(record.checkpoints[2].workspace,['same']);
  assert.ok(!Array.isArray(record.checkpoints[16].workspace));
  const cold=dir+'-with-checkpoints';
  await cp(dir,cold,{recursive:true});
  const reader=open(cold),cli=open(cold,false);
  await writeFile(path(cold,latest-1),'invalid old data');
  for(const client of [reader,cli]){
    const result=await client.inspect();
    assert.equal(result.record.version,2);
    assert.deepEqual(result.record.checkpoints.map(c=>c.workspace),saved.map(c=>c.expected));
    result.record.checkpoints[1].workspace.records[0].fields.name='mutable copy';
    assert.deepEqual(result.record.checkpoints[2].workspace,saved[2].expected);
    for(const {request,checkpoint,expected} of saved){
      const read=await client.readCheckpoint(id,checkpoint.id);
      assert.equal(read.digest,checkpoint.digest);
      assert.deepEqual(read.workspace,expected);
      const replay=await client.checkpoint(request);
      assert.equal(replay.replayed,true);
      assert.deepEqual(replay.checkpoint,checkpoint);
      assert.equal(replay.revision,session.revision);
    }
  }
  const engine=createWorkspaceHistoryApi(reader),loaded=await engine.loadWorkspaceSession(id);
  const {checkpoint,expected}=saved[10];
  const restore=await engine.prepareHistoryAction(loaded,{workspaceId:id,expectedRevision:loaded.revision,requestId:'restore-known',
    action:{kind:'restore-checkpoint',checkpointId:checkpoint.id,checkpointDigest:checkpoint.digest}});
  await cli.checkpoint({expectedRevision:loaded.revision,requestId:'note-in-cli',name:'编辑器预览后'});
  const restored=(await engine.commitHistoryAction(loaded,restore)).session;
  assert.deepEqual(restored.workspace,expected);
  const undo=await engine.prepareHistoryAction(restored,{workspaceId:id,expectedRevision:restored.revision,requestId:'undo-restoration',action:{kind:'undo'}});
  const undone=(await engine.commitHistoryAction(restored,undo)).session;
  assert.deepEqual(undone.workspace,session.workspace);
  assert.deepEqual((await cli.inspect()).inspection.workspace,session.workspace);
  assert.equal((await reader.summary()).checkpoints.length,saved.length+1);
});

test('a resealed snapshot must still verify reconstructed checkpoint identities, deltas and dates',async t=>{
  const {dir,store,api,session}=await seed(t,0);
  await store.checkpoint({expectedRevision:0,requestId:'seed',name:'起点'});
  await (await plan(api,session,'change','变化的字段'))();
  await store.checkpoint({expectedRevision:1,requestId:'next',name:'下一版'});
  const frame=JSON.parse(await readFile(path(dir,3)));
  assert.equal(frame.version,1);assert.equal(frame.image.version,3);
  assert.ok(Array.isArray(frame.image.checkpoints[1].workspace));
  for(const [change,reason] of [
    [image=>{image.checkpoints[1].workspace=['same'];},/checkpoint digest mismatch/],
    [image=>{image.checkpoints[1].workspace=['malformed'];},/invalid history JSON delta/],
    [image=>{image.checkpoints[0].workspace=['same'];},/invalid checkpoint base/],
    [image=>{image.version=2;},/invalid checkpoint base/],
    [image=>{image.checkpoints[1].createdAt='tomorrow';},/invalid checkpoint record/],
  ])await expectDamage(dir,store,3,bytes=>{
    const {checksum,...body}=JSON.parse(bytes);
    change(body.image);
    const fresh=createHash('sha256').update(JSON.stringify(body)).digest('hex');
    return Buffer.from(JSON.stringify({...body,checksum:fresh})+'\n');
  },reason);
});

test('concurrent large history checks cover every byte, EOF and a partial final chunk',async t=>{
  async function create(prefix){
    const dir=await temporary(t),store=open(dir),api=createWorkspaceHistoryApi(store);
    const session=await api.startWorkspaceSession(id,{...workspace,annotation:prefix.repeat(525000)});
    const proof=await catalogHistory(dir),source=path(dir,0),bytes=await readFile(source);
    assert.ok(bytes.length>1024*1024);assert.notEqual(bytes.length%(512*1024),0);
    assert.equal(proof.chain[0].digest,createHash('sha256').update(bytes).digest('hex'));
    return {store,dir,session,api,proof,source,bytes};
  }
  const a=await create('甲'),b=await create('🪐');
  const verify=item=>matchesCatalogHistory(item.dir,item.proof.chain);
  const overlap=()=>Promise.all([verify(a),verify(b),verify(a),verify(b)]);
  assert.deepEqual(await overlap(),[true,true,true,true]);
  for(const offset of [0,512*1024-1,512*1024,a.bytes.length-1]){
    const changed=Buffer.from(a.bytes);changed[offset]^=1;
    await writeFile(a.source,changed);
    assert.deepEqual(await overlap(),[false,true,false,true]);
  }
  for(const changed of [a.bytes.subarray(0,1024*1024),Buffer.concat([a.bytes,Buffer.from(' ')])]){
    await writeFile(a.source,changed);assert.equal(await verify(a),false);
  }
  await writeFile(a.source,a.bytes);
  const commit=await plan(a.api,a.session,'after-large-read','续写');
  const next=await commit();assert.equal(recordName(next.session),'续写');
  assert.equal(await verify(a),false);
  const bytes=Buffer.from(a.bytes);bytes[1024*1024]^=1;
  await writeFile(a.source,bytes);
  await assert.rejects(a.store.read(id),/checksum|chain/);
  await writeFile(a.source,a.bytes);assert.equal((await a.store.read(id)).revision,1);
});

test('a verified large anchor is never accepted after an in-place change, even on a warm publish',async t=>{
  const dir=await temporary(t),store=open(dir),api=createWorkspaceHistoryApi(store);
  const first=await api.startWorkspaceSession(id,{...workspace,annotation:'甲'.repeat(440000)});
  const session=(await (await plan(api,first,'one','修订一'))()).session;
  const pending=await plan(api,session,'two','修订二');
  const anchor=path(dir,0),original=await readFile(anchor);
  assert.ok(original.length>1024*1024);
  const proof=await catalogHistory(dir);
  assert.equal(proof.chain[0].sequence,0);
  // Even caller-modified catalogue data must not seed the private cache.
  const changed=Buffer.from(original);changed[512*1024]^=1;
  proof.chain[0].digest=createHash('sha256').update(changed).digest('hex');
  assert.equal(proof.chain[0].size,changed.length);
  assert.ok((await store.read(id)).revision===1);
  for(const bytes of [changed,original.subarray(0,-1),Buffer.concat([original,Buffer.from(' ')])]){
    await writeFile(anchor,bytes);
    await assert.rejects(store.read(id),/checksum|chain/);
    await writeFile(anchor,original);
    assert.equal((await store.read(id)).revision,1);
  }
  await writeFile(anchor,changed);
  await assert.rejects(pending,/checksum|chain/);
  assert.equal((await readdir(dir)).length,2);
  await writeFile(anchor,original);
  assert.equal(recordName((await (await plan(api,session,'three','恢复'))()).session),'恢复');
});
