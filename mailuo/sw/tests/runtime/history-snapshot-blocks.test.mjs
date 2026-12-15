import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import zlib from 'node:zlib';
import {syncBuiltinESMExports} from 'node:module';
import {Transform} from 'node:stream';
import {brotliCompressSync,brotliDecompressSync,constants} from 'node:zlib';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {allocateSnapshot,verifiedAnchor} from '../../tools/history-anchor.mjs';
import {packSnapshotBlocks,snapshotBlocks,unpackSnapshotBlocks} from '../../tools/history-snapshot-blocks.mjs';
import {prepareStoreFrame,readFrame,writeFrame,SNAPSHOT_INTERVAL} from '../../tools/history-journal.mjs';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const mib=1024*1024;
const previous={image:{},chain:[{sequence:SNAPSHOT_INTERVAL-1,digest:'0'.repeat(64)}]};
const annotation=JSON.parse('{"serialized":null,"a":"\\ud800","2":1,"__proto__":{"b":"🪐"}}');
function sample(value){
  const envelope={version:3,state:{extension:value},checksum:'7'.repeat(64)};
  const record={sequence:SNAPSHOT_INTERVAL,before:annotation,serialized:JSON.stringify(envelope),after:annotation};
  const inspection={digest:hash(record.serialized)};
  return {record,inspection,raw:Buffer.from(JSON.stringify({...record,serialized:envelope}))};
}
const prepare=(s,allocate)=>prepareStoreFrame(s.record,previous,s.inspection,undefined,allocate);
const unpack=bytes=>readFrame(SNAPSHOT_INTERVAL,async()=>bytes);
function reseal(body){
  const {checksum,...fields}=body;
  return Buffer.from(JSON.stringify({...fields,checksum:hash(JSON.stringify(fields))})+'\n');
}

test('the compact store packs large UTF-8 images independently of journal and session checksums',async()=>{
  const s=sample('引文🪐'.repeat(690001));
  let allocation;
  const stored=await prepare(s,size=>allocation=allocateSnapshot(size));
  const {bytes,chain}=stored,encoded=JSON.parse(bytes);
  assert.equal(encoded.version,3);
  assert.equal(encoded.kind,'snapshot');
  assert.equal(encoded.codec,'brotli');
  assert.equal(encoded.rawLength,s.raw.length);
  assert.ok(bytes.length<s.raw.length);
  assert.equal(encoded.data.length,4);
  const pieces=encoded.data.map(part=>brotliDecompressSync(Buffer.from(part,'base64')));
  assert.ok(Buffer.concat(pieces).equals(s.raw));
  assert.deepEqual(chain,[{sequence:SNAPSHOT_INTERVAL,digest:hash(bytes),size:bytes.length}]);
  assert.ok(reseal(encoded).equals(bytes));
  assert.deepEqual((await unpack(bytes)).record,s.record);
  assert.equal(bytes.buffer,allocation.buffer);
  // A compact snapshot may use a smaller prefix of an owned allocation.
  // It must never keep two independently writable handles to that allocation.
  const old=verifiedAnchor({size:allocation.length},allocation);
  assert.notEqual(allocateSnapshot(allocation.length,old).buffer,allocation.buffer);
  const plain=writeFrame(s.record,previous,s.inspection);
  assert.equal(JSON.parse(plain.bytes).version,1);
  assert.deepEqual((await unpack(plain.bytes)).record,s.record);
});

test('only the exact published prefix of an owned large allocation may be recycled',async()=>{
  const s=sample(randomBytes(mib).toString('base64')+'x'.repeat(3*mib));
  let allocation;
  const frame=await prepare(s,size=>allocation=allocateSnapshot(size));
  const {bytes,chain}=frame;
  assert.equal(JSON.parse(bytes).version,3);
  assert.ok(bytes.length>=mib&&bytes.length<allocation.length);
  const view=bytes.subarray(0),alias=verifiedAnchor(chain[0],view);
  assert.notEqual(allocateSnapshot(allocation.length,alias).buffer,bytes.buffer);
  const anchor=verifiedAnchor(chain[0],bytes);
  assert.equal(allocateSnapshot(allocation.length,anchor).buffer,bytes.buffer);
  assert.notEqual(allocateSnapshot(allocation.length,anchor).buffer,bytes.buffer);
});

test('reject malformed blocks even after a new outer checksum',async()=>{
  const {bytes}=await prepare(sample('🪐'.repeat(1100001)));
  const frame=JSON.parse(bytes);
  const [first,...rest]=frame.data;
  const head=Buffer.from(first,'base64');
  const expected=Math.ceil(frame.rawLength/4);
  const over=brotliCompressSync(Buffer.alloc(expected+1),{params:{[constants.BROTLI_PARAM_QUALITY]:0}});
  for(const changes of [
    {kind:'delta'},{image:null},{delta:null},{codec:'deflate-raw'},{rawLength:4*mib},{rawLength:32*mib+1},
    {rawLength:frame.rawLength-1},{rawLength:frame.rawLength+1},{rawLength:'4400000'},
    {data:{}},{data:rest},{data:[...frame.data,first]},{data:[null,...rest]},{data:['',...rest]},
    {data:[' '+first,...rest]},{data:[first+'====',...rest]},{data:[head.subarray(0,-2).toString('base64'),...rest]},
    {data:[Buffer.concat([head,Buffer.from([0])]).toString('base64'),...rest]},
    {data:[over.toString('base64'),...rest]},{data:['A'.repeat(2*mib),...rest]},
    {sessionDigest:'0'.repeat(64)},
  ])await assert.rejects(unpack(reseal({...frame,...changes})));
  const text=brotliDecompressSync(head);
  for(const start of [0xff,0x5d]){
    text[0]=start;
    const damaged=brotliCompressSync(text,{params:{[constants.BROTLI_PARAM_QUALITY]:0}});
    const content=reseal({...frame,data:[damaged.toString('base64'),...rest]});
    await assert.rejects(unpack(content),start===0xff?/UTF-8/:/JSON|unexpected/i);
  }
});

test('block compression has an inclusive input ceiling and never writes past the compact prefix',async()=>{
  const raw=Buffer.alloc(32*mib+1,43),destination=Buffer.alloc(mib,71);
  assert.equal(await packSnapshotBlocks({},destination,raw,80),undefined);
  assert.ok(destination.every(v=>v===71));
  const {end}=await packSnapshotBlocks({},destination,raw.subarray(0,-1),80);
  assert.ok(end>0&&end<destination.length-80);
  assert.ok(destination.subarray(end).every(v=>v===71));
  const frame=JSON.parse(destination.toString('ascii',0,end)+'}');
  assert.ok(unpackSnapshotBlocks(frame).equals(raw.subarray(0,-1)));
});

test('a compressed anchor can keep only its own storage when the raw image does not fit',async()=>{
  const s=sample(randomBytes(mib).toString('base64')+'x'.repeat(5*mib));
  const limit=2*mib;
  const first=await prepare(s,size=>allocateSnapshot(size,undefined,limit));
  const anchor=verifiedAnchor(first.chain[0],first.bytes,limit);
  assert.ok(anchor&&anchor.capacity<=limit&&anchor.capacity<s.raw.length);
  const second=await prepare(s,size=>allocateSnapshot(size,anchor,limit));
  assert.equal(second.bytes.buffer,first.bytes.buffer);
  assert.deepEqual((await unpack(second.bytes)).record,s.record);
});

test('a failed compression drains all readers, leaves the plain image intact and releases admission',async()=>{
  let calls=0,finished=0;
  const original=zlib.brotliCompress;
  let pack;
  try{
    zlib.brotliCompress=(input,options,done)=>{
      if(++calls===1){done(Error('codec unavailable'));return;}
      original(input,options,(err,data)=>{finished++;done(err,data);});
    };
    syncBuiltinESMExports();
    ({packSnapshotBlocks:pack}=await import('../../tools/history-snapshot-blocks.mjs?fault'));
  }finally{zlib.brotliCompress=original;syncBuiltinESMExports();}
  const raw=Buffer.alloc(5*mib,95),originalDigest=hash(raw);
  assert.equal(await pack({},raw,raw,80),undefined);
  assert.equal(finished,3);
  assert.equal(hash(raw),originalDigest);
  assert.ok(await pack({},raw,raw,80));
});

test('waiting for one snapshot proof leaves room for another document without unbounded admission',async()=>{
  const raw=Buffer.alloc(4*mib+4096,95);
  const ready=Promise.withResolvers(),proof=Promise.withResolvers();
  const first=packSnapshotBlocks(()=>{ready.resolve();return proof.promise;},undefined,raw,80);
  await ready.promise;
  const other=sample('B'.repeat(raw.length));
  try{
    const second=await prepare(other);
    assert.equal(JSON.parse(second.bytes).version,3);
    assert.deepEqual((await unpack(second.bytes)).record,other.record);
    // The still pending result counts against the same native output budget.
    assert.equal(snapshotBlocks(32*mib,Buffer.alloc(0),[{length:32*mib,copy(){}}],Buffer.alloc(0)),undefined);
  }finally{
    proof.resolve({sequence:1});
    const {frame,end}=await first;
    assert.deepEqual(unpackSnapshotBlocks(JSON.parse(frame.toString('ascii',0,end)+'}')),raw);
  }
  assert.ok(snapshotBlocks(32*mib,Buffer.alloc(0),[{length:32*mib,copy(){}}],Buffer.alloc(0)));
});

test('aborting rejected snapshot input settles even if a codec withholds its write callback',async()=>{
  const raw=Buffer.alloc(4*mib+8,121),gates=[],streams=[];
  const descriptor=Object.getOwnPropertyDescriptor(zlib,'createBrotliCompress');
  const abort=new AbortController();
  const data=()=>snapshotBlocks(raw.length,Buffer.alloc(0),[raw],Buffer.alloc(0));
  let pending;
  try{
    Object.defineProperty(zlib,'createBrotliCompress',{...descriptor,value(){
      const stream=new Transform({transform(chunk,encoding,done){gates.push(done);}});
      streams.push(stream);
      return stream;
    }});
    syncBuiltinESMExports();
    pending=packSnapshotBlocks(()=>assert.fail('cancelled proof reached header'),undefined,data(),80,undefined,abort.signal);
    assert.equal(gates.length,4);
    abort.abort();
    const result=await Promise.race([pending,new Promise(resolve=>setImmediate(()=>resolve('waiting')))]);
    assert.equal(result,undefined);
    assert.ok(streams.every(s=>s.destroyed));
    assert.ok(data());
  }finally{
    Object.defineProperty(zlib,'createBrotliCompress',descriptor);
    syncBuiltinESMExports();
    for(const stream of streams)stream.destroy();
    for(const release of gates)release(Error('released for cleanup'));
    await pending;
  }
  assert.ok(await packSnapshotBlocks({},undefined,data(),80));
});

test('streamed ranges tolerate empty blocks, exact boundaries, interrupted copies and high entropy',async()=>{
  const a=Buffer.alloc(mib+17,225),b=Buffer.alloc(mib+17,127);
  const data=Buffer.concat([a,b,a,b]);
  const make=parts=>snapshotBlocks(data.length,Buffer.alloc(0),parts,Buffer.alloc(0));
  assert.throws(()=>make([a,b]),/incomplete/);
  const copyFailure={length:a.length,copy(){throw Error('copy failed');}};
  assert.equal(await packSnapshotBlocks({},undefined,make([a,copyFailure,a,b]),80),undefined);
  const source=make([a,Buffer.alloc(0),b,a.subarray(0,7),a.subarray(7),b]);
  const {frame,end}=await packSnapshotBlocks({},undefined,source,80);
  assert.ok(unpackSnapshotBlocks(JSON.parse(frame.toString('ascii',0,end)+'}')).equals(data));
  const noise=randomBytes(data.length);
  const digest=hash(noise);
  assert.equal(await packSnapshotBlocks({},undefined,make([noise]),80),undefined);
  assert.equal(hash(noise),digest);
});

test('previously measured Unicode blocks can straddle compression lanes without another size scan',async()=>{
  const before=Buffer.from('['),after=Buffer.from(']'),unit='甲乙𠮷😀𠮷';
  const text=unit.repeat(8192),length=Buffer.byteLength(text);
  assert.equal(text.length,64*1024);
  const parts=Array.from({length:41},()=>Object.freeze({text,length}));
  const raw=Buffer.from('['+text.repeat(parts.length)+']');
  const measure=Buffer.byteLength;
  let source;
  try{
    Buffer.byteLength=function(value,...args){
      if(value===text)assert.fail('immutable block was measured again');
      return measure.call(this,value,...args);
    };
    source=snapshotBlocks(raw.length,before,parts,after);
  }finally{
    Buffer.byteLength=measure;
  }
  const {frame,end}=await packSnapshotBlocks({},undefined,source,80);
  assert.deepEqual(unpackSnapshotBlocks(JSON.parse(frame.toString('ascii',0,end)+'}')),raw);
  assert.throws(()=>snapshotBlocks(raw.length+1,before,parts,after),/incomplete/);
});

test('large uncached strings stream without a second full UTF-8 image, even across a split scalar',async()=>{
  const before=Buffer.from('{"note":"'),after=Buffer.from('"}');
  for(const text of [
    '0aBC/+=='.repeat(mib),
    'a'.repeat(16*1024-1)+'🖋'+'校🪐文'.repeat(mib)+'\ud800',
    '𠮷'.repeat(2*mib+1)+'甲乙',
  ]){
    const raw=Buffer.concat([before,Buffer.from(text),after]);
    const original=Buffer.from;
    let allocated=0,packed;
    try{
      Buffer.from=function(input,...args){
        const bytes=original.call(Buffer,input,...args);
        if(typeof input==='string')allocated+=bytes.length;
        return bytes;
      };
      const blocks=snapshotBlocks(raw.length,before,['',text,''],after);
      packed=await packSnapshotBlocks({},undefined,blocks,80);
    }finally{Buffer.from=original;}
    assert.ok(packed);
    const {frame,end}=packed;
    const restored=unpackSnapshotBlocks(JSON.parse(frame.toString('ascii',0,end)+'}'));
    assert.ok(restored.equals(raw));
    assert.ok(allocated<64*1024,'encoding allocated '+allocated+' bytes for contiguous copies of string parts');
  }
});

test('plain or small snapshots preserve their exact encoding and concurrent publications own their input',async()=>{
  const random=sample(randomBytes(3300000).toString('base64'));
  const plain=writeFrame(random.record,previous,random.inspection);
  assert.ok((await prepare(random)).bytes.equals(plain.bytes));
  for(const size of [32,160000,4*mib-sample('').raw.length]){
    const s=sample('x'.repeat(size));
    assert.ok((await prepare(s)).bytes.equals(writeFrame(s.record,previous,s.inspection).bytes));
  }
  const a=sample('a'.repeat(4*mib+1)),b=sample('乙'.repeat(1500000));
  const [left,right]=await Promise.all([prepare(a),prepare(b)]);
  assert.equal(JSON.parse(left.bytes).version,3);
  assert.equal(JSON.parse(right.bytes).version,1);
  assert.deepEqual((await unpack(left.bytes)).record,a.record);
  assert.deepEqual((await unpack(right.bytes)).record,b.record);
});

test('a real large checkpoint and its child survive cold reopen and reject changes to the parent',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-packed-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'source');
  const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
  workspace.opaque={description:'资料🪐'.repeat(235000)};
  const store=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  const api=createWorkspaceHistoryApi(store),id='packed-anchor';
  let session=await api.startWorkspaceSession(id,workspace);
  async function rename(name){
    const value=structuredClone(session.workspace.records.find(r=>r.id==='a'));
    value.fields.name=name;
    const prepared=await api.prepareHistoryAction(session,{workspaceId:id,expectedRevision:session.revision,requestId:name,
      action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:value.revision??0,value}]}});
    session=(await api.commitHistoryAction(session,prepared)).session;
  }
  await store.checkpoint({requestId:'first',name:'原稿',expectedRevision:0});
  await rename('改名');
  // The second checkpoint can encode the difference from the first.
  await store.checkpoint({requestId:'second',name:'修订稿',expectedRevision:1});
  const anchor=join(dir,'0000000000000003.json'),bytes=await readFile(anchor);
  assert.equal(JSON.parse(bytes).version,3);
  await rename('续写');
  const saved=(await store.inspect()).record;
  const copy=join(root,'cold');
  await cp(dir,copy,{recursive:true});
  assert.deepEqual((await createNodeWorkspaceHistoryStore(copy,{compactHistory:true}).inspect()).record,saved);
  // A process that never saw the live writer must restore the same session
  // and export it without a dependency on a compressed parent generation.
  const module=new URL('../../tools/workspace-history-node-store.mjs',import.meta.url);
  const script=`import {historyForRollback} from ${JSON.stringify(module.href)};
    import {createHash} from 'node:crypto';
    const {record,revision,sourceSequence}=await historyForRollback(process.argv[1]);
    console.log(JSON.stringify([record.sequence,sourceSequence,revision,record.checkpoints.length,
      createHash('sha256').update(JSON.stringify(record)).digest('hex')]));`;
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',script,dir]);
  assert.deepEqual(JSON.parse(stdout),[0,4,2,2,hash(JSON.stringify({...saved,sequence:0}))]);
  const changed=Buffer.from(bytes);changed[Math.floor(changed.length/2)]^=1;
  await writeFile(anchor,changed);
  await assert.rejects(store.inspect(),/checksum|chain/);
  await writeFile(anchor,bytes);
  assert.deepEqual((await store.inspect()).record,saved);

  // Two real handles contend for a single checkpoint generation, with
  // identical request contents. The loser can only replay the winner.
  const second=createNodeWorkspaceHistoryStore(dir,{compactHistory:true});
  const request={requestId:'contended',name:'最后一版',expectedRevision:2};
  const replies=await Promise.all([store.checkpoint(request),second.checkpoint(request)]);
  assert.deepEqual(replies.map(r=>r.replayed).sort(),[false,true]);
  assert.deepEqual(replies[0].checkpoint,replies[1].checkpoint);
  const published=(await store.inspect()).record;
  assert.equal(published.sequence,5);
  assert.equal(published.checkpoints.length,3);
  assert.equal(published.serialized,saved.serialized);
  const fresh=join(root,'after-race');
  await cp(dir,fresh,{recursive:true});
  assert.deepEqual((await createNodeWorkspaceHistoryStore(fresh,{compactHistory:true}).inspect()).record,published);
});
