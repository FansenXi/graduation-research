import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const {outputFiles}=await build({
  entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/edit-activity.ts',import.meta.url))],
  platform:'node',format:'esm',bundle:true,write:false,logLevel:'silent',
});
const {createEditActivity}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('an edit is reserved before observers run, and a stale completion cannot unlock the next edit',()=>{
  const activity=createEditActivity(),seen=[];
  const unsubscribe=activity.subscribe(()=>{
    seen.push(activity.pending());
    if(activity.pending())assert.equal(activity.acquire(),undefined);
  });
  const first=activity.acquire();
  assert.equal(activity.pending(),true);
  first();
  const next=activity.acquire();
  first();
  assert.equal(activity.pending(),true);
  unsubscribe();
  next();
  assert.equal(activity.pending(),false);
  assert.deepEqual(seen,[true,false,true]);
});
