import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCompactWriter} from '../../dist/workspace-commands/src/history-wire.js';
import {createWireParts,maxWireParts} from '../../dist/workspace-commands/src/history-wire-parts.js';
import {digestHistoryWire,historyWireLimit,resizeHistoryWireCache,retainHistoryWire,snapshotWireParts} from '../../dist/workspace-commands/src/workspace-validation.js';
import {normalHistorySpace} from '../../dist/workspace-commands/src/history-cache-space.js';
const hash=text=>createHash('sha256').update(text).digest('hex');

test('a bounded byte cache remembers the exact length of unencoded blocks but never trusts their positions',async()=>{
  if(!historyWireLimit())return;
  const parts=Object.freeze(Array.from({length:40},(_,n)=>n+'前章🪐'.repeat(12000)));
  const updated=Object.freeze([parts.at(-1),'a'.repeat(parts[3].length),...parts.slice(1,-1).reverse()]);
  const measure=Buffer.byteLength;
  try{
    resizeHistoryWireCache(1024*1024);
    await equalBytes(parts.join(''),parts);
    const blocks=snapshotWireParts(parts);
    const plain=blocks.filter(block=>typeof block.text==='string');
    assert.ok(plain.length>0);
    assert.ok(blocks.some(block=>typeof block.copy==='function'));
    for(const part of plain){
      assert.ok(Object.isFrozen(part));
      assert.equal(part.length,measure(part.text));
    }
    const seen=new Set(plain.map(block=>block.text));
    const scans=[];
    Buffer.byteLength=function(value,...args){
      if(seen.has(value))scans.push(value);
      return measure.call(this,value,...args);
    };
    const changed=await digestHistoryWire(updated);
    assert.equal(changed.value,hash(updated.join('')));
    assert.equal(changed.bytes,measure(updated.join('')));
    assert.equal(scans.length,0);
    assert.equal(snapshotWireParts(updated)[1].length,updated[1].length);
    assert.ok(snapshotWireParts(parts).every(block=>typeof block==='string'));
  }finally{
    Buffer.byteLength=measure;
    resizeHistoryWireCache(normalHistorySpace.ordered);
  }
});

test('a local edit never forces serialization of an entire long stack when rows outgrow the offset table',()=>{
  const all=Array.from({length:65540},(_,i)=>Object.freeze({i,name:'词条🪐'+i}));
  const frozen=n=>Object.freeze(all.slice(0,n));
  const write=createCompactWriter();
  let base={state:{},serialized:''};
  const send=(past,receipts,future)=>{
    const state=Object.freeze({past,receipts,future,workspace:Object.freeze({name:'资料',records:frozen(21)})});
    const envelope={version:3,state,checksum:'hex'};
    const expected=JSON.stringify(envelope),stringify=JSON.stringify;
    let whole=0,encoded=0,serialized;
    try{
      JSON.stringify=(value,...args)=>{
        if(value===past||value===future||value===receipts)whole++;
        else if(value&&typeof value==='object'&&'i' in value)encoded++;
        return stringify(value,...args);
      };
      serialized=write(envelope,state,base);
    }finally{JSON.stringify=stringify;}
    assert.equal(hash(serialized),hash(expected));
    assert.equal(whole,0);
    base={state,serialized};
    return encoded;
  };
  for(const n of [8192,8193,16330,16331,16384,16385,32733,32768,32769,65537,16330]){
    const past=frozen(n),receipts=frozen(n+1),future=frozen(17);
    send(past,receipts,future);
    for(const k of [0,n>>>1,n-1]){
      const changed=Object.freeze(past.with(k,Object.freeze({i:k,name:'改过的名字\\\n"𠮷'})));
      const edits=send(changed,receipts,future);
      assert.ok(edits>0&&edits<=64,'only re-encode the affected blocks and partial tails');
    }
    const swapped=Object.freeze([...past.slice(1),past[0]]);
    send(swapped,receipts,future);
    send(frozen(n-1),frozen(n+2),Object.freeze([...future,past.at(-1)]));
  }
});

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

test('large cold and edited envelopes keep bounded fragments through a change in block width',async()=>{
  const limit=historyWireLimit();
  if(!limit)return;
  const unit='x'.repeat(32767)+'𠮷';
  const source=unit.repeat(90)+'界'+unit.repeat(174);
  const cold=createWireParts(source);
  cold.span(0,source.length);
  const initial=cold.finish(limit);
  assert.equal(initial.text,source);
  assert.ok(initial.parts?.length<=maxWireParts);
  await equalBytes(source,initial.parts);
  // Change the start and end independently and reorder two complete spans.
  const cut=unit.length*90;
  const next=createWireParts(initial.text,initial.parts);
  next.append('转');next.span(cut,source.length);next.span(0,cut);next.append('🪐');
  const {parts}=next.finish(limit);
  assert.ok(parts?.length<=maxWireParts);
  await equalBytes('转'+source.slice(cut)+source.slice(0,cut)+'🪐',parts);
});

test('the largest indexed wire stream still fits the bounded block table',async()=>{
  const limit=historyWireLimit();
  if(!limit)return;
  const source='x'.repeat(65535)+'𠮷'+'y'.repeat(limit-65537);
  const builder=createWireParts(source);
  builder.span(0,source.length);
  const {parts}=builder.finish(limit);
  assert.ok(parts?.length<=maxWireParts);
  assert.equal(parts.join(''),source);
  assert.deepEqual(await digestHistoryWire(parts),{value:hash(source),bytes:Buffer.byteLength(source)});
});

test('a partial ordered stream prefers encoded blocks and replays gaps from the exact previous text',async()=>{
  const ascii='a'.repeat(22000),multi='节点𠮷'.repeat(5000),tail='z'.repeat(25000);
  const parts=Object.freeze([ascii,multi,tail]),source=parts.join('');
  assert.equal(retainHistoryWire(parts,1000000),undefined);
  await equalBytes(source,parts);
  assert.equal(retainHistoryWire(parts,0),undefined);
  assert.equal(retainHistoryWire(parts.slice(),1000000),undefined);
  const budget=2*multi.length+1024;
  const backup=retainHistoryWire(parts,budget);
  assert.ok(Object.isFrozen(backup));
  assert.deepEqual(backup,[ascii.length,multi,tail.length]);
  const builder=createWireParts(source,backup);
  const pieces=[[source.length-19995,source.length-5],[33,source.length-8],[500,510],[ascii.length,ascii.length+multi.length]];
  let expected='';
  for(const [a,b] of pieces){
    builder.span(a,b);builder.append('、');
    expected+=source.slice(a,b)+'、';
  }
  const {text,parts:next}=builder.finish(8*1024*1024);
  assert.equal(text,expected);
  await equalBytes(text,next);
  assert.equal(retainHistoryWire(parts,budget),undefined,'a later owner replaces the private encoding generation');
});

test('only the owner of the last compact publication can retain partial ranges',async()=>{
  const writer=createCompactWriter(retainHistoryWire);
  const record=Object.freeze({id:'r',name:'对象 🪐'.repeat(4000)});
  const other=Object.freeze({id:'s',name:'q'.repeat(30000)});
  const state=Object.freeze({workspace:Object.freeze({records:Object.freeze([record,other])})});
  const owner={},stream={limit:8*1024*1024};
  const text=writer({version:3,state},owner,{state:{},serialized:''},undefined,stream);
  await equalBytes(text,stream.parts);
  assert.equal(writer.keep({},49000),undefined);
  const ranges=writer.keep(owner,49000);
  assert.ok(ranges.includes(JSON.stringify(record)));
  assert.ok(ranges.includes(JSON.stringify(other).length));
  assert.ok(ranges.reduce((n,x)=>n+(typeof x==='string'?2*x.length:0),0)<=49000);
  const changed=writer({version:3,state},{},{state:owner,serialized:text+'!'},undefined,{limit:stream.limit});
  assert.equal(changed,text);
  assert.equal(writer.keep(owner,49000),undefined);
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

test('a checksum split preserves the entire JSON and installs only the completed layout',async()=>{
  const write=createCompactWriter((parts)=>parts),checksum=hash('test checksum');
  const rows=Array.from({length:175},(_,i)=>Object.freeze({i,value:'验证😀🚀'.repeat(48),opaque:'\ud800',line:'\n"'}));
  let base={state:{},serialized:''};
  for(let i=0;i<12;i++){
    const past=Object.freeze(rows.with(i,Object.freeze({i,value:'𠮷'.repeat(i+1)})));
    const body={format:'mailuo-workspace-history-session',version:3,state:Object.freeze({past})};
    const expected=JSON.stringify({...body,checksum});
    const owner={};
    const open=write.begin(body,owner,base,1024*1024);
    assert.ok(open&&Object.isFrozen(open.prefix));
    assert.equal(write.keep(owner,1024*1024),undefined);
    assert.equal(open.prefix.join('')+JSON.stringify(checksum)+'}',expected);
    const {parts,text}=open.finish(checksum);
    assert.throws(()=>open.finish(checksum),/already closed/);
    assert.equal(text,expected);
    assert.equal(write.keep(owner,1024*1024),parts);
    await equalBytes(expected,parts);
    base={state:owner,serialized:text};
  }
  const body={format:'mailuo-workspace-history-session',version:3,state:Object.freeze({rows:Object.freeze(rows)})};
  const expected=JSON.stringify({...body,checksum});
  const owner={},blank={state:{},serialized:''};
  const nearLimit=write.begin(body,owner,blank,expected.length-1);
  assert.ok(nearLimit.prefix);
  const image=nearLimit.finish(checksum);
  assert.equal(image.parts,undefined);
  assert.equal(write.keep(owner,expected.length),undefined);
  assert.equal(image.text,expected);
  assert.equal(write.begin({...body,checksum},owner,blank,expected.length),undefined);
  assert.equal(write.begin({...body,state:{}},owner,blank,expected.length),undefined);
  for(const proto of [Array.prototype,Object.prototype]){
    const pending=write.begin(body,owner,blank,expected.length);
    let candidate,completed;
    try{
      Object.defineProperty(proto,'toJSON',{value(){return 'different';},configurable:true});
      candidate=write.begin(body,owner,blank,expected.length);
      completed=pending.finish(checksum);
    }finally{delete proto.toJSON;}
    assert.equal(candidate,undefined);
    assert.equal(completed,undefined);
    assert.equal(write.keep(owner,expected.length),undefined);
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

test('reopened wire fragments become available only for an exact ordered predecessor',async()=>{
  const writer=createCompactWriter();
  const rows=Object.freeze(Array.from({length:48},(_,i)=>Object.freeze({i,name:'字𠮷'.repeat(420)})));
  const owner={},envelope={version:3,state:Object.freeze({past:rows})};
  const expected=JSON.stringify(envelope),base={state:owner,serialized:expected};
  const stream={limit:1024*1024};
  assert.equal(writer(envelope,owner,base,expected,stream),expected);
  await equalBytes(expected,stream.parts);
  const wrong=expected.replace('字','文');
  assert.equal(writer(envelope,{},base,wrong,stream),expected);
  assert.equal(stream.parts,undefined);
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
