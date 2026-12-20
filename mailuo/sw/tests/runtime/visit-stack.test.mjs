import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({entryPoints:['apps/web-react/src/visit-stack.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {emptyVisits,pushVisit,visitsFrom,takeVisits,visitAt,visitsArray,reverseVisits,filterVisits}=
  await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('append, return, branch and menu preserve the complete ordered trail and old snapshots',()=>{
  let stack=emptyVisits();const states=[stack];
  for(let i=0;i<10000;i++){stack=pushVisit(stack,i);if([31,32,33,999,9999].includes(i))states.push(stack);}
  assert.equal(stack.length,10000);
  assert.deepEqual(visitsArray(stack),Array.from({length:10000},(_,i)=>i));
  assert.deepEqual(visitsArray(stack,24),Array.from({length:24},(_,i)=>9976+i));
  assert.deepEqual([...reverseVisits(takeVisits(stack,35))],Array.from({length:35},(_,i)=>34-i));
  for(const count of [0,1,31,32,33,63,64,65,9999,10000]){
    const truncated=takeVisits(stack,count);
    assert.deepEqual(visitsArray(truncated),Array.from({length:count},(_,i)=>i));
    assert.equal(visitAt(truncated,count-1),count?count-1:undefined);
    assert.deepEqual(visitsArray(pushVisit(truncated,-1)),[...Array.from({length:count},(_,i)=>i),-1]);
  }
  assert.deepEqual(states.map(s=>s.length),[0,32,33,34,1000,10000]);
  assert.deepEqual(visitsArray(states[1]),Array.from({length:32},(_,i)=>i));
  assert.equal(visitAt(stack,-1),undefined);assert.equal(visitAt(stack,10000),undefined);
});

test('restore and editor scope filtering retain order',()=>{
  const initial=[{scope:'a',id:1},{scope:'b',id:2},{scope:'a',id:3}];
  const stack=visitsFrom(initial),filtered=filterVisits(stack,v=>v.scope==='a');
  assert.deepEqual(visitsArray(filtered),[initial[0],initial[2]]);
  assert.deepEqual(visitsArray(stack),initial);
});
