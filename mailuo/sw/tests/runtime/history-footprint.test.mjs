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
