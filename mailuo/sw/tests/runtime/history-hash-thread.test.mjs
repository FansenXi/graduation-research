import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {createHistoryHashThread} from '../../dist/workspace-commands/src/history-hash-thread.js';
import {beginHistoryWire,prepareHistoryWire} from '../../dist/workspace-commands/src/workspace-validation.js';
import {readFrame} from '../../tools/history-journal.mjs';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
class TestWorker extends EventEmitter {
  jobs=[];
  ref(){this.active=true;}
  unref(){this.active=false;}
  postMessage(job){this.jobs.push(job);}
  async terminate(){this.closed=true;return 0;}
}

test('an ordered digest can start before the checksum, with one owner and one exact suffix',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const worker=new TestWorker(),run=createHistoryHashThread(()=>worker,20,100);
  run.warm();worker.emit('message','ready');
  const prefix=run.begin(['left']);
  assert.ok(prefix);
  assert.equal(run(['other']),undefined);
  assert.equal(run.begin(['other']),undefined);
  const first=worker.jobs[0];
  assert.deepEqual(first,{id:first.id,phase:'prefix',parts:['left']});
  const result=prefix.finish('right');
  assert.deepEqual(worker.jobs[1],{id:first.id,phase:'suffix',parts:['right']});
  assert.throws(()=>prefix.finish('different'));
  worker.emit('message',{id:first.id,phase:'suffix',value:hash('leftright')});
  assert.equal(await result,hash('leftright'));
  const second=run(['next']);
  assert.ok(second);
  prefix.cancel();
  worker.emit('message',{id:worker.jobs[2].id,value:hash('next')});
  assert.equal(await second,hash('next'));
  t.mock.timers.tick(101);
  assert.ok(worker.closed);
});

test('an unfinished digest cannot accept a prefix reply, survive a timeout, or write to another worker',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const failure of ['early','exit','timeout','send','cancel']){
    const workers=[];
    const run=createHistoryHashThread(()=>{const w=new TestWorker();workers.push(w);return w;},20,100);
    run.warm();
    const worker=workers[0];worker.emit('message','ready');
    const job=run.begin(['header']);
    if(failure==='early')worker.emit('message',{id:worker.jobs[0].id,value:hash('header')});
    if(failure==='exit')worker.emit('exit',1);
    if(failure==='timeout')t.mock.timers.tick(21);
    if(failure==='send')worker.postMessage=()=>{throw Error('suffix unavailable');};
    if(failure==='cancel'){
      job.cancel();run.warm();
      assert.equal(workers.length,2);
      workers[1].emit('message','ready');
      assert.throws(()=>job.finish('stale'));
      assert.equal(workers[1].jobs.length,0);
      t.mock.timers.tick(101);
    }else assert.equal(await job.finish('tail'),undefined);
    assert.ok(worker.closed);
    assert.equal(worker.jobs.length,1);
  }
});

test('preparing a worker for a reopened session sends no bytes or work and keeps the idle deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const workers=[];
  const run=createHistoryHashThread(()=>{const worker=new TestWorker();workers.push(worker);return worker;},20,100);
  run.warm();run.warm();
  assert.equal(workers.length,1);
  const worker=workers[0];
  worker.emit('message','ready');
  run.warm();
  assert.equal(worker.active,false);
  assert.deepEqual(worker.jobs,[]);
  t.mock.timers.tick(101);
  assert.ok(worker.closed);
  run.warm();
  assert.equal(workers.length,2);
  const next=workers[1];
  next.emit('message','ready');
  const request=run(['fresh']);
  run.warm();
  assert.equal(next.jobs.length,1);
  next.emit('message',{id:next.jobs[0].id,value:hash('fresh')});
  assert.equal(await request,hash('fresh'));
  t.mock.timers.tick(101);
  assert.ok(next.closed);
});

test('busy workers never queue another session and a retired worker cannot complete a newer job',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const workers=[];
  const tryHash=createHistoryHashThread(()=>{const worker=new TestWorker();workers.push(worker);return worker;},20,100);
  assert.equal(tryHash(['cold']),undefined);
  const first=workers[0];
  assert.equal(tryHash(['still starting']),undefined);
  first.emit('message','ready');
  const one=tryHash(['a']);
  assert.equal(tryHash(['b']),undefined);
  assert.equal(first.jobs.length,1);
  assert.equal(first.active,true);
  const reply={id:first.jobs[0].id,value:hash('a')};
  first.emit('message',reply);
  assert.equal(await one,hash('a'));
  assert.equal(first.active,false);
  t.mock.timers.tick(101);
  assert.ok(first.closed);
  assert.equal(tryHash(['warm up']),undefined);
  const second=workers[1];
  second.emit('message','ready');
  const two=tryHash(['b']);
  first.emit('message',reply);
  first.emit('exit',1);
  second.emit('message',{id:second.jobs[0].id,value:hash('b')});
  assert.equal(await two,hash('b'));
});

test('a failed, delayed, duplicate or malformed hash response returns control to local hashing',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const unsupported=createHistoryHashThread(()=>{throw Error('no threads');});
  assert.equal(unsupported(['text']),undefined);
  for(const failure of ['error','exit','messageerror','malformed','duplicate','timeout','send']){
    const worker=new TestWorker(),run=createHistoryHashThread(()=>worker,20,100);
    run(['cold']);
    worker.emit('message','ready');
    const warm=run(['previous']),old={id:worker.jobs[0].id,value:hash('previous')};
    worker.emit('message',old);
    assert.equal(await warm,old.value);
    if(failure==='send')worker.postMessage=()=>{throw Error('cannot send');};
    const next=run(['next']);
    assert.ok(next instanceof Promise);
    if(failure==='timeout')t.mock.timers.tick(21);
    else if(failure==='duplicate')worker.emit('message',old);
    else if(failure==='malformed')worker.emit('message',{id:worker.jobs[1].id,value:'bad'});
    else if(failure!=='send')worker.emit(failure,1);
    assert.equal(await next,undefined,failure);
    assert.ok(worker.closed);
    assert.equal(run(['later']),undefined);
  }
});

test('real publications keep exact wire bytes and disk digests even if the hash thread exits mid-commit',async t=>{
  if(!process.getBuiltinModule)return;
  const threads=process.getBuiltinModule('node:worker_threads'),Worker=threads.Worker;
  let ready,runner,sent=0,shared=false,interrupt=false;
  const phases=[];
  t.after(async()=>{
    threads.Worker=Worker;
    await runner?.terminate();
  });
  threads.Worker=class extends Worker {
    constructor(url,options){
      super(url,options);
      runner=this;
      ready=once(this,'message');
    }
    postMessage(job){
      phases.push(job.phase);
      if(job.phase!=='suffix')sent++;
      shared||=job.parts.some(part=>part.buffer instanceof SharedArrayBuffer);
      if(interrupt){void this.terminate();return;}
      super.postMessage(job);
    }
  };
  const text='交错🪐'.repeat(530000);
  const parts=Object.freeze([text,'|x']);
  const cold=await prepareHistoryWire(parts,text.length+2);
  assert.equal(await cold.value,hash(text+'|x'));
  assert.ok(runner);
  runner.ref();
  assert.deepEqual(await ready,['ready']);
  const first=await prepareHistoryWire(parts,text.length+2);
  const second=await prepareHistoryWire(Object.freeze(['y|',text]),text.length+2);
  assert.ok(first.value instanceof Promise);
  assert.equal(await second.value,hash('y|'+text));
  assert.equal(await first.value,hash(text+'|x'));
  assert.equal(sent,1);
  assert.ok(shared);
  const root=await mkdtemp(join(tmpdir(),'mailuo-hash-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
  const path=join(root,'history'),store=createNodeWorkspaceHistoryStore(path,{compactHistory:true});
  const api=createWorkspaceHistoryApi(store),workspaceId='hash-thread';
  let session=await api.startWorkspaceSession(workspaceId,{...workspace,extra:text});
  for(const [index,kind] of ['edit','undo','redo'].entries()){
    interrupt=index===1;
    const record=structuredClone(session.workspace.records[0]);
    record.fields.name='新标题';
    const action=kind==='edit'?{kind,operations:[{type:'record.upsert',expectedRevision:record.revision??0,value:record}]}:{kind};
    const plan=await api.prepareHistoryAction(session,{workspaceId,requestId:'change-'+index,expectedRevision:index,action});
    session=(await api.commitHistoryAction(session,plan)).session;
    assert.equal(session.revision,index+1);
    assert.equal(session.workspace.records[0].fields.name,kind==='undo'?workspace.records[0].fields.name:'新标题');
    const serialized=api.serializeWorkspaceSession(session);
    const reopened=await readFrame(index+1,n=>readFile(join(path,String(n).padStart(16,'0')+'.json')));
    assert.equal(reopened.record.serialized,serialized);
    assert.equal((await store.inspect()).inspection.digest,hash(serialized));
    if(!index)assert.deepEqual(phases,[undefined,'prefix','suffix']);
    assert.equal(sent,index===0?2:3);
  }
});

test('a disabled thread declines early admission without caching a pending prefix',async()=>{
  if(!process.getBuiltinModule||typeof SharedArrayBuffer!=='function')return;
  const text='主🪐'.repeat(740000),prefix=Object.freeze(['{',text,',"checksum":']);
  assert.equal(beginHistoryWire([...prefix]),undefined);
  assert.equal(beginHistoryWire(Object.freeze(['short'])),undefined);
  assert.equal(beginHistoryWire(prefix),undefined);
  const tail='"'+hash(text)+'"}';
  const full=Object.freeze([...prefix,tail]);
  const {value,bytes}=await prepareHistoryWire(full,full.join('').length);
  assert.equal(await value,hash(full.join('')));
  assert.equal(bytes,Buffer.byteLength(full.join('')));
});
