import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {copyFile,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {canvasNodeRequestIds} from '../../dist/workspace-commands/src/canvas-node-create.js';
import {canvasLinkRequestIds} from '../../dist/workspace-commands/src/canvas-link.js';
import {decodeProject,encodeProject,replaceEditedProjectWorkspace} from '../../dist/project-files/src/project-codec.js';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const nodeInput=(target,name,x)=>({target,position:{x,y:10},name});
const directNode=(workspace,revision,input,requestId=randomUUID())=>({direct:true,expectedRevision:revision,requestId,expectedWorkspaceSha256:hash(workspace),intent:{viewId:'default',input}});
const directLink=(workspace,revision,intent,requestId=randomUUID())=>({direct:true,expectedRevision:revision,requestId,expectedWorkspaceSha256:hash(workspace),intent});
async function seed(authority,opened){
  const first=directNode(opened.workspace,0,nodeInput({kind:'initial'},'甲',0));
  const one=await authority.commitCanvasNode(opened.sessionId,opened.clientId,first),layer=canvasNodeRequestIds(first.requestId)('layer');
  const second=directNode(one.workspace,1,nodeInput({kind:'existing',layerId:layer,visible:true},'乙',20));
  const two=await authority.commitCanvasNode(opened.sessionId,opened.clientId,second);
  const a=canvasNodeRequestIds(first.requestId),b=canvasNodeRequestIds(second.requestId);
  return {snapshot:two,source:a('node-display'),target:b('node-display'),sourceId:a('record'),targetId:b('record')};
}
async function setup(t){
  const directory=await mkdtemp(join(tmpdir(),'mailuo-direct-link-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(directory),opened=await authority.create('连线');
  return {directory,authority,opened,...await seed(authority,opened)};
}
const intentOf=sample=>({viewId:'default',sourceDisplayId:sample.source,targetDisplayId:sample.target,selection:{kind:'new'}});

test('direct link publishes one reversible relation and durable idempotent receipt',async t=>{
  const s=await setup(t),intent=intentOf(s),request=directLink(s.snapshot.workspace,2,intent),ids=canvasLinkRequestIds(request.requestId);
  assert.equal(s.opened.capabilities.directCanvasLink,true);
  const result=await s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,request);
  assert.equal(result.revision,3);assert.equal(result.capabilities.directCanvasLink,true);
  const relation=result.workspace.relations.find(x=>x.id===ids.relationId);
  assert.equal(relation.typeId,ids.typeId);assert.deepEqual(relation.roles,{source:[s.sourceId],target:[s.targetId]});
  const display=result.workspace.views[0].authoredDisplay.relationDisplays.find(x=>x.id===ids.displayId);
  assert.deepEqual(display.branches.map(x=>[x.id,x.nodeDisplayId]),[[ids.sourceBranchId,s.source],[ids.targetBranchId,s.target]]);
  assert.equal(result.workspace.mailuoEditorPreferences.defaultCanvasRelationTypeId,ids.typeId);
  await assert.rejects(()=>s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,{...request,expectedWorkspaceSha256:'0'.repeat(64)}),/reused/);
  await assert.rejects(()=>s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,{...request,intent:{...intent,targetDisplayId:s.source}}),/reused/);
  const restart=new LocalProjectAuthority(s.directory),peer=await restart.connect(s.opened.sessionId);
  const replay=await restart.commitCanvasLink(s.opened.sessionId,peer.clientId,request);assert.equal(replay.receipt.replayed,true);assert.deepEqual(replay.workspace,result.workspace);
  const undone=await restart.commit(s.opened.sessionId,peer.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,s.snapshot.workspace);
  const redone=await restart.commit(s.opened.sessionId,peer.clientId,{expectedRevision:4,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redone.workspace,result.workspace);
});

test('direct envelope binds the baseline and rejects caller supplied identities',async t=>{
  const s=await setup(t),intent=intentOf(s),req=directLink(s.snapshot.workspace,2,intent),commit=input=>s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,input);
  for(const bad of [{...req,previewId:'chosen'},{...req,requestId:'invalid'},{...req,expectedWorkspaceSha256:'oops'},
    {...req,intent:{...intent,relationId:'chosen'}},{...req,intent:{...intent,selection:{kind:'new',id:'chosen'}}}])
    await assert.rejects(()=>commit(bad),/请求无效/);
  await assert.rejects(()=>commit({...req,expectedWorkspaceSha256:'0'.repeat(64)}),/失效/);
  await assert.rejects(()=>commit({expectedRevision:2,requestId:req.requestId,intent}),/失效/);
  const path=join(s.directory,s.opened.sessionId,'history','0000000000000002.json'),original=await readFile(path,'utf8'),stored=JSON.parse(original);
  stored.extra={sameRevision:true};await writeFile(path,JSON.stringify(stored)+'\n');
  await assert.rejects(()=>commit(req),/checksum|chain/);
  await writeFile(path,original);
  assert.deepEqual((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace,s.snapshot.workspace);
});

test('a valid externally replaced workspace at the same revision fails the digest check',async t=>{
  const s=await setup(t),request=directLink(s.snapshot.workspace,2,intentOf(s));
  const archive=await s.authority.export(s.opened.sessionId,s.opened.clientId,2),project=await decodeProject(archive.bytes);
  const changed=structuredClone(s.snapshot.workspace);changed.extra={sameRevision:'外部替换'};
  const replacement=await s.authority.open(await encodeProject(await replaceEditedProjectWorkspace(project,changed)));
  const layer=changed.views[0].authoredDisplay.layers[0].id;
  for(const [revision,visible] of [[0,false],[1,true]])
    await s.authority.commitLayerVisibility(replacement.sessionId,replacement.clientId,{expectedRevision:revision,requestId:randomUUID(),intent:{viewId:'default',action:{type:'visibility',id:layer,visible}}});
  const source=join(s.directory,replacement.sessionId,'history'),target=join(s.directory,s.opened.sessionId,'history');
  for(const number of ['0000000000000000.json','0000000000000001.json','0000000000000002.json'])await copyFile(join(source,number),join(target,number));
  const live=await s.authority.snapshot(s.opened.sessionId,s.opened.clientId);assert.equal(live.revision,2);assert.deepEqual(live.workspace,changed);
  await assert.rejects(()=>s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,request),/失效/);
  assert.deepEqual((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace,changed);
});

test('existing multi-role candidates and nonautomatic type selection cannot bypass confirmation',async t=>{
  const s=await setup(t),first=directLink(s.snapshot.workspace,2,intentOf(s));
  const result=await s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,first);
  const same={...intentOf(s),selection:{kind:'type',id:canvasLinkRequestIds(first.requestId).typeId}};
  await assert.rejects(()=>s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,directLink(result.workspace,3,same)),/选择或补全/);
  const explicit={...intentOf(s),selection:{kind:'new'}};
  await assert.rejects(()=>s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,directLink(result.workspace,3,explicit)),/选择或补全/);
  await assert.rejects(()=>s.authority.previewCanvasLink(s.opened.sessionId,s.opened.clientId,{expectedRevision:3,requestId:randomUUID(),intent:explicit}),/duplicate direct relation/);
  assert.equal((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace.relations.length,1);
});

test('required roles and fields retain the details form path',async t=>{
  const s=await setup(t),type={id:'relation:details',version:1,label:'详情',roles:{source:{min:1,max:1},target:{min:1,max:1},witness:{min:1,max:1}},fields:[]};
  const changed=await s.authority.commit(s.opened.sessionId,s.opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'edit',operations:[{type:'schema.relation.publish',value:type},{type:'project.preference.canvas-link-type',typeId:type.id}]}});
  const intent={...intentOf(s),selection:{kind:'type',id:type.id}};
  await assert.rejects(()=>s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,directLink(changed.workspace,3,intent)),/选择或补全/);
  const preview=await s.authority.previewCanvasLink(s.opened.sessionId,s.opened.clientId,{expectedRevision:3,requestId:randomUUID(),intent});
  assert.equal(preview.requiresDetails,true);assert.deepEqual(preview.roles,{source:[s.sourceId],target:[s.targetId]});
});

test('independent sessions race under the same durable compare-and-swap',async t=>{
  const s=await setup(t),peerAuthority=new LocalProjectAuthority(s.directory),peer=await peerAuthority.connect(s.opened.sessionId),intent=intentOf(s);
  const a=directLink(s.snapshot.workspace,2,intent),b=directLink(s.snapshot.workspace,2,intent);
  const results=await Promise.allSettled([s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,a),peerAuthority.commitCanvasLink(s.opened.sessionId,peer.clientId,b)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace.relations.length,1);
});

const root=fileURLToPath(new URL('../..',import.meta.url));
const bundle=await build({stdin:{contents:"export * from './apps/web-react/src/project-service.ts'; export * from './apps/web-react/src/project-client.ts';",resolveDir:root,sourcefile:'direct-link-client.ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService,ProjectClient,ProjectEditOutcomeError}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
async function httpFixture(t,older=false){
  const directory=await mkdtemp(join(tmpdir(),'mailuo-direct-link-http-')),token=randomUUID(),server=await createProjectServer({root:directory,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,nativeFetch=globalThis.fetch,storage=new Map(),calls=[];let loss;
  const originals=Object.fromEntries(['document','sessionStorage','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:()=>({content:token})}});
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)}});
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async(path,init)=>{
    const url=new URL(path,base),body=init?.body?JSON.parse(init.body):undefined;calls.push({operation:url.pathname.split('/').at(-1),method:init?.method??'GET',body});
    if(loss==='before'&&url.pathname.endsWith('/commit-canvas-link')){loss=undefined;throw new TypeError('lost before send');}
    const response=await nativeFetch(url,init);
    if(loss==='after'&&url.pathname.endsWith('/commit-canvas-link')){loss=undefined;await response.arrayBuffer();throw new TypeError('lost reply');}
    return response;
  }});
  t.after(async()=>{for(const [key,descriptor] of Object.entries(originals))if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
  const opened=await ProjectClient.create('HTTP 连线'),authority=new LocalProjectAuthority(directory),peer=await authority.connect(opened.client.sessionId),seeded=await seed(authority,peer);
  const current=await opened.client.snapshot(),snapshot=older?{...current,capabilities:{directFieldIntent:true,directCanvasNode:true}}:current;
  const host={sessionId:opened.client.sessionId,cacheKey:'project',revision:2,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(opened.client,snapshot,snapshot.name);
  calls.length=0;
  return {service,host,opened,seeded,calls,storage,directory,authority,peer,lose:mode=>{loss=mode;}};
}

test('verified unambiguous target sends one authenticated link POST',async t=>{
  const s=await httpFixture(t),intent=intentOf(s.seeded),checked=await s.service.verifiedCanvasTarget(s.seeded.sourceId,s.seeded.targetId);
  assert.deepEqual(checked.candidates,[]);const plan=await s.service.previewCanvasLink(intent,{ownsInput:()=>true});assert.equal(plan.direct,true);
  const result=await s.service.commitCanvasLink(plan),ids=canvasLinkRequestIds(plan.requestId);
  assert.equal(result.workspace.editor.snapshot.relations.get(ids.relationId).typeId,ids.typeId);
  assert.deepEqual(s.calls.map(x=>x.operation),['snapshot','commit-canvas-link']);assert.equal(s.calls[1].body.direct,true);
  assert.equal('previewId' in s.calls[1].body,false);
});

test('old services and explicit selections retain the preview round trip',async t=>{
  const s=await httpFixture(t,true),intent=intentOf(s.seeded);await s.service.verifiedCanvasTarget(s.seeded.sourceId,s.seeded.targetId);
  const plan=await s.service.previewCanvasLink(intent,{ownsInput:()=>true});assert.equal(plan.direct,undefined);
  await s.service.commitCanvasLink(plan);assert.deepEqual(s.calls.map(x=>x.operation),['snapshot','preview-canvas-link','commit-canvas-link']);
});

test('local direct plan cannot be forged or outlive workspace, draft, permission or owner changes',async t=>{
  const s=await httpFixture(t),intent=intentOf(s.seeded);let owner=true;
  const plan=await s.service.previewCanvasLink(intent,{ownsInput:()=>owner});
  owner=false;await assert.rejects(()=>s.service.commitCanvasLink(plan),/变化/);owner=true;
  await assert.rejects(()=>s.service.commitCanvasLink(structuredClone(plan)),/变化/);
  plan.intent.targetDisplayId='forged';await assert.rejects(()=>s.service.commitCanvasLink(plan),/变化/);
  for(const change of ['draft','session','permission','contents']){
    const next=await s.service.previewCanvasLink(intent,{ownsInput:()=>true}),old={...s.host};
    if(change==='draft')s.host.draftRevision++;
    if(change==='session')s.host.sessionId='different';
    if(change==='permission')s.host.readOnly=true;
    if(change==='contents')s.host.workspace.exchangeState.raw.extra='changed';
    await assert.rejects(()=>s.service.commitCanvasLink(next),/变化/);
    if(change==='contents')delete s.host.workspace.exchangeState.raw.extra;Object.assign(s.host,old);
  }
  assert.deepEqual(s.calls,[]);
});

test('lost HTTP response survives refresh and replays the identical link once',async t=>{
  const s=await httpFixture(t),plan=await s.service.previewCanvasLink(intentOf(s.seeded),{ownsInput:()=>true});s.lose('after');
  await assert.rejects(()=>s.service.commitCanvasLink(plan),ProjectEditOutcomeError);
  const pending=s.opened.client.pending();assert.equal(pending.path,'commit-canvas-link');assert.equal(pending.request.requestId,plan.requestId);
  const resumed=await ProjectClient.resume(s.opened.client.sessionId),host={sessionId:resumed.client.sessionId,cacheKey:'project',revision:resumed.snapshot.revision,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(resumed.client,resumed.snapshot,resumed.snapshot.name);
  const recovered=await service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');
  assert.equal(recovered.workspace.editor.snapshot.relations.size,1);assert.equal(resumed.client.pending(),undefined);
  assert.equal(s.calls.filter(x=>x.operation==='commit-canvas-link').length,2);
});

test('unsubmitted request with newer revision recovers as not committed',async t=>{
  const s=await httpFixture(t),plan=await s.service.previewCanvasLink(intentOf(s.seeded),{ownsInput:()=>true});s.lose('before');
  await assert.rejects(()=>s.service.commitCanvasLink(plan),ProjectEditOutcomeError);
  await s.authority.commit(s.peer.sessionId,s.peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});
  const recovered=await s.service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'not-committed');assert.equal(recovered.previewExpired,false);
  assert.equal(recovered.workspace.editor.snapshot.relations.size,0);assert.equal(s.opened.client.pending(),undefined);
});

test('intervening undo after a lost response leaves the original result unresolved',async t=>{
  const s=await httpFixture(t),plan=await s.service.previewCanvasLink(intentOf(s.seeded),{ownsInput:()=>true});s.lose('after');
  await assert.rejects(()=>s.service.commitCanvasLink(plan),ProjectEditOutcomeError);
  await s.authority.commit(s.peer.sessionId,s.peer.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}});
  await assert.rejects(()=>s.service.recoverEditOutcome(()=>true),/其他操作已修改工作区/);
  assert.equal(s.opened.client.pending().request.requestId,plan.requestId);
});

test('compatible saved default is direct while an explicit selection retains preview',async t=>{
  const s=await httpFixture(t),type={id:'relation:default',version:1,label:'默认关系',roles:{source:{min:1,max:1},target:{min:1,max:1}},fields:[]};
  const result=await s.authority.commit(s.peer.sessionId,s.peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'edit',operations:[{type:'schema.relation.publish',value:type},{type:'project.preference.canvas-link-type',typeId:type.id}]}});
  const snapshot=await s.opened.client.snapshot();s.host.revision=3;s.host.workspace=await s.service.bindRemote(s.opened.client,snapshot,snapshot.name);s.calls.length=0;
  const intent={...intentOf(s.seeded),selection:{kind:'type',id:type.id}};
  const explicit=await s.service.previewCanvasLink(intent);assert.equal(explicit.direct,undefined);assert.equal(s.calls[0].operation,'preview-canvas-link');
  s.calls.length=0;const automatic=await s.service.previewCanvasLink(intent,{ownsInput:()=>true});assert.equal(automatic.direct,true);
  const made=await s.service.commitCanvasLink(automatic);assert.equal(made.workspace.editor.snapshot.relations.get(canvasLinkRequestIds(automatic.requestId).relationId).typeId,type.id);
  assert.deepEqual(s.calls.map(x=>x.operation),['commit-canvas-link']);assert.equal(result.revision,3);
});

test('a default requiring role completion falls back to the existing details preview',async t=>{
  const s=await httpFixture(t),type={id:'relation:details',version:1,label:'详情',roles:{source:{min:1,max:1},target:{min:1,max:1},witness:{min:1,max:1}},fields:[]};
  await s.authority.commit(s.peer.sessionId,s.peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'edit',operations:[{type:'schema.relation.publish',value:type},{type:'project.preference.canvas-link-type',typeId:type.id}]}});
  const snapshot=await s.opened.client.snapshot();s.host.revision=3;s.host.workspace=await s.service.bindRemote(s.opened.client,snapshot,snapshot.name);s.calls.length=0;
  const preview=await s.service.previewCanvasLink({...intentOf(s.seeded),selection:{kind:'type',id:type.id}},{ownsInput:()=>true});
  assert.equal(preview.requiresDetails,true);assert.deepEqual(preview.roles,{source:[s.seeded.sourceId],target:[s.seeded.targetId]});
  assert.deepEqual(s.calls.map(x=>x.operation),['preview-canvas-link']);
});

test('multi-role existing relations are returned as candidates and block direct creation',async t=>{
  const s=await httpFixture(t),type={id:'relation:multi',version:1,label:'多角色',roles:{source:{min:1,max:1},target:{min:1,max:1},witness:{min:1,max:1}},fields:[]};
  const relation={id:'relation:existing',typeId:type.id,schemaVersion:1,roles:{source:[s.seeded.sourceId],target:[s.seeded.targetId],witness:[s.seeded.sourceId]},fields:{}};
  const changed=await s.authority.commit(s.peer.sessionId,s.peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'edit',operations:[{type:'schema.relation.publish',value:type},{type:'relation.upsert',value:relation},{type:'project.preference.canvas-link-type',typeId:type.id}]}});
  const snapshot=await s.opened.client.snapshot();s.host.revision=3;s.host.workspace=await s.service.bindRemote(s.opened.client,snapshot,snapshot.name);s.calls.length=0;
  const checked=await s.service.verifiedCanvasTarget(s.seeded.sourceId,s.seeded.targetId);assert.deepEqual(checked.candidates.map(x=>x.id),[relation.id]);
  const intent={...intentOf(s.seeded),selection:{kind:'type',id:type.id}};
  await assert.rejects(()=>s.authority.commitCanvasLink(s.peer.sessionId,s.peer.clientId,directLink(changed.workspace,3,intent)),/选择或补全/);
  assert.deepEqual(s.calls.map(x=>x.operation),['snapshot']);
});

test('owner, input, workspace and permission changes during digest stop publication',async t=>{
  const s=await httpFixture(t),real=globalThis.crypto,intent=intentOf(s.seeded);
  try{
    for(const change of ['owner','draft','session','workspace','permission','contents']){
      const gate=Promise.withResolvers(),old={...s.host},raw=s.host.workspace.exchangeState.raw;let owner=true;
      Object.defineProperty(globalThis,'crypto',{configurable:true,value:{randomUUID:()=>real.randomUUID(),subtle:{digest:async(...args)=>{await gate.promise;return real.subtle.digest(...args);}}}});
      const pending=s.service.previewCanvasLink(intent,{ownsInput:()=>owner});
      if(change==='owner')owner=false;if(change==='draft')s.host.draftRevision++;if(change==='session')s.host.sessionId='other';
      if(change==='workspace')s.host.workspace={...s.host.workspace};if(change==='permission')s.host.readOnly=true;if(change==='contents')raw.extra='changed';
      gate.resolve();await assert.rejects(pending,/变化/);if(change==='contents')delete raw.extra;Object.assign(s.host,old);
    }
    assert.deepEqual(s.calls,[]);
  }finally{Object.defineProperty(globalThis,'crypto',{configurable:true,value:real});}
});

test('HTTP direct publication rejects missing service authorization',async t=>{
  const s=await httpFixture(t),request=directLink(s.seeded.snapshot.workspace,2,intentOf(s.seeded));
  const response=await fetch(`/api/sessions/${s.opened.client.sessionId}/commit-canvas-link`,{method:'POST',
    headers:{'content-type':'application/json','x-mailuo-client':s.opened.client.clientId},body:JSON.stringify(request)});
  assert.equal(response.status,401);assert.equal((await s.authority.snapshot(s.peer.sessionId,s.peer.clientId)).workspace.relations.length,0);
});

test('an incomplete success cannot be acknowledged until the original receipt is verified',async t=>{
  const s=await setup(t),calls=[];let corrupt=2,acknowledged=0;
  const client={sessionId:s.opened.sessionId,resumedPending:false,pending:()=>undefined,acknowledge:()=>{acknowledged++;},
    snapshot:()=>s.authority.snapshot(s.opened.sessionId,s.opened.clientId),
    post:async(path,input)=>{calls.push(path);return s.authority.previewCanvasLink(s.opened.sessionId,s.opened.clientId,input);},
    commitPlan:async(path,input)=>{calls.push(path);const result=await s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,input);
      if(corrupt-->0){const altered=structuredClone(result);altered.workspace.views[0].authoredDisplay.relationDisplays=[];return altered;}return result;}};
  const host={sessionId:client.sessionId,cacheKey:'project',revision:2,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(client,s.snapshot,s.snapshot.name);
  const plan=await service.previewCanvasLink(intentOf(s),{ownsInput:()=>true});
  await assert.rejects(()=>service.commitCanvasLink(plan),ProjectEditOutcomeError);assert.equal(acknowledged,0);
  await assert.rejects(()=>service.recoverEditOutcome(()=>true),/已提交关系无法核对/);assert.equal(acknowledged,0);
  const recovered=await service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');assert.equal(acknowledged,1);
  assert.equal(recovered.workspace.editor.snapshot.relations.size,1);assert.equal((await client.snapshot()).revision,3);
});

test('unverified project resources make direct link publication read-only',async t=>{
  const s=await setup(t),archive=await s.authority.export(s.opened.sessionId,s.opened.clientId,2),project=await decodeProject(archive.bytes);
  const payload=Buffer.from('{"opaque":true}'),path='snapshots/unverified.json';
  project.manifest.resources.push({kind:'snapshot',path,size:payload.length,sha256:createHash('sha256').update(payload).digest('hex'),required:false});
  project.resources.set(path,payload);
  const opened=await s.authority.open(await encodeProject(project,{verifySnapshot:async()=>{}}));assert.equal(opened.readOnly,true);
  await assert.rejects(()=>s.authority.commitCanvasLink(opened.sessionId,opened.clientId,directLink(opened.workspace,0,intentOf(s))),/只读/);
  assert.deepEqual((await s.authority.snapshot(opened.sessionId,opened.clientId)).workspace,opened.workspace);
});

test('a change while a committed reply is in flight is kept pending for safe recovery',async t=>{
  for(const change of ['owner','draft','session','workspace','permission','contents']){
    const s=await setup(t),entered=Promise.withResolvers(),gate=Promise.withResolvers();let acknowledged=0,owner=true;
    const client={sessionId:s.opened.sessionId,resumedPending:false,pending:()=>undefined,acknowledge:()=>{acknowledged++;},
      snapshot:()=>s.authority.snapshot(s.opened.sessionId,s.opened.clientId),
      commitPlan:async(path,input)=>{const result=await s.authority.commitCanvasLink(s.opened.sessionId,s.opened.clientId,input);
        if(!result.receipt.replayed){entered.resolve();await gate.promise;}return result;}};
    const host={sessionId:client.sessionId,cacheKey:'project',revision:2,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
    const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(client,s.snapshot,s.snapshot.name);
    const plan=await service.previewCanvasLink(intentOf(s),{ownsInput:()=>owner}),old={...host},raw=host.workspace.exchangeState.raw;
    const pending=service.commitCanvasLink(plan);await entered.promise;
    if(change==='owner')owner=false;if(change==='draft')host.draftRevision++;if(change==='session')host.sessionId='other';
    if(change==='workspace')host.workspace={...host.workspace};if(change==='permission')host.readOnly=true;if(change==='contents')raw.extra='changed';
    gate.resolve();await assert.rejects(pending,error=>error instanceof ProjectEditOutcomeError&&error.outcome==='committed');assert.equal(acknowledged,0);
    if(change==='contents')delete raw.extra;Object.assign(host,old);owner=true;
    const recovered=await service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');assert.equal(acknowledged,1);
  }
});

test('multiple types without a saved default require an explicit preview',async t=>{
  const s=await httpFixture(t),roles={source:{min:1,max:1},target:{min:1,max:1}};
  const types=[{id:'relation:first',version:1,label:'甲关系',roles,fields:[]},{id:'relation:second',version:1,label:'乙关系',roles,fields:[]}];
  const changed=await s.authority.commit(s.peer.sessionId,s.peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'edit',operations:types.map(value=>({type:'schema.relation.publish',value}))}});
  const snapshot=await s.opened.client.snapshot();s.host.revision=3;s.host.workspace=await s.service.bindRemote(s.opened.client,snapshot,snapshot.name);s.calls.length=0;
  const intent={...intentOf(s.seeded),selection:{kind:'type',id:types[0].id}};
  const preview=await s.service.previewCanvasLink(intent,{ownsInput:()=>true});assert.equal(preview.requiresDetails,false);assert.equal(preview.direct,undefined);
  assert.deepEqual(s.calls.map(x=>x.operation),['preview-canvas-link']);
  await assert.rejects(()=>s.authority.commitCanvasLink(s.peer.sessionId,s.peer.clientId,directLink(changed.workspace,3,intent)),/选择或补全/);
});
