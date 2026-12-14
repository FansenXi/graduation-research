import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'mailuo-direct-source-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const service=new LocalProjectAuthority(root),opened=await service.create('来源练习');
  const {sessionId,clientId,revision,workspace}=opened;
  const digest=createHash('sha256').update(JSON.stringify(workspace)).digest('hex');
  const request={direct:true,requestId:randomUUID(),expectedRevision:revision,expectedWorkspaceSha256:digest,
    intent:{kind:'source-save',value:{title:'  Archive  ',locator:'uri',location:'  Box 1  '}}};
  return {request,opened,service,
    commit:r=>service.commitSourceAuthoring(sessionId,clientId,r),
    history:(expectedRevision,kind)=>service.commit(sessionId,clientId,{expectedRevision,requestId:randomUUID(),action:{kind}})};
}

test('a new source uses the captured request identity, is reversible and only replays identical requests',async t=>{
  const {request,opened,commit,history}=await fixture(t);
  const original=structuredClone(request),pending=commit(request);
  request.intent.value.title='changed after dispatch';
  const result=await pending;
  assert.equal(opened.capabilities.directSourceCreation,true);
  assert.equal(result.receipt.replayed,false);
  const expected=structuredClone(opened.workspace);
  expected.sources.push({id:'source:'+original.requestId,title:'Archive',uri:'Box 1',reviewStatus:'unverified'});
  assert.deepEqual(result.workspace,expected);
  assert.equal((await commit(original)).receipt.replayed,true);
  await assert.rejects(()=>commit(request),/reused/);
  await assert.rejects(()=>commit({...original,expectedWorkspaceSha256:'f'.repeat(64)}),/reused/);
  const undo=await history(result.revision,'undo');
  assert.deepEqual(undo.workspace,opened.workspace);
  const redo=await history(undo.revision,'redo');
  assert.deepEqual(redo.workspace,expected);
  await assert.rejects(()=>commit({...original,requestId:randomUUID()}),/失效|变化/);
});

test('direct creation cannot modify a source, bypass review, import, or use a different baseline',async t=>{
  const {request,opened,service,commit}=await fixture(t);
  const {intent}=request;
  for(const extra of [
    {previewId:randomUUID()},{requestId:'arbitrary'},{expectedWorkspaceSha256:'0'.repeat(64)},
    {intent:{...intent,value:{...intent.value,id:'chosen'}}},
    {intent:{...intent,value:{...intent.value,reviewStatus:'verified'}}},
    {intent:{...intent,value:{...intent.value,title:' '}}},
    {intent:{...intent,value:{...intent.value,locator:'other'}}},
    {intent:{kind:'source-import',value:{jsonl:'{"id":"s","title":"entry"}'}}},
    {intent:{kind:'field-literature',value:{}}}
  ])await assert.rejects(()=>commit({...request,...extra}),/提交|来源|失效/);
  const current=await service.snapshot(opened.sessionId,opened.clientId);
  assert.equal(current.revision,opened.revision);assert.deepEqual(current.workspace,opened.workspace);
  assert.equal((await commit(request)).receipt.replayed,false);
});
