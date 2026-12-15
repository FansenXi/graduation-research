import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {build} from 'esbuild';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/workspace-history.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {encodeProject} from '../../dist/project-files/src/project-codec.js';

const root=fileURLToPath(new URL('../..',import.meta.url));
const bundled=await build({stdin:{contents:"export * from './apps/web-react/src/project-service.ts'; export * from './apps/web-react/src/project-client.ts';",resolveDir:root,sourcefile:'record-client-test.ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService,ProjectClient,ProjectEditOutcomeError}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
const sha=value=>createHash('sha256').update(value).digest('hex');
async function project(plain=false){
  const old=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  old.formatVersion='0.5.2';old.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(old);
  if(plain)delete workspace.views[0].authoredDisplay;
  const bytes=Buffer.from(JSON.stringify(workspace));
  return encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'图层',resources:[{kind:'workspace',path:'workspace.json',size:bytes.length,sha256:sha(bytes)}]},resources:new Map([['workspace.json',bytes]])});
}
async function fixture(t,{legacy=false,layered=false,plain=false}={}){
  const directory=await mkdtemp(join(tmpdir(),'record-direct-')),token=randomUUID(),server=await createProjectServer({root:directory,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,nativeFetch=globalThis.fetch;
  const originals=Object.fromEntries(['document','sessionStorage','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  const storage=new Map(),calls=[];let loss;
  Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:()=>({content:token})}});
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)}});
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async(path,init)=>{
    const url=new URL(path,base);calls.push({path:url.pathname,body:init?.body});
    if(loss==='before'&&url.pathname.endsWith('/commit-record-creation')){loss=undefined;throw new TypeError('lost before send');}
    const response=await nativeFetch(url,init);
    if(loss==='after'&&url.pathname.endsWith('/commit-record-creation')){loss=undefined;await response.arrayBuffer();throw new TypeError('lost response');}
    return response;
  }});
  t.after(async()=>{for(const [key,descriptor] of Object.entries(originals))if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
  const opened=layered?await ProjectClient.open(await project(plain)):await ProjectClient.create('测试项目');
  const snapshot=legacy?{...opened.snapshot,capabilities:{directCanvasNode:true}}:opened.snapshot;
  const host={sessionId:opened.client.sessionId,cacheKey:'project',revision:snapshot.revision,draftRevision:0,pendingDraft:true,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(opened.client,snapshot,snapshot.name);
  return {directory,opened,service,host,calls,storage,lose:value=>{loss=value;}};
}
const fresh=()=>({viewId:'default',recordId:`user:${randomUUID()}`,fields:{},name:'  新记录  '});
const paths=(calls,name)=>calls.filter(item=>item.path.endsWith('/'+name));

test('source creation checks the submitted draft, validates the returned source and recovers the same ID',async t=>{
  const {service,host,opened,calls}=await fixture(t);
  const old=await service.prepareSourceCreation('Earlier','Shelf 1');
  host.draftRevision++;
  await assert.rejects(old.commit,/变化/);
  assert.equal(paths(calls,'commit-source-authoring').length,0);
  const commit=opened.client.commitPlan.bind(opened.client);
  let corrupt=true;
  opened.client.commitPlan=async(...args)=>{
    const result=await commit(...args);
    if(!corrupt)return result;
    corrupt=false;
    const copy=structuredClone(result);
    copy.workspace.sources[0].uri='Shelf 3';
    return copy;
  };
  const plan=await service.prepareSourceCreation(' Current ',' Shelf 2 ');
  assert.ok(Object.isFrozen(plan));
  await assert.rejects(plan.commit,ProjectEditOutcomeError);
  const recovered=await service.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'committed');
  assert.deepEqual(recovered.workspace.exchangeState.raw.sources,[
    {id:plan.id,title:'Current',uri:'Shelf 2',reviewStatus:'unverified'}]);
  const callsToSave=paths(calls,'commit-source-authoring');
  assert.equal(paths(calls,'preview-source-authoring').length,0);
  assert.equal(callsToSave.length,2);
  assert.deepEqual(callsToSave[0].body,callsToSave[1].body);
  await assert.rejects(plan.commit,/变化/);
});

function normalized(workspace,recordId){
  const copy=structuredClone(workspace),record=copy.records.find(item=>item.id===recordId),view=copy.views[0];
  const node=view.authoredDisplay.nodeDisplays.find(item=>item.entityId===recordId);
  let text=JSON.stringify(copy);
  for(const [actual,replacement] of [[record.typeId,'TYPE'],[node.layerId,'LAYER'],[node.id,'DISPLAY']])text=text.replaceAll(actual,replacement);
  return JSON.parse(text);
}

test('new project: one authenticated request equals preview and commit, including undo and redo',async t=>{
  const {service,host,opened,calls}=await fixture(t),intent=fresh(),before=structuredClone(opened.snapshot.workspace);
  assert.equal(opened.snapshot.capabilities.directRecordCreation,true);
  const plan=await service.previewRecordCreation(intent,()=>true);assert.equal(plan.direct,true);
  assert.equal(paths(calls,'preview-record-creation').length,0);
  const direct=await service.commitRecordCreation(plan);
  assert.equal(paths(calls,'commit-record-creation').length,1);
  assert.equal(direct.workspace.editor.snapshot.records.get(intent.recordId).fields.name,'新记录');
  assert.equal(direct.workspace.view.authoredDisplay.nodeDisplays[0].entityId,intent.recordId);
  host.workspace=direct.workspace;host.revision=1;
  const undone=await service.edit({kind:'undo'});assert.deepEqual(undone.workspace.exchangeState.raw,before);
  host.workspace=undone.workspace;host.revision=2;
  const redone=await service.edit({kind:'redo'});assert.deepEqual(redone.workspace.exchangeState.raw,direct.workspace.exchangeState.raw);
  host.workspace=redone.workspace;host.revision=3;
  const undoneAgain=await service.edit({kind:'undo'});host.workspace=undoneAgain.workspace;host.revision=4;
  const snapshot=await opened.client.snapshot(),legacy=new ProjectService(()=>host);
  host.workspace=await legacy.bindRemote(opened.client,{...snapshot,capabilities:{directCanvasNode:true}},snapshot.name);
  const oldPlan=await legacy.previewRecordCreation(intent,()=>true);assert.equal(oldPlan.direct,undefined);
  const old=await legacy.commitRecordCreation(oldPlan);
  assert.deepEqual(normalized(old.workspace.exchangeState.raw,intent.recordId),normalized(direct.workspace.exchangeState.raw,intent.recordId));
  assert.equal(paths(calls,'preview-record-creation').length,1);assert.equal(paths(calls,'commit-record-creation').length,2);
});

test('existing type and layer retain schema, fields, existing displays and extension data',async t=>{
  const {service,host,opened}=await fixture(t,{layered:true}),before=structuredClone(opened.snapshot.workspace);
  const intent={viewId:'view:layers',recordId:`user:${randomUUID()}`,typeId:'fixture.person',fields:{name:'甲'},name:'unused',layerId:'layer:letters',anchorId:'person:a'};
  const plan=await service.previewRecordCreation(intent,()=>true),made=await service.commitRecordCreation(plan),raw=made.workspace.exchangeState.raw;
  assert.deepEqual(raw.records.find(item=>item.id===intent.recordId),{id:intent.recordId,typeId:intent.typeId,schemaVersion:1,fields:{name:'甲'},revision:1});
  const added=raw.views[0].authoredDisplay.nodeDisplays.find(item=>item.entityId===intent.recordId);
  assert.equal(added.layerId,intent.layerId);assert.equal(added.id,`node-display:${plan.requestId}`);
  assert.deepEqual(raw.views[0].authoredDisplay.relationDisplays,before.views[0].authoredDisplay.relationDisplays);
  assert.deepEqual(raw.extension,before.extension);assert.deepEqual(raw.views[1],before.views[1]);
  host.workspace=made.workspace;host.revision=1;
  const undo=await service.edit({kind:'undo'});assert.deepEqual(undo.workspace.exchangeState.raw,before);
  host.workspace=undo.workspace;host.revision=2;
  const snapshot=await opened.client.snapshot(),legacy=new ProjectService(()=>host);
  host.workspace=await legacy.bindRemote(opened.client,{...snapshot,capabilities:{directCanvasNode:true}},snapshot.name);
  const old=await legacy.commitRecordCreation(await legacy.previewRecordCreation(intent,()=>true));
  assert.deepEqual(normalized(old.workspace.exchangeState.raw,intent.recordId),normalized(raw,intent.recordId));
});

test('a view without authored layers creates only the record and remains undoable',async t=>{
  const {service,host,opened}=await fixture(t,{layered:true,plain:true}),before=structuredClone(opened.snapshot.workspace);
  const intent={viewId:'view:layers',recordId:`user:${randomUUID()}`,typeId:'fixture.person',fields:{name:'记录'},name:'记录'};
  const plan=await service.previewRecordCreation(intent,()=>true),made=await service.commitRecordCreation(plan);
  assert.equal(plan.layerId,undefined);assert.equal(made.workspace.editor.snapshot.records.get(intent.recordId).fields.name,'记录');
  assert.deepEqual(made.workspace.view,before.views[0]);
  host.workspace=made.workspace;host.revision=1;assert.deepEqual((await service.edit({kind:'undo'})).workspace.exchangeState.raw,before);
});

test('invalid fields, missing layers and existing IDs never publish a partial transaction',async t=>{
  const {service,host,opened,calls}=await fixture(t,{layered:true});
  const base={viewId:'view:layers',recordId:`user:${randomUUID()}`,typeId:'fixture.person',fields:{},name:'',layerId:'layer:letters'};
  for(const intent of [base,{...base,fields:{name:'ok'},layerId:'missing'},{...base,recordId:'person:a',fields:{name:'改写'}}]){
    try{const plan=await service.previewRecordCreation(intent,()=>true);await assert.rejects(()=>service.commitRecordCreation(plan));}catch(error){assert.match(error.message,/变化|标识/);}
  }
  assert.deepEqual((await opened.client.snapshot()).workspace,opened.snapshot.workspace);
  assert.equal(host.workspace.editor.snapshot.records.size,2);
  assert.equal(paths(calls,'preview-record-creation').length,0);
});

test('owner, draft, capability and result are rechecked before publication and acknowledgement',async t=>{
  const {service,host,calls,opened}=await fixture(t);let owns=true;
  const plan=await service.previewRecordCreation(fresh(),()=>owns);owns=false;
  await assert.rejects(()=>service.commitRecordCreation(plan),/变化/);owns=true;
  await assert.rejects(()=>service.commitRecordCreation(structuredClone(plan)),/变化/);
  plan.record.fields.name='被改';await assert.rejects(()=>service.commitRecordCreation(plan),/变化/);
  const next=await service.previewRecordCreation(fresh(),()=>true);host.draftRevision++;
  await assert.rejects(()=>service.commitRecordCreation(next),/变化/);host.draftRevision--;
  assert.equal(paths(calls,'commit-record-creation').length,0);
  const original=opened.client.commitPlan.bind(opened.client);let damage=true;
  opened.client.commitPlan=async(...args)=>{const result=await original(...args);if(damage){damage=false;const altered=structuredClone(result);altered.workspace.views[0].authoredDisplay.nodeDisplays=[];return altered;}return result;};
  const ready=await service.previewRecordCreation(fresh(),()=>true);
  await assert.rejects(()=>service.commitRecordCreation(ready),ProjectEditOutcomeError);
  const recovered=await service.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'committed');assert.equal(recovered.workspace.editor.snapshot.records.has(ready.record.id),true);
});

test('lost HTTP response survives reload and replays exactly one creation',async t=>{
  const {service,opened,calls,storage,lose}=await fixture(t),plan=await service.previewRecordCreation(fresh(),()=>true);
  lose('after');await assert.rejects(()=>service.commitRecordCreation(plan),ProjectEditOutcomeError);
  const pending=[...storage.values()].map(v=>{try{return JSON.parse(v);}catch{return null;}}).find(v=>v?.path==='commit-record-creation');
  assert.equal(pending.request.requestId,plan.requestId);assert.equal(pending.request.direct,true);
  const resumed=await ProjectClient.resume(opened.client.sessionId),host={sessionId:resumed.client.sessionId,cacheKey:'project',revision:resumed.snapshot.revision,draftRevision:0,pendingDraft:true,readOnly:false,outcome:()=>{}};
  const restored=new ProjectService(()=>host);host.workspace=await restored.bindRemote(resumed.client,resumed.snapshot,resumed.snapshot.name);
  const recovered=await restored.recoverEditOutcome(()=>true);
  assert.equal(recovered.outcome,'committed');assert.equal(recovered.workspace.editor.snapshot.records.size,1);
  assert.equal(recovered.workspace.editor.snapshot.records.get(plan.record.id).fields.name,'新记录');
  assert.equal(paths(calls,'commit-record-creation').length,2);assert.equal(resumed.client.pending(),undefined);
});

test('unsubmitted requests cannot overwrite a peer or a different workspace at the same revision',async t=>{
  for(const change of ['peer','replacement']){
    const {service,opened,directory,lose}=await fixture(t),plan=await service.previewRecordCreation(fresh(),()=>true);
    lose('before');await assert.rejects(()=>service.commitRecordCreation(plan),ProjectEditOutcomeError);
    if(change==='peer'){
      const peer=new LocalProjectAuthority(directory),connection=await peer.connect(opened.client.sessionId),requestId=randomUUID();
      const intent={viewId:'default',input:{target:{kind:'initial'},position:{x:1,y:2},name:'peer'}};
      const preview=await peer.previewCanvasNode(connection.sessionId,connection.clientId,{expectedRevision:0,requestId,intent});
      await peer.commitCanvasNode(connection.sessionId,connection.clientId,{expectedRevision:0,requestId,intent:preview.intent,previewId:preview.previewId});
    }else{
      const altered=structuredClone(opened.snapshot.workspace);altered.extension={changed:true};
      const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession(opened.snapshot.projectId,altered);
      const path=join(directory,opened.client.sessionId,'history','0000000000000000.json'),record=JSON.parse(await readFile(path,'utf8'));
      record.serialized=api.serializeWorkspaceSession(session);await writeFile(path,JSON.stringify(record)+'\n');
    }
    const result=await service.recoverEditOutcome(()=>true);assert.equal(result.outcome,'not-committed');assert.equal(result.previewExpired,false);
    assert.equal(result.workspace.editor.snapshot.records.has(plan.record.id),false);
  }
});

test('receipt identity binds expected results across clients',async t=>{
  const {service,opened,calls,directory}=await fixture(t),plan=await service.previewRecordCreation(fresh(),()=>true);
  await service.commitRecordCreation(plan);
  const request=JSON.parse(paths(calls,'commit-record-creation')[0].body);
  const authority=new LocalProjectAuthority(directory),peer=await authority.connect(opened.client.sessionId);
  const replay=await authority.commitRecordCreation(peer.sessionId,peer.clientId,request);
  assert.equal(replay.receipt.replayed,true);assert.equal(replay.workspace.records.length,1);
  await assert.rejects(()=>authority.commitRecordCreation(peer.sessionId,peer.clientId,{...request,expected:{...request.expected,layerId:'changed'}}),/reused/);
  assert.equal((await authority.snapshot(peer.sessionId,peer.clientId)).workspace.records.length,1);
});


test('concurrent requests have one durable creation; conflicting expectations never publish',async t=>{
  const {opened,directory}=await fixture(t),workspace=opened.snapshot.workspace;
  const authority=new LocalProjectAuthority(directory),peerAuthority=new LocalProjectAuthority(directory);
  const a=await authority.connect(opened.client.sessionId),b=await peerAuthority.connect(opened.client.sessionId);
  const requestId=randomUUID(),recordId=`user:${randomUUID()}`,typeId=`record.default.${requestId}`;
  const request={direct:true,expectedRevision:0,requestId,expectedWorkspaceSha256:sha(JSON.stringify(workspace)),
    intent:{viewId:'default',recordId,fields:{},name:'并发'},
    expected:{record:{id:recordId,typeId,schemaVersion:1,fields:{name:'并发'}},layerId:`layer:${requestId}`,displayId:`node-display:${requestId}`}};
  const wrong={...request,requestId:randomUUID(),expected:{...request.expected,record:{...request.expected.record,fields:{name:'篡改'}}}};
  await assert.rejects(()=>authority.commitRecordCreation(a.sessionId,a.clientId,wrong),/结果已变化/);
  assert.deepEqual((await authority.snapshot(a.sessionId,a.clientId)).workspace,workspace);
  const outcomes=await Promise.all([authority.commitRecordCreation(a.sessionId,a.clientId,request),peerAuthority.commitRecordCreation(b.sessionId,b.clientId,request)]);
  assert.deepEqual(outcomes.map(item=>item.receipt.replayed).sort(),[false,true]);
  assert.deepEqual(outcomes[0].workspace,outcomes[1].workspace);assert.equal(outcomes[0].workspace.records.length,1);
  const competitor={...request,requestId:randomUUID()};
  await assert.rejects(()=>peerAuthority.commitRecordCreation(b.sessionId,b.clientId,competitor),/变化|失效|stale/);
});

test('a later edit after a lost reply leaves the original creation unresolved',async t=>{
  const {service,opened,directory,lose}=await fixture(t),plan=await service.previewRecordCreation(fresh(),()=>true);
  lose('after');await assert.rejects(()=>service.commitRecordCreation(plan),ProjectEditOutcomeError);
  const peer=new LocalProjectAuthority(directory),connected=await peer.connect(opened.client.sessionId);
  await peer.commit(connected.sessionId,connected.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  await assert.rejects(()=>service.recoverEditOutcome(()=>true),/其他操作已修改工作区/);
  assert.equal(opened.client.pending().request.requestId,plan.requestId);
});


test('draft and input ownership changes while computing the digest prevent submission',async t=>{
  const {service,host,calls}=await fixture(t),real=globalThis.crypto;
  try{
    for(const change of ['draft','owner','workspace','permission']){
      const gate=Promise.withResolvers(),before={...host};let owns=true;
      Object.defineProperty(globalThis,'crypto',{configurable:true,value:{randomUUID:()=>real.randomUUID(),subtle:{digest:async(...args)=>{await gate.promise;return real.subtle.digest(...args);}}}});
      const pending=service.previewRecordCreation(fresh(),()=>owns);
      if(change==='draft')host.draftRevision++;
      if(change==='owner')owns=false;
      if(change==='workspace')host.workspace={...host.workspace};
      if(change==='permission')host.readOnly=true;
      gate.resolve();await assert.rejects(pending,/变化/);Object.assign(host,before);
    }
    assert.equal(paths(calls,'commit-record-creation').length,0);
  }finally{Object.defineProperty(globalThis,'crypto',{configurable:true,value:real});}
});

test('a client without digest support retains the service preview flow',async t=>{
  const {service,opened,calls}=await fixture(t),real=globalThis.crypto,post=opened.client.post.bind(opened.client);
  try{
    // Restore crypto before the same-process HTTP server decodes the request.
    opened.client.post=(...args)=>{Object.defineProperty(globalThis,'crypto',{configurable:true,value:real});return post(...args);};
    Object.defineProperty(globalThis,'crypto',{configurable:true,value:{randomUUID:()=>real.randomUUID()}});
    const plan=await service.previewRecordCreation(fresh(),()=>true);
    assert.equal(plan.direct,undefined);await service.commitRecordCreation(plan);
    assert.equal(paths(calls,'preview-record-creation').length,1);assert.equal(paths(calls,'commit-record-creation').length,1);
  }finally{Object.defineProperty(globalThis,'crypto',{configurable:true,value:real});}
});

test('two independent creation requests from the same revision cannot both publish',async t=>{
  const {opened,directory}=await fixture(t),workspace=opened.snapshot.workspace;
  const left=new LocalProjectAuthority(directory),right=new LocalProjectAuthority(directory);
  const a=await left.connect(opened.client.sessionId),b=await right.connect(opened.client.sessionId);
  const request=name=>{
    const requestId=randomUUID(),recordId=`user:${randomUUID()}`,typeId=`record.default.${requestId}`;
    return {direct:true,expectedRevision:0,requestId,expectedWorkspaceSha256:sha(JSON.stringify(workspace)),
      intent:{viewId:'default',recordId,fields:{},name},
      expected:{record:{id:recordId,typeId,schemaVersion:1,fields:{name}},layerId:`layer:${requestId}`,displayId:`node-display:${requestId}`}};
  };
  const results=await Promise.allSettled([
    left.commitRecordCreation(a.sessionId,a.clientId,request('甲')),
    right.commitRecordCreation(b.sessionId,b.clientId,request('乙')),
  ]);
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  assert.match(results.find(item=>item.status==='rejected').reason.message,/变化|失效|stale/);
  const current=await left.snapshot(a.sessionId,a.clientId);
  assert.equal(current.revision,1);assert.equal(current.workspace.records.length,1);
});
