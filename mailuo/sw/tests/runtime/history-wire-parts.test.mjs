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

test('unchanged medium spans stay independent of the edited text on either side',async()=>{
  const text='汉𠮷语'.repeat(800),stable=JSON.stringify({text});
  let source=Array(9).fill(stable).join(','),parts;
  for(let i=0;i<5;i++){
    const buffer=createWireParts(source,parts);
    const replacement=JSON.stringify({name:'修改 🪐 '+i});
    let expected='',from=0;
    for(let k=0;k<9;k++){
      const header=(k?',':'')+replacement+',';
      buffer.append(header);
      const start=source.indexOf(stable,from);
      assert.ok(start>=from);from=start+stable.length;
      buffer.span(start,start+stable.length);
      expected+=header+stable;
    }
    const next=buffer.finish(1024*1024);
    assert.equal(next.text,expected);
    await equalBytes(expected,next.parts);
    assert.equal(next.parts.filter(part=>part===stable).length,9);
    source=next.text;parts=next.parts;
  }
});

test('thousands of short shared ranges cannot exhaust the ordered block index',async()=>{
  const row='𠮷'.repeat(700),source=(row+'-').repeat(1800);
  const buffer=createWireParts(source);
  for(let i=0;i<source.length;i+=row.length+1){
    buffer.span(i,i+row.length);buffer.append('!');
  }
  const {text,parts}=buffer.finish(8*1024*1024);
  assert.equal(text,(row+'!').repeat(1800));
  assert.ok(parts&&parts.length<512);
  await equalBytes(text,parts);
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

test('ordered hashing reuses only exact immutable UTF-8 blocks, including duplicates and reordered spans',async()=>{
  const block='跨层引用 🪐'.repeat(1600),edit=block.slice(0,-2)+'🚀';
  const original=TextEncoder.prototype.encode;
  const count=new Map();
  TextEncoder.prototype.encode=function(text){
    if(text===block||text===edit)count.set(text,(count.get(text)??0)+1);
    return original.call(this,text);
  };
  try{
    const first=Object.freeze(['[',block,',',block,']']);
    await equalBytes(first.join(''),first);
    const second=Object.freeze([edit,'|',block,'|',edit]);
    await equalBytes(second.join(''),second);
    const next=Object.freeze([block,edit]);
    await equalBytes(next.join(''),next);
    // The public mutable input can change even between repeated calls.
    const draft=[block,'?'];
    const before=digestHistoryWire(draft);
    draft[0]=edit;
    assert.equal((await before).value,hash(block+'?'));
    assert.equal((await digestHistoryWire(draft)).value,hash(edit+'?'));
    if(typeof process.getBuiltinModule==='function'){
      assert.equal(count.get(block),1);
      assert.equal(count.get(edit),1);
    }
    assert.equal(first[1],block);
  }finally{TextEncoder.prototype.encode=original;}
});

test('a long multilingual wire image can switch projects, roll the byte budget and return exactly',async()=>{
  const blocks=Array.from({length:290},(_,i)=>i+'汉🪐'.repeat(5500));
  const ascii='x'.repeat(64*1024);
  for(const image of [blocks,blocks.slice().reverse(),[ascii,blocks[2],ascii],blocks,
    [...blocks,...blocks.slice(0,80)].reverse()]){
    const frozen=Object.freeze(image);
    const expected=frozen.join('');
    assert.deepEqual(await digestHistoryWire(frozen),{bytes:Buffer.byteLength(expected),value:hash(expected)});
  }
});
