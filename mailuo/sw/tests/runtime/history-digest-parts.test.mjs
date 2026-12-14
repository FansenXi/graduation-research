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
