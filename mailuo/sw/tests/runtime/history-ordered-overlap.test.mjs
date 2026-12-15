import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import test from 'node:test';
import {tryBackgroundHash} from '../../dist/workspace-commands/src/history-hash-thread.js';
import {beginHistoryWire,copyHistoryWire,prepareHistoryWire,retainHistoryWire} from '../../dist/workspace-commands/src/workspace-validation.js';

const sha=text=>createHash('sha256').update(text).digest('hex');

// Run in a fresh worker host. Tests that exercise a failed thread permanently
// disable it for that host, so they cannot also prove this interleaving.
test('a real prefix remains in the worker while another session replaces the encoding cache',async t=>{
  if(!process.getBuiltinModule||typeof SharedArrayBuffer!=='function')return;
  // Keep the deadline stationary while intentionally holding the prefix.
  // Timeout and late-message behavior are exercised by the thread tests.
  t.mock.timers.enable({apis:['setTimeout']});
  const threads=process.getBuiltinModule('node:worker_threads'),Worker=threads.Worker;
  const jobs=[];
  let worker,ready;
  t.after(async()=>{threads.Worker=Worker;await worker?.terminate();});
  threads.Worker=class extends Worker {
    constructor(url,options){
      super(url,options);worker=this;ready=once(worker,'message');
    }
    postMessage(job){
      jobs.push({phase:job.phase,id:job.id});
      super.postMessage(job);
    }
  };
  function session(name){
    const body=JSON.stringify({name,text:(name+'🪐').repeat(740000)});
    const prefix=Object.freeze(['{"state":',body,',"checksum":']);
    const parts=Object.freeze([...prefix,'"'+sha(body)+'"}']);
    return {prefix,parts,text:JSON.stringify({state:JSON.parse(body),checksum:sha(body)})};
  }
  const a=session('甲'),b=session('乙'),c=session('丙');
  tryBackgroundHash.warm();
  worker.ref();
  assert.deepEqual(await ready,['ready']);
  const first=beginHistoryWire(a.prefix);
  assert.deepEqual(jobs.map(r=>r.phase),['prefix']);
  const NativeBuffer=globalThis.SharedArrayBuffer;
  let bytesAllocated=0,second;
  try{
    globalThis.SharedArrayBuffer=class extends NativeBuffer {
      constructor(n){super(n);bytesAllocated+=n;}
    };
    for(const next of [c,b]){
      const competing=beginHistoryWire(next.prefix);
      second=competing?.finish(next.parts)??await prepareHistoryWire(next.parts,next.text.length);
      assert.equal(second.value,sha(next.text));
    }
  }finally{globalThis.SharedArrayBuffer=NativeBuffer;}
  assert.equal(bytesAllocated,0,'a busy worker must not reserve another shared generation');
  assert.equal(typeof second.value,'string');
  assert.deepEqual(jobs.map(r=>r.phase),['prefix']);
  const result=first.finish(a.parts);
  assert.ok(result.value instanceof Promise);
  assert.deepEqual(jobs.map(r=>r.phase),['prefix','suffix']);
  assert.equal(jobs[0].id,jobs[1].id);
  for(const [expected,actual] of [[a,result],[b,second]]){
    assert.equal(actual.bytes,Buffer.byteLength(expected.text));
    assert.equal(await actual.value,sha(expected.text));
    const bytes=Buffer.alloc(actual.bytes);
    copyHistoryWire(expected.parts,bytes);
    assert.equal(bytes.toString(),expected.text);
  }
  assert.equal(retainHistoryWire(a.parts,16*1024*1024),undefined);
  assert.ok(retainHistoryWire(b.parts,16*1024*1024));
  const after=beginHistoryWire(b.prefix);
  const digest=after.finish(b.parts);
  assert.throws(()=>after.finish(b.parts),/already closed/);
  assert.equal(await digest.value,sha(b.text));
  for(const invalid of [Object.freeze([...b.prefix,'""}']),Object.freeze(['[',...b.prefix.slice(1),b.parts.at(-1)]),[...b.parts]]){
    const job=beginHistoryWire(b.prefix);
    try{assert.throws(()=>job.finish(invalid),/invalid history digest completion/);}
    finally{job.cancel();}
    tryBackgroundHash.warm();
    worker.ref();await ready;
  }
  const cancelled=beginHistoryWire(b.prefix);
  cancelled.cancel();
  assert.throws(()=>cancelled.finish(b.parts),/already closed/);
});
