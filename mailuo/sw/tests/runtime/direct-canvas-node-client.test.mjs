import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {workspaceSha256} from '../../apps/web-react/src/commit-workspace.ts';

const root=fileURLToPath(new URL('../..',import.meta.url));
const bundle=await build({stdin:{contents:"export * from './apps/web-react/src/project-service.ts'; export * from './apps/web-react/src/project-client.ts';",resolveDir:root,sourcefile:'client-test.ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService,ProjectPlanResultUnknown,ProjectEditOutcomeError}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
async function fixture(t,direct=true){
  const dir=await mkdtemp(join(tmpdir(),'mailuo-direct-node-client-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(dir),opened=await authority.create('前端建点'),{sessionId,clientId}=opened;
  const host={sessionId,cacheKey:'project:'+sessionId,revision:0,draftRevision:0,pendingDraft:true,readOnly:false,outcome:()=>{}};
  const calls=[],client={sessionId,resumedPending:false,pending:()=>undefined,acknowledge:()=>{},
    post:async(path,input)=>{calls.push({path,input});assert.equal(path,'preview-canvas-node');return authority.previewCanvasNode(sessionId,clientId,input);},
    commitPlan:async(path,input)=>{calls.push({path,input});assert.equal(path,'commit-canvas-node');return authority.commitCanvasNode(sessionId,clientId,input);},
    snapshot:()=>authority.snapshot(sessionId,clientId),commit:input=>authority.commit(sessionId,clientId,input)};
  const service=new ProjectService(()=>host),initial=direct?opened:{...opened,capabilities:{directFieldIntent:true}};
  host.workspace=await service.bindRemote(client,initial,initial.name);
  return {host,client,service,authority,opened,calls};
}
const input={target:{kind:'initial'},position:{x:36,y:-19},name:'提交主题'};

test('the workspace digest matches exact server UTF-8 for ordered keys and Unicode',async()=>{
  for(const value of [{z:'引文😀',a:'\\\n',nested:{b:'\ud800',a:'é'}},[0,-1.25,null,'组合e\u0301']]){
    const text=JSON.stringify(value),expected=createHash('sha256').update(text).digest('hex');
    assert.equal(await workspaceSha256(text),expected);
  }
});

test('negotiated canvas creation plans locally, verifies the result and sends one request',async t=>{
  const {host,service,calls,authority,opened}=await fixture(t);
  const plan=await service.previewCanvasNode('default',input,0,()=>true);
  assert.equal(plan.direct,true);assert.equal(calls.length,0);
  const result=await service.commitCanvasNode(plan);assert.equal(calls.length,1);assert.equal(calls[0].path,'commit-canvas-node');
  assert.equal(calls[0].input.direct,true);assert.equal('previewId' in calls[0].input,false);
  assert.equal(result.workspace.editor.snapshot.records.get(plan.recordId).fields.name,'提交主题');
  const display=result.workspace.view.authoredDisplay.nodeDisplays.find(item=>item.id===plan.displayId);
  assert.equal(display.entityId,plan.recordId);assert.deepEqual(display.position,input.position);assert.equal(display.fixed,true);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,result.workspace.exchangeState.raw);
});

test('an older service without the new capability retains the full preview path',async t=>{
  const {service,calls}=await fixture(t,false);
  const plan=await service.previewCanvasNode('default',input,0,()=>true);
  assert.equal(plan.direct,undefined);assert.equal(calls.length,1);assert.equal(calls[0].path,'preview-canvas-node');
  const result=await service.commitCanvasNode(plan);assert.equal(calls.length,2);assert.ok(calls[1].input.previewId);assert.equal(calls[1].input.direct,undefined);
  assert.equal(result.workspace.editor.snapshot.records.get(plan.recordId).fields.name,'提交主题');
});

test('ownership, snapshot and local plan changes invalidate direct submission',async t=>{
  const {service,host,calls}=await fixture(t);
  let owns=true;const plan=await service.previewCanvasNode('default',input,0,()=>owns);
  owns=false;await assert.rejects(()=>service.commitCanvasNode(plan),/画布已变化/);assert.equal(calls.length,0);
  owns=true;const copied=structuredClone(plan);await assert.rejects(()=>service.commitCanvasNode(copied),/画布已变化/);
  plan.record.fields.name='篡改';await assert.rejects(()=>service.commitCanvasNode(plan),/画布已变化/);
  const fresh=await service.previewCanvasNode('default',input,0,()=>true);host.draftRevision++;
  await assert.rejects(()=>service.commitCanvasNode(fresh),/画布已变化/);assert.equal(calls.length,0);
});

test('an in-place workspace change at the same revision cannot inherit a direct plan',async t=>{
  const {service,host,calls}=await fixture(t),plan=await service.previewCanvasNode('default',input,0,()=>true);
  host.workspace.exchangeState.raw.opaque={unrelated:'本地变化'};
  await assert.rejects(()=>service.commitCanvasNode(plan),/画布已变化/);
  assert.equal(calls.length,0);
});

test('the draft or author can change while the workspace digest is in flight',async t=>{
  const {service,host,calls}=await fixture(t),real=globalThis.crypto;
  try{
    for(const change of ['draft','session','workspace','permission','owner','contents']){
      const gate=Promise.withResolvers(),prior={...host},raw=host.workspace.exchangeState.raw;let owns=true;
      Object.defineProperty(globalThis,'crypto',{configurable:true,value:{randomUUID:()=>real.randomUUID(),subtle:{digest:async(...args)=>{await gate.promise;return real.subtle.digest(...args);}}}});
      const pending=service.previewCanvasNode('default',input,0,()=>owns);
      if(change==='draft')host.draftRevision++;
      if(change==='session')host.sessionId='other';
      if(change==='workspace')host.workspace={...host.workspace};
      if(change==='permission')host.readOnly=true;
      if(change==='owner')owns=false;
      if(change==='contents')raw.opaque={unrelated:'期间修改'};
      gate.resolve();await assert.rejects(pending,/画布已变化/);if(change==='contents')delete raw.opaque;Object.assign(host,prior);
    }
    assert.equal(calls.length,0);
  }finally{Object.defineProperty(globalThis,'crypto',{configurable:true,value:real});}
});

test('the old-service preview also stops when its author no longer owns the input',async t=>{
  const {service,client,calls}=await fixture(t,false),gate=Promise.withResolvers(),entered=Promise.withResolvers(),original=client.post;
  client.post=async(...args)=>{const preview=await original(...args);entered.resolve();await gate.promise;return preview;};
  let owns=true;const pending=service.previewCanvasNode('default',input,0,()=>owns);
  await entered.promise;owns=false;gate.resolve();await assert.rejects(pending,/画布已变化/);
  assert.deepEqual(calls.map(item=>item.path),['preview-canvas-node']);
});

test('a missing response keeps the exact request and recovers the planned node',async t=>{
  const {service,host,client,authority,opened}=await fixture(t);let lose=true;const original=client.commitPlan;
  client.commitPlan=async(path,request)=>{const result=await original(path,request);if(lose){lose=false;throw new ProjectPlanResultUnknown(path,request);}return result;};
  const plan=await service.previewCanvasNode('default',input,0,()=>true);
  await assert.rejects(()=>service.commitCanvasNode(plan),ProjectEditOutcomeError);
  const recovered=await service.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'committed');assert.equal(recovered.workspace.editor.snapshot.records.get(plan.recordId).fields.name,'提交主题');
  assert.equal((await authority.snapshot(opened.sessionId,opened.clientId)).revision,1);
});

test('an incomplete success reply is not acknowledged and recovers through the receipt',async t=>{
  const {service,client,authority,opened}=await fixture(t);let alterations=2;const original=client.commitPlan;
  client.commitPlan=async(path,request)=>{const result=await original(path,request);if(alterations-- > 0){const changed=structuredClone(result);changed.workspace.views[0].authoredDisplay.nodeDisplays=[];return changed;}return result;};
  const plan=await service.previewCanvasNode('default',input,0,()=>true);
  await assert.rejects(()=>service.commitCanvasNode(plan),ProjectEditOutcomeError);
  await assert.rejects(()=>service.recoverEditOutcome(()=>true),/已提交节点无法核对/);
  const recovered=await service.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'committed');assert.equal(recovered.workspace.editor.snapshot.records.get(plan.recordId).fields.name,'提交主题');
  assert.equal((await authority.snapshot(opened.sessionId,opened.clientId)).revision,1);
});
