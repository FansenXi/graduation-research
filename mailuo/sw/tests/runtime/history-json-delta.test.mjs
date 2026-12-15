import test from 'node:test';
import assert from 'node:assert/strict';
import {diffJson,applyJsonDelta} from '../../tools/history-json-delta.mjs';

function roundTrip(base,value){
  const bytes=JSON.stringify(base), expected=JSON.stringify(value);
  const encoded=JSON.stringify(diffJson(base,value));
  const result=applyJsonDelta(base,JSON.parse(encoded));
  assert.equal(JSON.stringify(result),expected);
  assert.equal(JSON.stringify(base),bytes);
  return {result,encoded};
}

test('exact JSON order and prototype-like fields survive a disk round trip',()=>{
  const base=JSON.parse('{"a":1,"b":{"constructor":17,"__proto__":{"name":"old"}},"c":3,"2":1}');
  const value=JSON.parse('{"1":2,"2":1,"c":3,"b":{"__proto__":{"name":"新𠮷"},"constructor":17},"__proto__":{"deltaPolluted":true},"a":1}');
  const {result}=roundTrip(base,value);
  assert.equal(Object.getPrototypeOf(result),Object.prototype);
  assert.equal(Object.getPrototypeOf(result.b),Object.prototype);
  assert.equal(result.__proto__.deltaPolluted,true);
  assert.equal(result.b.constructor,17);
  assert.equal({}.deltaPolluted,undefined);
  roundTrip(value,base);
  roundTrip({x:1,y:2},{y:2,x:1});
  roundTrip({},JSON.parse('{"constructor":{"prototype":{"safe":true}},"toString":0,"":false}'));
});

test('renaming and appending a display share unchanged records, extensions and views',()=>{
  const base={
    records:Array.from({length:1200},(_,id)=>({id,fields:{name:'旧名称'+id,extra:{note:'保留'.repeat(80)}}})),
    views:[{id:'first',displays:Array.from({length:1200},(_,id)=>({id}))},{id:'other',opaque:{v:1}}],
  };
  const value=structuredClone(base);
  value.records[370].fields.name='天文 🔭';
  value.records.push({id:1200,fields:{name:'新增'}});
  value.views[0].displays.push({id:1200});
  const {result,encoded}=roundTrip(base,value);
  assert.ok(Buffer.byteLength(encoded)<512);
  assert.notEqual(result.records,base.records);
  assert.equal(result.records[369],base.records[369]);
  assert.equal(result.records[370].fields.extra,base.records[370].fields.extra);
  assert.equal(result.views[1],base.views[1]);
  assert.equal(result.views[0].displays[1199],base.views[0].displays[1199]);
  assert.equal(roundTrip(base,structuredClone(base)).result,base);
});

test('inserting and deleting rows preserves a shifted tail without recording its contents',()=>{
  const base=Array.from({length:70},(_,n)=>({n,note:'保留'.repeat(64)}));
  const value=structuredClone(base);
  value.splice(3,0,{n:100},{n:101});
  const inserted=roundTrip(base,value),removed=roundTrip(value,base);
  assert.ok(inserted.encoded.length<80 && removed.encoded.length<80);
  assert.equal(inserted.result[60],base[58]);
  assert.equal(removed.result[60],value[62]);
  roundTrip(base,[]);
  roundTrip([],base);
  roundTrip([0,1,2,3],[0,'a','b',null,3]);
  roundTrip([false,null],[null,true]);
});

test('arbitrary JSON roots and nested extensions keep their exact serialization',()=>{
  let seed=73629;
  const random=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n);
  const literals=[null,true,false,123,-1.5,1e-14,'','人👩🏼‍🚀','\ud800','\u0000'];
  const keys=['','α','b','0','12','__proto__','constructor','prototype','a.b','~','/'];
  function generate(depth){
    const kind=depth ? random(4) : 0;
    if(kind<2) return literals[random(literals.length)];
    const children=Array.from({length:random(6)},()=>generate(depth-1));
    return kind===2 ? children : Object.fromEntries(children.map(child=>[keys[random(keys.length)],child]));
  }
  for(let i=0;i<500;i++) roundTrip(generate(5),generate(5));
});

test('reject malformed, ambiguous or unbounded edits without mutating the base or prototype',()=>{
  const base=Object.freeze({one:Object.freeze([1,2]),two:2});
  const set=['set',true];
  function bad(value,delta){
    assert.throws(()=>applyJsonDelta(value,delta),/invalid history JSON delta/);
  }
  for(const delta of [
    null,[],{},['same',false],['set'],['set',undefined],['set',NaN],['set',Infinity],['unknown'],
    ['object',[],['absent']],['object',[],['one','one']],['object',[['one',set],['one',set]],[]],
    ['object',[['one',set]],['one']],['object',[],[],['one','one']],['object',[],[],['one']],
    ['object',[],[],['one','missing']],['object',[[1,set]],[]],['array',[[0,set]]],
    ['object',[['__proto__',['object',[['deltaPolluted',set]],[]]]],[]],
    ['object',[['constructor',['object',[['prototype',set]],[]]]],[]],
    ['set',new Array(0xffffffff)],['set',Object.create({polluted:true})],
  ]) bad(base,delta);
  for(const delta of [
    ['array',[[0,set],[0,set]]],['array',[[1,set],[0,set]]],['array',[[-1,set]]],
    ['array',[[0.5,set]]],['array',[[2,set]]],['array',[[0xffffffff,set]]],
    ['array',[],0,Number.MAX_SAFE_INTEGER],['array',[],3,[null]],['array',[],1,-1],
    ['array',[],0,[]],['array',[],0,{}],['array',[],1,2],['array',[[1,set]],1,1],
  ]) bad(base.one,delta);
  bad({'1':1,'2':2},['object',[],[],['2','1']]);
  const cyclic=['set'];cyclic.push(cyclic);
  bad(base,cyclic);
  bad(base,['set',Object.defineProperty({},'probe',{get(){throw Error('unexpected accessor');}})]);
  assert.deepEqual(base,{one:[1,2],two:2});
  assert.equal({}.deltaPolluted,undefined);
});

test('an owned delta shares only the base, never inserted values or transport accessors',async()=>{
  const {applyDetachedJsonDelta}=await import('../../dist/workspace-commands/src/history-json-delta.js');
  const base={rows:[{id:'a'},{id:'b'}],extra:{kept:1}};
  const next={rows:[{id:'a'},{id:'b',new:{notes:['changed']}},{id:'c',name:'new'}],extra:base.extra};
  const changes=diffJson(base,next),result=applyDetachedJsonDelta(base,changes);
  assert.deepEqual(result,next);
  assert.strictEqual(result.rows[0],base.rows[0]);
  assert.strictEqual(result.extra,base.extra);
  result.rows[1].new.notes[0]='only in result';
  result.rows[2].name='only in result';
  assert.deepEqual(applyJsonDelta(base,changes),next);
  assert.equal(next.rows[1].new.notes[0],'changed');
  assert.equal(next.rows[2].name,'new');
  let reads=0;
  assert.throws(()=>applyDetachedJsonDelta(base,['set',{get x(){reads++;return 1;}}]),/invalid history/);
  assert.equal(reads,0);
});
