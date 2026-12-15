import test from 'node:test';
import assert from 'node:assert/strict';
import {createHistoryWindow} from '../../dist/workspace-commands/src/history-window.js';
import {transformHistoryStacks} from '../../dist/workspace-commands/src/history-stacks.js';

function series(length){
  const entries=[];
  let current={id:'doc',values:['a']};
  for(let i=0;i<length;i++){
    const before={...current,reminder:i%3===1};
    const after={values:[i,'🪐'+i],id:'doc',reminder:before.reminder};
    entries.push({action:{kind:'edit',operations:[{i}]},before,after});
    current=after;
  }
  return entries;
}
const pack=entries=>transformHistoryStacks({workspace:entries.at(-1).after,past:entries,future:[]},true).past;

test('a verified undo prefix follows the exact first live baseline across repeated trims and refills',()=>{
  const entries=series(335),verified=new WeakSet(entries),window=createHistoryWindow(verified);
  let tail=entries.slice(0,143);
  let previousLength=143;
  for(const length of [143,219,335]){
    const full=entries.slice(0,length);
    tail.push(...entries.slice(previousLength,length));
    previousLength=length;
    const packed=pack(full);
    tail=window.trim(tail,packed);
    assert.ok(tail.length>0&&tail.length<full.length);
    assert.ok(window.storage(tail)>=8*(length-tail.length));
    assert.deepEqual(window.expand(tail),full);
    assert.deepEqual(window.pack(tail,pack(tail)),packed);
  }
  let refills=0;
  for(let i=entries.length;i>0;i--){
    const previous=tail;
    tail=window.fork(previous,true);
    const second=window.fork(previous,true);
    if(tail.length>previous.length)refills++;
    assert.equal(window.samePrefix(tail,second),true);
    assert.deepEqual(tail.pop(),entries[i-1]);
    assert.deepEqual(previous.at(-1),entries[i-1]);
    if(i%67===0)assert.deepEqual(window.expand(tail),entries.slice(0,i-1));
  }
  assert.ok(refills>=3);
  assert.equal(tail.length,0);
  assert.equal(window.storage(tail),0);
});

test('a checkpoint or unverified branch stays live and a changed anchor cannot authorize old rows',()=>{
  const entries=series(240),verified=new WeakSet(entries),window=createHistoryWindow(verified);
  const exceptions=[39,61,138];
  for(const i of exceptions)verified.delete(entries[i]);
  const packed=pack(entries);
  const tail=window.trim(entries,packed);
  assert.ok(tail.length<entries.length/2);
  assert.deepEqual(window.checks(tail).map(item=>item.index),exceptions);
  assert.equal(window.samePrefix(tail,entries),false);
  assert.equal(window.samePrefix(tail,window.trim(entries,structuredClone(packed))),false);
  assert.equal(window.trim(tail,packed),tail);
  assert.throws(()=>window.trim(tail,packed.slice(1)),/length/);
  const fork=window.fork(tail,false);
  fork[0]={...fork[0],before:structuredClone(fork[0].before)};
  assert.throws(()=>window.expand(fork),/anchor/);
  const restored=window.expand(tail);
  assert.deepEqual(restored,entries);
  for(const i of exceptions){
    assert.equal(restored[i],entries[i]);
    assert.equal(verified.has(restored[i]),false);
  }
  let live=tail;
  for(let i=entries.length-1;i>=0;i--){
    live=window.fork(live,true);
    assert.deepEqual(window.checks(live)?.map(item=>item.index)??[],exceptions.filter(n=>n<=i-live.length));
    const latest=live.pop();
    if(exceptions.includes(i))assert.equal(latest,entries[i]);
  }
});
