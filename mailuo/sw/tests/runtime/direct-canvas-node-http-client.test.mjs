import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/workspace-history.js';

const root=fileURLToPath(new URL('../..',import.meta.url));
const bundled=await build({stdin:{contents:"export * from './apps/web-react/src/project-service.ts'; export * from './apps/web-react/src/project-client.ts';",resolveDir:root,sourcefile:'http-client-test.ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService,ProjectClient,ProjectEditOutcomeError}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
async function fixture(t,stripCapability=false){
  const directory=await mkdtemp(join(tmpdir(),'mailuo-direct-node-http-')),token=randomUUID(),server=await createProjectServer({root:directory,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,nativeFetch=globalThis.fetch;
  const originals=Object.fromEntries(['document','sessionStorage','localStorage','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  const storage=new Map(),local=new Map(),calls=[];let lose,lostPath;
  const drop=(when,path='commit-canvas-node')=>{lose=when;lostPath='/'+path;};
  Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:()=>({content:token})}});
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)}});
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>local.get(k)??null,setItem:(k,v)=>local.set(k,String(v))}});
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async(path,init)=>{
    const url=new URL(path,base);calls.push({path:url.pathname,method:init?.method??'GET'});
    if(lose==='before'&&url.pathname.endsWith(lostPath)){lose=undefined;throw new TypeError('simulated loss before send');}
    const response=await nativeFetch(url,init);
    if(lose==='after'&&url.pathname.endsWith(lostPath)){lose=undefined;await response.arrayBuffer();throw new TypeError('simulated response loss');}
    return response;
  }});
  t.after(async()=>{for(const [key,descriptor] of Object.entries(originals))if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
  const opened=await ProjectClient.create('真实请求'),snapshot=stripCapability?{...opened.snapshot,capabilities:{directFieldIntent:true}}:opened.snapshot;
  const host={sessionId:opened.client.sessionId,cacheKey:'project',revision:0,draftRevision:0,pendingDraft:true,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(opened.client,snapshot,snapshot.name);
  return {service,host,opened,calls,loseNext:path=>drop('after',path),loseBeforeNext:path=>drop('before',path),storage,local,directory};
}
const input={target:{kind:'initial'},position:{x:4,y:7},name:'HTTP 直提'};

test('real ProjectClient uses one authenticated commit and a negotiated delta',async t=>{
  const {service,calls}=await fixture(t);const plan=await service.previewCanvasNode('default',input,0,()=>true);assert.equal(plan.direct,true);
  const result=await service.commitCanvasNode(plan);
  assert.equal(result.workspace.editor.snapshot.records.get(plan.recordId).fields.name,input.name);
  assert.deepEqual(calls.filter(x=>x.path.endsWith('/preview-canvas-node')),[]);
  assert.equal(calls.filter(x=>x.path.endsWith('/commit-canvas-node')).length,1);
});

test('a service advertising only field support uses preview and commit',async t=>{
  const {service,calls}=await fixture(t,true);const plan=await service.previewCanvasNode('default',input,0,()=>true);assert.equal(plan.direct,undefined);
  const result=await service.commitCanvasNode(plan);assert.equal(result.workspace.editor.snapshot.records.get(plan.recordId).fields.name,input.name);
  assert.equal(calls.filter(x=>x.path.endsWith('/preview-canvas-node')).length,1);assert.equal(calls.filter(x=>x.path.endsWith('/commit-canvas-node')).length,1);
});

test('after a lost HTTP response and refresh, the original request is replayed exactly once',async t=>{
  const {service,opened,calls,loseNext,storage,local}=await fixture(t);const plan=await service.previewCanvasNode('default',input,0,()=>true);
  loseNext();await assert.rejects(()=>service.commitCanvasNode(plan),ProjectEditOutcomeError);
  const stored=[...storage.values()].map(value=>{try{return JSON.parse(value);}catch{return null;}}).find(value=>value?.path==='commit-canvas-node');
  assert.equal(stored.request.requestId,plan.requestId);assert.equal(stored.request.direct,true);
  const resumed=await ProjectClient.resume(opened.client.sessionId),host={sessionId:opened.client.sessionId,cacheKey:'project',revision:resumed.snapshot.revision,draftRevision:0,pendingDraft:true,readOnly:false,outcome:()=>{}};
  const restored=new ProjectService(()=>host);host.workspace=await restored.bindRemote(resumed.client,resumed.snapshot,resumed.snapshot.name);
  assert.equal(local.get('mailuo.last-edited-session.v1:'+opened.snapshot.projectId),undefined);
  const recovered=await restored.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');
  assert.equal(local.get('mailuo.last-edited-session.v1:'+opened.snapshot.projectId),opened.client.sessionId);
  assert.equal(recovered.workspace.editor.snapshot.records.size,1);assert.equal(recovered.workspace.editor.snapshot.records.get(plan.recordId).fields.name,input.name);
  assert.equal(calls.filter(x=>x.path.endsWith('/commit-canvas-node')).length,2);
  assert.equal(resumed.client.pending(),undefined);
});

test('an unsubmitted request recovers as not committed after another client advances',async t=>{
  const {service,opened,loseBeforeNext,directory,local}=await fixture(t),plan=await service.previewCanvasNode('default',input,0,()=>true);
  loseBeforeNext();await assert.rejects(()=>service.commitCanvasNode(plan),ProjectEditOutcomeError);
  const peer=new LocalProjectAuthority(directory),connected=await peer.connect(opened.client.sessionId),requestId=randomUUID();
  const intent={viewId:'default',input:{target:{kind:'initial'},position:{x:8,y:9},name:'另一客户端'}};
  const preview=await peer.previewCanvasNode(connected.sessionId,connected.clientId,{expectedRevision:0,requestId,intent});
  await peer.commitCanvasNode(connected.sessionId,connected.clientId,{expectedRevision:0,requestId,intent:preview.intent,previewId:preview.previewId});
  const recovered=await service.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'not-committed');assert.equal(recovered.previewExpired,false);
  assert.equal(local.get('mailuo.last-edited-session.v1:'+opened.snapshot.projectId),undefined);
  assert.equal(recovered.workspace.editor.snapshot.records.size,1);assert.equal(recovered.workspace.editor.snapshot.records.has(plan.recordId),false);
  assert.equal(opened.client.pending(),undefined);
});

test('recovery preserves an unresolved request when a later edit removed its node',async t=>{
  const {service,opened,loseNext,directory}=await fixture(t),plan=await service.previewCanvasNode('default',input,0,()=>true);
  loseNext();await assert.rejects(()=>service.commitCanvasNode(plan),ProjectEditOutcomeError);
  const peer=new LocalProjectAuthority(directory),connected=await peer.connect(opened.client.sessionId);
  await peer.commit(connected.sessionId,connected.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  await assert.rejects(()=>service.recoverEditOutcome(()=>true),/其他操作已修改工作区/);
  assert.equal(opened.client.pending().request.requestId,plan.requestId);
});

test('recovery rejects a different workspace at the same revision and releases the uncommitted request',async t=>{
  const {service,opened,loseBeforeNext,directory}=await fixture(t),plan=await service.previewCanvasNode('default',input,0,()=>true);
  loseBeforeNext();await assert.rejects(()=>service.commitCanvasNode(plan),ProjectEditOutcomeError);
  const changed=structuredClone(opened.snapshot.workspace);changed.extension={marker:'外部替换'};
  const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession(opened.snapshot.projectId,changed);
  const path=join(directory,opened.client.sessionId,'history','0000000000000000.json'),record=JSON.parse(await readFile(path,'utf8'));
  record.serialized=api.serializeWorkspaceSession(session);await writeFile(path,JSON.stringify(record)+'\n');
  const recovered=await service.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'not-committed');assert.equal(recovered.previewExpired,false);
  assert.deepEqual(recovered.workspace.exchangeState.raw,changed);assert.equal(recovered.workspace.editor.snapshot.records.has(plan.recordId),false);
  assert.equal(opened.client.pending(),undefined);
});

test('a real view-only delta and its undo keep the graph while changing the displayed layer',async t=>{
  const {service,host}=await fixture(t);
  const before=host.workspace;
  const created=(await service.commitCanvasNode(await service.previewCanvasNode('default',input,0,()=>true))).workspace;
  assert.notStrictEqual(created.editor,before.editor);
  host.workspace=created;
  const layer=created.view.authoredDisplay.layers[0];
  const toggled=(await service.commitLayerVisibility(created.view.id,{type:'visibility',id:layer.id,visible:!layer.visible})).workspace;
  assert.strictEqual(toggled.editor,created.editor);
  assert.equal(toggled.view.authoredDisplay.layers[0].visible,!layer.visible);
  assert.notStrictEqual(toggled.exchangeState.raw,created.exchangeState.raw);
  host.workspace=toggled;
  const restored=(await service.edit({kind:'undo'})).workspace;
  assert.strictEqual(restored.editor,created.editor);
  assert.equal(JSON.stringify(restored.exchangeState.raw),JSON.stringify(created.exchangeState.raw));
  host.workspace=restored;
  const empty=(await service.edit({kind:'undo'})).workspace;
  assert.notStrictEqual(empty.editor,created.editor);
  assert.equal(empty.editor.snapshot.records.size,0);
});


test('a stale history retry keeps its reservation until an authoritative non-commit can be adopted',async t=>{
  const {service,opened,host,loseBeforeNext,directory}=await fixture(t);
  host.workspace=(await service.commitCanvasNode(await service.previewCanvasNode('default',input,0,()=>true))).workspace;
  loseBeforeNext('commit');
  await assert.rejects(service.edit({kind:'undo'}),ProjectEditOutcomeError);
  const pending=opened.client.pending();
  const peer=new LocalProjectAuthority(directory),connected=await peer.connect(opened.client.sessionId);
  const won=await peer.commit(connected.sessionId,connected.clientId,{requestId:randomUUID(),expectedRevision:1,action:{kind:'undo'}});
  let checks=0;
  await assert.rejects(service.recoverEditOutcome(()=>++checks===1),/草稿仍然保留/);
  assert.deepEqual(opened.client.pending(),pending);
  const recovered=await service.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'not-committed');
  assert.deepEqual(recovered.workspace.exchangeState.raw,won.workspace);
  assert.equal(opened.client.pending(),undefined);
  assert.equal(await opened.client.revision(),won.revision);
});

test('conflicting durable request identity is never treated as a stale uncommitted request',async t=>{
  const {service,opened,host,loseBeforeNext,directory}=await fixture(t);
  host.workspace=(await service.commitCanvasNode(await service.previewCanvasNode('default',input,0,()=>true))).workspace;
  loseBeforeNext('commit');
  await assert.rejects(service.edit({kind:'undo'}),ProjectEditOutcomeError);
  const pending=opened.client.pending(),peer=new LocalProjectAuthority(directory),other=await peer.connect(opened.client.sessionId);
  const record=other.workspace.records[0];
  const action={kind:'edit',operations:[{type:'record.upsert',expectedRevision:record.revision,value:{...record,fields:{...record.fields,name:'另一笔修改'}}}]};
  await peer.commit(other.sessionId,other.clientId,{...pending.request,action});
  await assert.rejects(service.recoverEditOutcome(()=>true),/request ID was reused/);
  assert.deepEqual(opened.client.pending(),pending);
  assert.equal((await opened.client.snapshot()).workspace.records[0].fields.name,'另一笔修改');
});

for(const lost of [false,true]){
  test('a later layer draft cannot alter an in-flight '+(lost?'replay':'acknowledgement'),async t=>{
    const {service,host,opened,loseNext}=await fixture(t);
    const created=(await service.commitCanvasNode(await service.previewCanvasNode('default',input,0,()=>true))).workspace;
    host.workspace=created;
    const layer=created.view.authoredDisplay.layers[0],visible=!layer.visible;
    const draft={type:'visibility',id:layer.id,visible};
    if(lost)loseNext('commit-layer-visibility');
    const pending=service.commitLayerVisibility(created.view.id,draft);
    draft.visible=!visible;draft.id='another-draft';
    let result;
    if(lost){
      await assert.rejects(pending,ProjectEditOutcomeError);
      assert.equal(opened.client.pending().request.intent.action.id,layer.id);
      result=await service.recoverEditOutcome(()=>true);
      assert.equal(result.outcome,'committed');
    }else result=await pending;
    assert.equal(result.workspace.view.authoredDisplay.layers[0].visible,visible);
    assert.equal(opened.client.pending(),undefined);
    assert.equal(await opened.client.revision(),2);
    host.workspace=result.workspace;
    assert.deepEqual((await service.edit({kind:'undo'})).workspace.exchangeState.raw,created.exchangeState.raw);
  });
}

test('a confirmed rename promotes that session, but unchanged or failed renames do not',async t=>{
  const {service,opened,local}=await fixture(t),key='mailuo.last-edited-session.v1:'+opened.snapshot.projectId;
  await service.renameProject('真实请求');assert.equal(local.get(key),undefined);
  await assert.rejects(service.renameProject(''),/项目名称/);assert.equal(local.get(key),undefined);
  await service.renameProject('修改后名称');assert.equal(local.get(key),opened.client.sessionId);
});
