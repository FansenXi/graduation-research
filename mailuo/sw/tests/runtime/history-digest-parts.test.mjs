import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {digestHistoryParts as native} from '../../dist/workspace-commands/src/workspace-validation.js';

const builtin=process.getBuiltinModule;
process.getBuiltinModule=undefined;
let fallback;
try{({digestHistoryParts:fallback}=await import('../../dist/workspace-commands/src/workspace-validation.js?parts-web-fallback'));}
finally{process.getBuiltinModule=builtin;}
const bytes=parts=>Buffer.concat(parts.map(part=>typeof part==='number'?Buffer.from([part]):Buffer.from(part)));
const sha=data=>createHash('sha256').update(data).digest('hex');

test('fragmented canonical input hashes to its exact concatenated bytes',async()=>{
  const encoder=new TextEncoder(),big=new Uint8Array(70_000).map((_,i)=>i%251);
  const cases=[[],[91,93],[encoder.encode('中文\ud800'),44,encoder.encode('😀\\"')],
    [123,...Array.from({length:40_000},(_,i)=>i%256),125],
    [encoder.encode('prefix'),big.subarray(1),44,encoder.encode('尾')],
    [encoder.encode('before'),new Uint8Array(1024*1024+1).fill(255),93]];
  for(const parts of cases){
    const input=bytes(parts),expected=sha(input);
    assert.equal(await native(parts,input.length),expected);
    assert.equal(await fallback(parts,input.length),expected);
  }
});

test('fragmented hashing captures bytes before yielding',async()=>{
  for(const hash of [native,fallback]){
    for(const size of [3,70_000,1024*1024+1]){
      const part=new Uint8Array(size).fill(3),parts=[91,part,93],expected=sha(bytes(parts));
      const pending=hash(parts,size+2);part.fill(255);
      assert.equal(await pending,expected);
    }
  }
});

test('native fragments and the oversized fallback hash the same captured content at the byte limit',async()=>{
  const limit=16*1024*1024;
  for(const size of [limit-1,limit,limit+1]){
    const block=new Uint8Array(size-2).fill(37),parts=[91,block,93];
    const expected=createHash('sha256').update('[').update(block).update(']').digest('hex');
    const pending=native(parts,size);
    block.fill(59);
    assert.equal(await pending,expected);
  }
});

test('large private session digests retain their fragments across the Web Crypto threshold',async t=>{
  if(!process.getBuiltinModule)return;
  const {createPrivateHistoryDigest,prepareHistoryWire,historyWireLimit,reopenedWireBytes}=
    await import('../../dist/workspace-commands/src/workspace-validation.js');
  const limit=16*1024*1024;
  const raw='𠮷语'.repeat(Math.ceil(limit/7));
  const chunks=Object.freeze([raw,'🍎','\n']);
  const size=Buffer.byteLength(chunks.join(''));
  assert.ok(raw.length<limit&&size>limit);
  const expected=sha(chunks.join('')),block=Buffer.from(raw);
  const digest=t.mock.method(crypto.subtle,'digest');
  const canonical=createPrivateHistoryDigest();
  assert.equal(await canonical([block,Buffer.from('🍎'),10],size),expected);
  const ordered=await prepareHistoryWire(chunks,raw.length+3);
  assert.equal(ordered.bytes,size);
  assert.equal(await ordered.value,expected);
  assert.equal(digest.mock.callCount(),0);
  assert.equal(reopenedWireBytes(chunks.join('')),size);
  assert.ok(historyWireLimit()>limit);
  // The mutable, public hashing API still captures bytes before yielding.
  const pending=native([block],block.length),before=sha(block);
  block.fill(0);
  assert.equal(await pending,before);
});

test('a private history can extend and alternate verified SHA prefixes without changing any canonical digest',async()=>{
  const {createPrivateHistoryDigest}=await import('../../dist/workspace-commands/src/workspace-validation.js');
  const local=createPrivateHistoryDigest(),independent=createPrivateHistoryDigest();
  const big=new Uint8Array(1100000).fill(0x35);
  const a=Buffer.from('前段'),b=Buffer.from('后段');
  async function check(header,blocks,tail,compute=local){
    const head=Buffer.from(header),parts=[head,91,...blocks,93,44,Buffer.from(tail)];
    const input=bytes(parts);
    const prefix={start:2,end:2+blocks.length,headBytes:head.length+1};
    assert.equal(await compute(parts,input.length,prefix),sha(input));
  }
  await check('甲',[big],'一');
  await check('甲',[big,44,a],'二');
  await check('乙',[big,44,a],'三');
  await check('甲',[big,44,a,44,b],'四');
  await check('甲',[big,44,b,44,a],'五');
  await check('甲',[big,45,b,44,a],'六');
  await check('甲',[big,45,b,44,a],'七',independent);
  await check('超长标题'.repeat(500),[big,45,b,44,a],'八');
  const different=big.slice();different[800000]++;
  await check('甲',[different,45,b,44,a],'九');
  await check('甲',[different,45,b,44,a],'十');
  // Caller-owned arrays never consult the private prefix index.
  different[300000]++;
  assert.equal(await native([different],different.length),sha(different));
});

test('prefix reuse requires the same complete groups and exact preceding bytes',async()=>{
  const {createHistoryPrefixIndex}=await import('../../dist/workspace-commands/src/history-hash-prefix.js');
  const lookup=createHistoryPrefixIndex(),a=Buffer.from('前段'),b=Buffer.from('后段');
  const pass=(head,blocks)=>lookup([Buffer.from(head),...blocks,93],{start:1,end:blocks.length+1,headBytes:Buffer.byteLength(head)});
  const first=pass('甲',[a,44,b]);
  assert.equal(first.resume,0);
  first.save('first');
  assert.equal(pass('乙',[a,44,b]).resume,0);
  assert.equal(pass('甲',[a,45,b]).resume,0);
  assert.equal(pass('甲',[a,44,Buffer.from(b)]).resume,0);
  assert.equal(pass('甲',[b,44,a]).resume,0);
  const extended=pass('甲',[a,44,b,44,a]);
  assert.equal(extended.hash,'first');
  assert.equal(extended.resume,4);
  assert.equal(extended.saveAt,6);
  extended.save('longer');
  assert.equal(pass('甲',[a,44,b]).resume,0);
  pass('乙',[a]).save('second');
  pass('丙',[a]).save('third');
  assert.equal(pass('甲',[a,44,b,44,a]).resume,0);
  assert.equal(pass('甲'.repeat(2000),[a]),undefined);
  assert.equal(pass('甲',Array(513).fill(b)),undefined);
});
