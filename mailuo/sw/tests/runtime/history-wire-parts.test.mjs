import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCompactWriter} from '../../dist/workspace-commands/src/history-wire.js';
import {createWireParts} from '../../dist/workspace-commands/src/history-wire-parts.js';
import {digestHistoryWire} from '../../dist/workspace-commands/src/workspace-validation.js';
const hash=text=>createHash('sha256').update(text).digest('hex');

async function equalBytes(expected,parts){
  assert.ok(Object.isFrozen(parts));
  assert.equal(parts.join(''),expected);
  assert.deepEqual(Buffer.concat(parts.map(part=>Buffer.from(part))),Buffer.from(expected));
  const actual=await digestHistoryWire(parts);
  assert.equal(actual.bytes,Buffer.byteLength(expected));
  assert.equal(actual.value,hash(expected));
}

test('a cold wire span keeps UTF-8 scalars intact at block boundaries',async()=>{
  const source='x'.repeat(16383)+'𠮷'+'y'.repeat(16383)+'🪐'+'后'.repeat(41000);
  const builder=createWireParts(source);
  builder.span(0,source.length);
  const {text,parts}=builder.finish(1024*1024);
  assert.equal(text,source);assert.ok(parts.length>=2);
  await equalBytes(source,parts);
});

test('successive publications preserve ordered opaque JSON, shifted spans and exact digests',async()=>{
  const writer=createCompactWriter(),shared=Object.freeze(JSON.parse('{"r":"\\ud800","__proto__":0,"10":1,"2":2}'));
  const rows=Array.from({length:260},(_,i)=>Object.freeze({id:i,text:'𠮷 文😀'.repeat(80),shared}));
  let base={state:{},serialized:''};
  for(let i=0;i<48;i++){
    const change=(i*113)%rows.length;
    const changed=Object.freeze({text:'a"\\\n'.repeat(i*12+1),id:change,shared});
    const records=Object.freeze(rows.with(change,changed));
    const workspace=Object.freeze(i%3?{shared,records}:{records,shared});
    const past=Object.freeze(rows.slice(0,130+i%15));
    const receipts=Object.freeze(rows.slice(3,i+20));
    const fields=i%2?{workspace,past,receipts}:{receipts,past,workspace};
    const envelope=Object.freeze({version:3,state:Object.freeze(fields),checksum:'x'.repeat(64)});
    const owner={},stream={limit:1024*1024};
    // Break the exact predecessor on one pass, then use the new valid owner.
    const candidate=i===17?{...base,serialized:'!'+base.serialized.slice(1)}:base;
    const text=writer(envelope,owner,candidate,undefined,stream);
    const expected=JSON.stringify(envelope);
    assert.equal(text,expected);assert.ok(stream.parts.length<=256);
    await equalBytes(expected,stream.parts);
    base={state:owner,serialized:text};
  }
});

test('tiny and over-budget publications keep the full text path',()=>{
  const writer=createCompactWriter();
  for(const length of [1,120000]){
    const item=Object.freeze({x:'文'.repeat(length)});
    const envelope={version:3,state:Object.freeze({workspace:item})};
    const stream={limit:65536};
    const text=writer(envelope,{}, {state:{},serialized:''},undefined,stream);
    assert.equal(text,JSON.stringify(envelope));assert.equal(stream.parts,undefined);
  }
});

test('large native and Web Crypto digests agree with the complete ordered UTF-8 input',async()=>{
  const builtin=process.getBuiltinModule;
  let fallback;
  try{
    process.getBuiltinModule=undefined;
    fallback=await import('../../dist/workspace-commands/src/workspace-validation.js?wire-fallback');
  }finally{process.getBuiltinModule=builtin;}
  assert.equal(fallback.historyWireLimit(),0);
  for(const size of [31,200000,1200000]){
    const parts=['{"name":"','汉𠮷🪐'.repeat(size),'","opaque":"\\ud800"}'];
    const raw=parts.join(''),expected={bytes:Buffer.byteLength(raw),value:hash(raw)};
    for(const digest of [digestHistoryWire,fallback.digestHistoryWire]){
      const copy=parts.slice(),pending=digest(copy);copy[1]='later';
      assert.deepEqual(await pending,expected);
    }
  }
});
