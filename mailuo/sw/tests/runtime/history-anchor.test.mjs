import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {allocateSnapshot,verifiedAnchor} from '../../tools/history-anchor.mjs';
import {largeFileDigest} from '../../tools/file-digest.mjs';
import {hashBytes,readFrame,writeFrame,SNAPSHOT_INTERVAL} from '../../tools/history-journal.mjs';
import {borrowedHistorySpace,canExpandHistoryCache,historyCacheReserve,historyGraphLimit,normalHistorySpace,largeHistorySpace,planHistorySpace} from '../../dist/workspace-commands/src/history-cache-space.js';

const mib=1024*1024;
async function scratch(t){
  const dir=await mkdtemp(join(tmpdir(),'mailuo-anchor-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return join(dir,'snapshot');
}

test('an exact comparison keeps the old snapshot alive until both readers finish',async t=>{
  const path=await scratch(t),size=5*mib+123;
  const bytes=allocateSnapshot(size);
  bytes.fill(43);
  await writeFile(path,bytes);
  const anchor=verifiedAnchor({size},bytes);
  const read=anchor.matches(path),missing=anchor.matches(path+'.missing');
  assert.notEqual(allocateSnapshot(size+8,anchor).buffer,bytes.buffer);
  await assert.rejects(missing,{code:'ENOENT'});
  assert.equal(await read,true);
  const next=allocateSnapshot(size+8,anchor);
  assert.equal(next.buffer,bytes.buffer);
  assert.equal(next.length,size+8);
  next.fill(99);
  assert.equal(anchor.matches(path),undefined);
  assert.notEqual(allocateSnapshot(size,anchor).buffer,bytes.buffer);
  assert.equal((await readFile(path))[0],43);
});

test('cold, mismatched and oversized snapshots cannot provide writable storage',()=>{
  const size=5*mib+1,raw=Buffer.alloc(size);
  const cold=verifiedAnchor({size},raw);
  assert.notEqual(allocateSnapshot(size,cold).buffer,raw.buffer);
  assert.equal(verifiedAnchor({size:size-1},raw),undefined);
  assert.equal(allocateSnapshot(12*mib+1),undefined);
  assert.equal(allocateSnapshot(mib-1),undefined);
  const bounded=allocateSnapshot(12*mib-1);
  assert.equal(bounded.buffer.byteLength,12*mib);
  const anchor=verifiedAnchor({size:bounded.length},bounded);
  assert.notEqual(allocateSnapshot(size,anchor).buffer,bounded.buffer);
  assert.equal(allocateSnapshot(bounded.length-7,anchor).buffer,bounded.buffer);
});

test('larger byte caches use space left after retaining verified history, with the same aggregate limit',()=>{
  const sum=space=>Object.values(space).reduce((a,b)=>a+b,0);
  assert.equal(historyGraphLimit+sum(normalHistorySpace),94*mib);
  assert.equal(historyGraphLimit-historyCacheReserve+sum(largeHistorySpace),94*mib);
  assert.equal(canExpandHistoryCache(historyGraphLimit,normalHistorySpace.ordered),false);
  assert.equal(canExpandHistoryCache(historyCacheReserve-1,13*mib),false);
  assert.equal(canExpandHistoryCache(historyCacheReserve,13*mib),true);
  const limit=largeHistorySpace.anchor,size=limit-1;
  assert.equal(allocateSnapshot(size),undefined);
  assert.equal(allocateSnapshot(limit+1,undefined,2*limit),undefined);
  const bytes=allocateSnapshot(size,undefined,limit);
  assert.equal(bytes.buffer.byteLength,limit);
  assert.equal(verifiedAnchor({size},bytes),undefined);
  const anchor=verifiedAnchor({size},bytes,limit);
  assert.equal(anchor.capacity,limit);
  assert.equal(allocateSnapshot(size-5,anchor,limit).buffer,bytes.buffer);
});

test('large ordered and canonical streams share the same bounded memory with compressed anchors',()=>{
  for(const available of [0,1,mib-1,mib,5*mib+31,historyCacheReserve-1,historyCacheReserve,historyGraphLimit]){
    for(const bytes of [1,8*mib,9*mib,13*mib,13*mib+1,15*mib,22*mib,32*mib,128*mib]){
      const space=planHistorySpace(available,bytes);
      const borrowed=borrowedHistorySpace(space);
      assert.ok(Object.isFrozen(space));
      assert.ok(borrowed>=0&&borrowed<=available&&borrowed<=historyCacheReserve);
      assert.ok(space.ordered>=4*mib&&space.anchor<=largeHistorySpace.anchor);
      assert.equal(historyGraphLimit-borrowed+space.canonical+space.ordered+space.anchor,94*mib);
      if(bytes>13*mib)assert.ok(space.canonical>=20*mib&&space.anchor<=6*mib);
    }
  }
  assert.deepEqual(planHistorySpace(historyCacheReserve,16*mib),{canonical:20*mib,ordered:16*mib,anchor:6*mib});
  assert.equal(planHistorySpace(historyCacheReserve,12*mib),largeHistorySpace);
  assert.equal(planHistorySpace(historyCacheReserve,4*mib),normalHistorySpace);
});

test('a discarded successor cannot hide replacement of the last published file, even at the same length',async t=>{
  const path=await scratch(t),size=5*mib+123,bytes=allocateSnapshot(size);
  bytes.fill(1);
  const item={sequence:16,size,digest:hashBytes(bytes)};
  const anchor=verifiedAnchor(item,bytes);
  await writeFile(path,bytes);
  const cached={chain:[item],record:{sequence:item.sequence}};
  const verify=()=>readFrame(item.sequence,()=>readFile(path),cached,{
    cachedOnly:true,matchesAnchor:entry=>anchor.matches(path),verifyLarge:(_,length)=>largeFileDigest(path,length),
  });
  const abandoned=allocateSnapshot(size,anchor);
  assert.equal(abandoned.buffer,bytes.buffer);
  abandoned.fill(2);
  assert.equal(await verify(),cached);
  await writeFile(path,abandoned);
  assert.equal(await verify(),undefined);
});

test('reused storage produces the same complete JSON and file digest as a fresh snapshot',async()=>{
  const previous={image:{},chain:[]};
  let owner,buffer;
  for(const [i,tail] of ['first','second 🪐','x'].entries()){
    const sequence=(i+1)*SNAPSHOT_INTERVAL;
    const serialized=JSON.stringify({version:3,state:{workspace:{body:'中'.repeat(1450000),tail},opaque:{serialized:null}}});
    const record={sequence,serialized,workspaceId:'test',extra:{tag:'引文'}};
    const inspection={digest:hashBytes(serialized)};
    const frame=writeFrame(record,previous,inspection,undefined,size=>allocateSnapshot(size,owner));
    const reference=writeFrame(record,previous,inspection);
    assert.equal(frame.bytes.length,reference.bytes.length);
    assert.ok(frame.bytes.equals(reference.bytes));
    assert.deepEqual(frame.chain,reference.chain);
    assert.equal(frame.chain[0].digest,hashBytes(frame.bytes));
    assert.equal((await readFrame(sequence,async()=>frame.bytes)).record.serialized,serialized);
    if(buffer)assert.equal(buffer,frame.bytes.buffer);
    buffer=frame.bytes.buffer;
    owner=verifiedAnchor(frame.chain[0],frame.bytes);
  }
});
