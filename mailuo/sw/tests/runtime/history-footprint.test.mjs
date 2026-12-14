import test from 'node:test';
import assert from 'node:assert/strict';
import {createHistoryFootprint} from '../../dist/workspace-commands/src/history-footprint.js';

// The storage contract charges the complete reachable graph, including
// distinct equal objects and the pointer slots of arrays with shared values.
function exact(root){
  const queue=[root],seen=new Set();
  let bytes=0;
  for(const value of queue){
    if(typeof value==='string')bytes+=16+2*value.length;
    if(!value||typeof value!=='object'||seen.has(value))continue;
    seen.add(value);bytes+=64;
    if(Array.isArray(value))bytes+=8*value.length;
    else for(const key of Object.keys(value))bytes+=32+2*key.length;
    queue.push(...Object.values(value));
  }
  return bytes;
}
test('history pinning agrees with full accounting after edits, undo, redo, dropped branches and cache pressure',()=>{
  const fits=createHistoryFootprint(),shared={name:'共同引用'},records=Array(18).fill(shared);
  let base={workspace:{records},past:[],future:[],receipts:[]};
  assert.ok(fits(base,1e7));
  let i=0;
  function check(state){
    const next={...state,receipts:[...base.receipts,{id:String(++i)}]};
    const cost=exact(next);
    assert.ok(fits(next,1e7,base));
    assert.equal(fits(next,cost-1,base),false);
    assert.equal(fits(next,cost,base),true);
    assert.equal(fits(next,cost-1),false);
    base=next;
  }
  function edit(name){
    const workspace={...base.workspace,records:[...records,{name},structuredClone(shared)]};
    const action=JSON.parse('{"__proto__":{"opaque":true}}');
    check({workspace,past:[...base.past,{before:base.workspace,after:workspace,action}],future:[]});
  }
  for(let j=0;j<60;j++)edit('主题'+j);
  for(let j=0;j<45;j++){
    const entry=base.past.at(-1);
    check({workspace:entry.before,past:base.past.slice(0,-1),future:[...base.future,{...entry}]});
  }
  for(let j=0;j<10;j++){
    const entry=base.future.at(-1);
    check({workspace:entry.after,past:[...base.past,{...entry}],future:base.future.slice(0,-1)});
  }
  edit('另一条分支');
  check({...base,workspace:structuredClone(base.workspace)});
  assert.equal(fits(base,NaN),false);
});

test('private publications replace stack storage once and still charge shared, moved and displaced entries',()=>{
  const fits=createHistoryFootprint({exclusiveRootArrays:true});
  const workspace={id:'doc',records:[{id:'r'}]};
  const entry={before:workspace,after:workspace,action:{fields:{name:'旧值'}}};
  const receipts=Array.from({length:4096},(_,id)=>({id:String(id)}));
  let current={workspace,past:[],future:Array(4096).fill(entry),receipts};
  const budget=exact(current)+1024*1024;
  assert.equal(fits(current,budget),true);
  function publish(past,future){
    const base=current;
    current={workspace,past,future,receipts:[...base.receipts,{id:String(base.receipts.length)}]};
    const required=exact(current);
    assert.ok(fits(current,budget,base));
    const bound=budget-fits.remaining(current,budget);
    assert.ok(bound>=required,'even the incremental estimate must cover every reachable object');
    assert.ok(bound-required<=128*1024,'replaced slots must not accumulate with every publication');
  }
  // A focused edit can displace a very large redo branch. It retains a new
  // stack, not the old array, and still owns all of the slots until cancelled.
  publish([{...entry,displacedFuture:[...current.future]}],[]);
  publish([],[...current.past[0].displacedFuture]);
  for(let i=0;i<32;i++){
    const [moved,...remaining]=current.future;
    publish([...current.past,{...moved}],remaining);
  }
  assert.equal(fits(current,exact(current)-1),false);
  assert.equal(fits(current,exact(current)),true);
});

test('general graph accounting keeps reachable aliases of replaced arrays',()=>{
  const fits=createHistoryFootprint(),workspace={};
  const future=Array(2048).fill({before:workspace,after:workspace});
  const first={workspace,past:[],future,receipts:[],other:future};
  const next={...first,future:[],receipts:[{}]};
  const budget=1e7;
  assert.ok(fits(first,budget));
  assert.ok(fits(next,budget,first));
  assert.ok(budget-fits.remaining(next,budget)>=exact(next));
  assert.equal(fits(next,exact(next)-1),false);
});

test('a retained checkpoint charges its complete off-stack graph, sharing only actual aliases',()=>{
  const workspace={id:'doc',records:[{id:'one'}]};
  const roots=new WeakMap(),fits=createHistoryFootprint({extraRoots:state=>roots.get(state)});
  const state={workspace,past:[],future:[],receipts:[]};
  const entry={before:workspace,after:{...workspace,rows:['校验'.repeat(2000)]}};
  const checks=[{index:0,entry}];
  roots.set(state,checks);
  const size=exact([state,checks])-64-2*8;
  assert.equal(fits(state,size-1),false);
  assert.equal(fits(state,size),true);
  const next={...state,receipts:[{id:'changed'}]};
  roots.set(next,checks);
  const total=exact([next,checks])-64-2*8;
  assert.equal(fits(next,total-1,state),false);
  assert.equal(fits(next,total,state),true);
});
