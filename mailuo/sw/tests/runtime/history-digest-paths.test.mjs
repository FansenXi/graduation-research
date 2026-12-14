import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {digest as native} from '../../dist/workspace-commands/src/workspace-validation.js';

// Load a fresh copy with the Node-only facility unavailable, as in browsers
// and older Node releases. Both implementations must hash the same bytes.
const getBuiltinModule=process.getBuiltinModule;
process.getBuiltinModule=undefined;
let fallback;
try{({digest:fallback}=await import('../../dist/workspace-commands/src/workspace-validation.js?webcrypto-fallback'));}
finally{process.getBuiltinModule=getBuiltinModule;}
const expected=value=>createHash('sha256').update(value).digest('hex');

test('native and Web Crypto history digests agree on UTF-8 and byte views',async()=>{
  const all=new Uint8Array([99,0,1,127,128,255,20,33,88]);
  const values=['','abc','中文\n\\"\u2028','x\ud800y\udc00z','😀',all.subarray(1,8),
    '甲'.repeat(1024*1024+1)];
  for(const value of values){
    assert.equal(await native(value),expected(value));
    assert.equal(await fallback(value),expected(value));
  }
});

test('digest captures the input bytes before yielding',async()=>{
  for(const hash of [native,fallback]){
    const data=new Uint8Array([1,2,3,4]),want=expected(data);
    const pending=hash(data);
    data.fill(255);
    assert.equal(await pending,want);
  }
});
