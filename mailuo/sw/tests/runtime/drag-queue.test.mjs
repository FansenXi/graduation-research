import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:['apps/web-react/src/spatial/drag-queue.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {createDragQueue}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
function start(q,id='a',scope='view',revision=0){
  q.begin(scope,revision,{x:0,y:0},[{renderId:id,nodeDisplayId:id,position:{x:5,y:0}}]);
  q.move({x:10,y:0});
}
test('a second pointer cancellation restores all prior offsets and a skipped layout cannot mask undo',async()=>{
  const q=createDragQueue(),first=Promise.withResolvers();
  start(q);
  const done=q.end(true,()=>first.promise);
  start(q,'b');
  assert.deepEqual([...q.preview.read().positions.keys()].sort(),['a','b']);
  await q.end(false,assert.fail);await q.end(false,assert.fail);
  assert.deepEqual([...q.preview.read().positions.keys()],['a']);
  first.resolve(true);await done;
  q.reconcile('view',1,undefined,false);
  assert.equal(q.preview.read().positions.get('a').x,15);
  q.reconcile('view',2,new Map([['a',{x:5,y:0}]]),false);
  assert.equal(q.preview.read(),undefined);
});
test('a rejected precursor cancels its dependent offsets and another scope keeps ownership',async()=>{
  const q=createDragQueue(),first=Promise.withResolvers();
  start(q);const done=q.end(true,()=>first.promise);
  start(q);assert.equal(q.preview.read().positions.get('a').x,25);
  await q.end(true,assert.fail);
  first.resolve(false);await done;
  assert.equal(q.pending,false);assert.equal(q.preview.read(),undefined);
  const old=Promise.withResolvers();
  start(q);const departed=q.end(true,()=>old.promise);
  q.reconcile('new',0,undefined,false);start(q,'a','new');
  old.reject(Error('stale view'));await departed;
  assert.equal(q.preview.read().scope,'new');
});
