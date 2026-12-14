import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {copyFile,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {migrateWorkspaceV2ToV3,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {encodeProject,decodeProject,replaceEditedProjectWorkspace} from '../../dist/project-files/src/project-codec.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function project(modify=()=>{}){
  const old=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  old.formatVersion='0.5.2';old.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(old),config=workspace.views[0].authoredDisplay;
  for(const [i,layer] of config.layers.entries()){layer.mailuoLayoutMode='manual';layer.mailuoLayerSpace={format:'mailuo-authored-layer-space',version:1,scale:.035,originX:i,originY:0,extra:'保留'};}
  for(const [i,node] of config.nodeDisplays.entries()){node.position={x:20+i*40,y:30+i*15,extra:{index:i}};node.fixed=true;node.opaque={preserved:true};}
  workspace.opaque={example:'保留'};modify(workspace);
  const data=Buffer.from(JSON.stringify(workspace)),manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'直接位移',resources:[{kind:'workspace',path:'workspace.json',size:data.length,sha256:createHash('sha256').update(data).digest('hex')}]};
  return {workspace,bytes:await encodeProject({manifest,resources:new Map([['workspace.json',data]])})};
}
const ids=['node:a:letters','node:b:letters','node:a:people'];
function makeIntent(workspace,groupId,chosen=ids){const view=workspace.views[0];return {viewId:view.id,items:chosen.map(id=>{
  const node=view.authoredDisplay.nodeDisplays.find(item=>item.id===id);return {node,position:{...node.position}};}),delta:{x:8,y:-6},...(groupId?{groupId}:{})};}
const direct=(workspace,revision,intent,requestId=randomUUID())=>({direct:true,expectedRevision:revision,requestId,expectedWorkspaceSha256:hash(workspace),intent});
async function setup(t,modify=()=>{}){
  const directory=await mkdtemp(join(tmpdir(),'mailuo-direct-offset-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const sample=await project(modify),authority=new LocalProjectAuthority(directory),opened=await authority.open(sample.bytes);
  return {directory,sample,authority,opened};
}

test('direct multi-layer position preserves opaque data, replay, grouped undo and archive',async t=>{
  const s=await setup(t),groupId=randomUUID(),intent=makeIntent(s.opened.workspace,groupId),request=direct(s.opened.workspace,0,intent);
  assert.equal(s.opened.capabilities.directPositionOffset,true);
  const first=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,request),expected=structuredClone(s.opened.workspace);
  for(const node of expected.views[0].authoredDisplay.nodeDisplays)if(ids.includes(node.id)){node.position.x+=8;node.position.y-=6;}
  assert.deepEqual(first.workspace,expected);assert.equal(first.receipt.replayed,false);
  const nextIntent=makeIntent(first.workspace,groupId);nextIntent.items.forEach((item,i)=>{item.position=intent.items[i].position;});nextIntent.delta={x:12,y:-4};
  const next=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,direct(first.workspace,1,nextIntent));
  const final=structuredClone(s.opened.workspace);
  for(const node of final.views[0].authoredDisplay.nodeDisplays)if(ids.includes(node.id)){node.position.x+=12;node.position.y-=4;}
  assert.deepEqual(next.workspace,final);
  const restart=new LocalProjectAuthority(s.directory),peer=await restart.connect(s.opened.sessionId);
  const replay=await restart.commitPositionOffset(s.opened.sessionId,peer.clientId,request);assert.equal(replay.receipt.replayed,true);assert.equal(replay.revision,2);
  await assert.rejects(()=>restart.commitPositionOffset(s.opened.sessionId,peer.clientId,{...request,expectedWorkspaceSha256:'0'.repeat(64)}),/reused/);
  const undone=await restart.commit(s.opened.sessionId,peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,s.opened.workspace);
  const redone=await restart.commit(s.opened.sessionId,peer.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redone.workspace,final);
  const archive=await restart.export(s.opened.sessionId,peer.clientId,4);assert.deepEqual((await decodeProject(archive.bytes)).workspace,final);
  const reopened=await restart.open(archive.bytes);assert.deepEqual(reopened.workspace,final);
});

test('direct requests validate envelope, view, node identity, digest and duplicate targets',async t=>{
  const s=await setup(t),intent=makeIntent(s.opened.workspace),req=direct(s.opened.workspace,0,intent),send=input=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,input);
  for(const bad of [{...req,previewId:'forged'},{...req,confirmManualLayout:true},{...req,requestId:'bad'},
    {...req,intent:{...intent,unknown:'hidden'}},{...req,intent:{...intent,items:[{...intent.items[0],other:'bad'}]}},
    {...req,intent:{...intent,delta:{...intent.delta,z:1}}}])await assert.rejects(()=>send(bad),/请求无效/);
  await assert.rejects(()=>send({...req,expectedWorkspaceSha256:'0'.repeat(64)}),/失效/);
  await assert.rejects(()=>send({...req,intent:{...intent,viewId:'missing'}}),/不可用/);
  await assert.rejects(()=>send({...req,intent:{...intent,items:[{...intent.items[0],node:{...intent.items[0].node,entityId:'other'}}]}}),/位置已变化/);
  await assert.rejects(()=>send({...req,intent:{...intent,items:[intent.items[0],intent.items[0]]}}),/distinct/);
  assert.deepEqual((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace,s.opened.workspace);
});

test('automatic layers cannot be converted by forging the direct request',async t=>{
  const s=await setup(t,w=>{const config=w.views[0].authoredDisplay;config.layers[0].mailuoLayoutMode='auto';
    for(const node of config.nodeDisplays.filter(x=>x.layerId===config.layers[0].id)){delete node.position;delete node.fixed;}});
  const decoded=await decodeWorkspaceV3(JSON.stringify(s.opened.workspace)),prepared=await prepareAuthoredSpatial({view:decoded.views[0],snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
  const node=s.opened.workspace.views[0].authoredDisplay.nodeDisplays.find(x=>x.id===ids[0]),intent={viewId:s.opened.workspace.views[0].id,items:[{node,position:prepared.layout.nodePositions.get(node.id)}],delta:{x:8,y:-6}};
  await assert.rejects(()=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,direct(s.opened.workspace,0,intent)),/预览或确认/);
  const requestId=randomUUID(),preview=await s.authority.previewPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:0,requestId,intent});
  assert.equal(preview.requiresConfirmation.length,1);
  const request={expectedRevision:0,requestId,intent:preview.intent,previewId:preview.previewId};
  await assert.rejects(()=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,request),/请先确认/);
  const accepted=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,{...request,confirmManualLayout:true});
  assert.equal(accepted.workspace.views[0].authoredDisplay.layers[0].mailuoLayoutMode,'manual');
});

test('same-revision valid replacement and independent CAS reject stale direct intent',async t=>{
  const s=await setup(t),request=direct(s.opened.workspace,0,makeIntent(s.opened.workspace));
  const archive=await s.authority.export(s.opened.sessionId,s.opened.clientId,0),projectFile=await decodeProject(archive.bytes),changed=structuredClone(s.opened.workspace);changed.opaque.example='外部替换';
  const replacement=await s.authority.open(await encodeProject(await replaceEditedProjectWorkspace(projectFile,changed)));
  const filename='0000000000000000.json';await copyFile(join(s.directory,replacement.sessionId,'history',filename),join(s.directory,s.opened.sessionId,'history',filename));
  assert.deepEqual((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace,changed);
  await assert.rejects(()=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,request),/失效/);
  const peerAuthority=new LocalProjectAuthority(s.directory),peer=await peerAuthority.connect(s.opened.sessionId),intent=makeIntent(changed);
  const results=await Promise.allSettled([s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,direct(changed,0,intent)),peerAuthority.commitPositionOffset(s.opened.sessionId,peer.clientId,direct(changed,0,intent))]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).revision,1);
});

const root=fileURLToPath(new URL('../..',import.meta.url));
const bundle=await build({stdin:{contents:"export * from './apps/web-react/src/project-service.ts'; export * from './apps/web-react/src/project-client.ts';",resolveDir:root,sourcefile:'direct-offset-client.ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService,ProjectClient,ProjectEditOutcomeError}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
async function httpFixture(t,{old=false,legacyFreeze=false,modify=()=>{}}={}){
  const directory=await mkdtemp(join(tmpdir(),'mailuo-direct-offset-http-')),token=randomUUID(),server=await createProjectServer({root:directory,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,nativeFetch=globalThis.fetch,storage=new Map(),calls=[];let loss;
  const originals=Object.fromEntries(['document','sessionStorage','fetch'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  Object.defineProperty(globalThis,'document',{configurable:true,value:{querySelector:()=>({content:token})}});
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)}});
  Object.defineProperty(globalThis,'fetch',{configurable:true,value:async(path,init)=>{
    const url=new URL(path,base),body=init?.body&&typeof init.body==='string'?JSON.parse(init.body):undefined;
    calls.push({operation:url.pathname.split('/').at(-1),body,method:init?.method??'GET'});
    if(loss==='before'&&url.pathname.endsWith('/commit-position-offset')){loss=undefined;throw new TypeError('lost before send');}
    const response=await nativeFetch(url,init);
    if(loss==='after'&&url.pathname.endsWith('/commit-position-offset')){loss=undefined;await response.arrayBuffer();throw new TypeError('lost reply');}
    return response;
  }});
  t.after(async()=>{for(const [key,descriptor] of Object.entries(originals))if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});});
  const sample=await project(modify),opened=await ProjectClient.open(sample.bytes),snapshot=old?{...opened.snapshot,capabilities:{directFieldIntent:true,directCanvasNode:true,directCanvasLink:true}}:legacyFreeze?{...opened.snapshot,capabilities:{...opened.snapshot.capabilities,directPositionOffsetFreeze:false}}:opened.snapshot;
  const host={sessionId:opened.client.sessionId,cacheKey:'project',revision:0,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(opened.client,snapshot,snapshot.name);calls.length=0;
  return {service,host,opened,sample,calls,storage,directory,lose:mode=>{loss=mode;}};
}

test('a manual offset uses one authenticated HTTP commit without copying a full view',async t=>{
  const s=await httpFixture(t),intent=makeIntent(s.sample.workspace),plan=await s.service.previewPositionOffset(intent);
  assert.equal(plan.direct,true);assert.deepEqual(plan.requiresConfirmation,[]);assert.deepEqual(s.calls,[]);
  const result=await s.service.commitPositionOffset(plan,true);assert.equal(s.calls.length,1);assert.equal(s.calls[0].operation,'commit-position-offset');
  assert.equal(s.calls[0].body.direct,true);assert.equal('previewId' in s.calls[0].body,false);assert.equal('confirmManualLayout' in s.calls[0].body,false);
  assert.equal(result.workspace.view.authoredDisplay.nodeDisplays.find(x=>x.id===ids[0]).position.x,intent.items[0].position.x+8);
});

test('old services and missing transforms retain the preview and commit route',async t=>{
  for(const options of [{old:true},{legacyFreeze:true,modify:w=>{delete w.views[0].authoredDisplay.layers[0].mailuoLayerSpace;}}]){
    const s=await httpFixture(t,options),plan=await s.service.previewPositionOffset(makeIntent(s.sample.workspace));
    assert.equal(plan.direct,undefined);await s.service.commitPositionOffset(plan,true);
    assert.deepEqual(s.calls.map(x=>x.operation),['preview-position-offset','commit-position-offset']);
  }
});

test('direct plan cannot be forged and fences view, session, permissions, owner and in-place edits',async t=>{
  const s=await httpFixture(t),intent=makeIntent(s.sample.workspace);let owner=true;
  const plan=await s.service.previewPositionOffset(intent,()=>owner);owner=false;await assert.rejects(()=>s.service.commitPositionOffset(plan),/变化/);owner=true;
  await assert.rejects(()=>s.service.commitPositionOffset(structuredClone(plan)),/变化/);
  plan.intent.delta.x=999;await assert.rejects(()=>s.service.commitPositionOffset(plan),/变化/);
  for(const change of ['session','permission','workspace','contents','draft']){
    const next=await s.service.previewPositionOffset(intent),old={...s.host},raw=s.host.workspace.exchangeState.raw;
    if(change==='session')s.host.sessionId='other';if(change==='permission')s.host.readOnly=true;if(change==='workspace')s.host.workspace={...s.host.workspace};
    if(change==='contents')raw.opaque.example='本地变化';if(change==='draft')s.host.draftRevision++;
    await assert.rejects(()=>s.service.commitPositionOffset(next),/变化/);
    if(change==='contents')raw.opaque.example='保留';Object.assign(s.host,old);
  }
  assert.deepEqual(s.calls,[]);
});

test('same-focus later input may proceed while its earlier valid offset is in flight',async t=>{
  const s=await httpFixture(t),groupId=randomUUID(),intent=makeIntent(s.sample.workspace,groupId),real=globalThis.crypto;
  const gate=Promise.withResolvers();let owner=true;
  try{
    Object.defineProperty(globalThis,'crypto',{configurable:true,value:{randomUUID:()=>real.randomUUID(),subtle:{digest:async(...args)=>{await gate.promise;return real.subtle.digest(...args);}}}});
    const pending=s.service.previewPositionOffset(intent,()=>owner);s.host.draftRevision++;gate.resolve();
    const plan=await pending;s.host.draftRevision++;const result=await s.service.commitPositionOffset(plan,true);
    assert.equal(result.workspace.view.authoredDisplay.nodeDisplays.find(x=>x.id===ids[0]).position.x,intent.items[0].position.x+8);
  }finally{owner=false;Object.defineProperty(globalThis,'crypto',{configurable:true,value:real});}
});

test('lost offset response survives refresh and replays the exact request once',async t=>{
  const s=await httpFixture(t),intent=makeIntent(s.sample.workspace,randomUUID()),plan=await s.service.previewPositionOffset(intent);s.lose('after');
  await assert.rejects(()=>s.service.commitPositionOffset(plan),ProjectEditOutcomeError);
  assert.equal(s.opened.client.pending().request.requestId,plan.requestId);
  const resumed=await ProjectClient.resume(s.opened.client.sessionId),host={sessionId:resumed.client.sessionId,cacheKey:'project',revision:resumed.snapshot.revision,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(resumed.client,resumed.snapshot,resumed.snapshot.name);
  const recovered=await service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');assert.equal(resumed.client.pending(),undefined);
  assert.equal(recovered.workspace.view.authoredDisplay.nodeDisplays.find(x=>x.id===ids[0]).position.x,intent.items[0].position.x+8);
});

test('in-flight input, session and permission changes preserve the committed receipt',async t=>{
  const s=await setup(t),entered=Promise.withResolvers(),gate=Promise.withResolvers();let ack=0,owner=true;
  const client={sessionId:s.opened.sessionId,resumedPending:false,pending:()=>undefined,acknowledge:()=>{ack++;},
    snapshot:()=>s.authority.snapshot(s.opened.sessionId,s.opened.clientId),commitPlan:async(path,input)=>{const result=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,input);
      if(!result.receipt.replayed){entered.resolve();await gate.promise;}return result;}};
  const host={sessionId:client.sessionId,cacheKey:'project',revision:0,draftRevision:0,pendingDraft:true,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(client,s.opened,s.opened.name);
  const plan=await service.previewPositionOffset(makeIntent(s.opened.workspace,randomUUID()),()=>owner),pending=service.commitPositionOffset(plan);
  await entered.promise;owner=false;host.sessionId='other';host.readOnly=true;gate.resolve();
  await assert.rejects(pending,error=>error instanceof ProjectEditOutcomeError&&error.outcome==='committed');assert.equal(ack,0);
  owner=true;host.sessionId=client.sessionId;host.readOnly=false;
  const recovered=await service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');assert.equal(recovered.focusContinues,true);assert.equal(ack,1);
});

test('a focus continues directly after the first edit freezes a missing space',async t=>{
  const s=await httpFixture(t,{modify:w=>{delete w.views[0].authoredDisplay.layers[0].mailuoLayerSpace;}}),groupId=randomUUID();
  const initial=makeIntent(s.sample.workspace,groupId,[ids[0]]),preview=await s.service.previewPositionOffset(initial,()=>true);assert.equal(preview.direct,true);
  const first=await s.service.commitPositionOffset(preview,true),space=first.workspace.view.authoredDisplay.layers[0].mailuoLayerSpace;
  assert.ok(space);s.host.workspace=first.workspace;s.host.revision=1;s.calls.length=0;
  const next=makeIntent(first.workspace.exchangeState.raw,groupId,[ids[0]]);next.items[0].position=initial.items[0].position;next.delta={x:13,y:2};
  const secondPreview=await s.service.previewPositionOffset(next,()=>true);assert.equal(secondPreview.direct,true);
  const second=await s.service.commitPositionOffset(secondPreview,true);assert.deepEqual(second.workspace.view.authoredDisplay.layers[0].mailuoLayerSpace,space);
  assert.equal(second.workspace.view.authoredDisplay.nodeDisplays.find(node=>node.id===ids[0]).position.x,initial.items[0].position.x+13);
  assert.deepEqual(s.calls.map(x=>x.operation),['commit-position-offset']);
  const authority=new LocalProjectAuthority(s.directory),peer=await authority.connect(s.opened.client.sessionId);
  const undone=await authority.commit(peer.sessionId,peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,s.sample.workspace);
});

test('a focus continues directly after confirmed automatic layout conversion',async t=>{
  const s=await httpFixture(t,{modify:w=>{const config=w.views[0].authoredDisplay;config.layers[0].mailuoLayoutMode='auto';
    for(const node of config.nodeDisplays.filter(x=>x.layerId===config.layers[0].id)){delete node.position;delete node.fixed;}}});
  const decoded=await decodeWorkspaceV3(JSON.stringify(s.sample.workspace)),prepared=await prepareAuthoredSpatial({view:decoded.views[0],snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
  const groupId=randomUUID(),node=s.sample.workspace.views[0].authoredDisplay.nodeDisplays.find(x=>x.id===ids[0]),base=prepared.layout.nodePositions.get(node.id);
  const initial={viewId:s.sample.workspace.views[0].id,items:[{node,position:base}],delta:{x:4,y:5},groupId};
  const preview=await s.service.previewPositionOffset(initial,()=>true);assert.equal(preview.direct,undefined);assert.equal(preview.requiresConfirmation.length,1);
  const first=await s.service.commitPositionOffset(preview,true);s.host.workspace=first.workspace;s.host.revision=1;s.calls.length=0;
  const next=makeIntent(first.workspace.exchangeState.raw,groupId,[ids[0]]);next.items[0].position=base;next.delta={x:7,y:9};
  const secondPreview=await s.service.previewPositionOffset(next,()=>true);assert.equal(secondPreview.direct,true);
  const second=await s.service.commitPositionOffset(secondPreview,true),config=second.workspace.view.authoredDisplay;
  assert.equal(config.layers[0].mailuoLayoutMode,'manual');assert.ok(config.nodeDisplays.filter(n=>n.layerId===config.layers[0].id).every(n=>n.position&&n.fixed));
  assert.deepEqual(s.calls.map(x=>x.operation),['commit-position-offset']);
});

test('a changed selection within a focus retains the earlier move on direct continuation',async t=>{
  const s=await httpFixture(t),groupId=randomUUID(),firstIntent=makeIntent(s.sample.workspace,groupId,[ids[0]]);
  const first=await s.service.commitPositionOffset(await s.service.previewPositionOffset(firstIntent,()=>true));s.host.workspace=first.workspace;s.host.revision=1;
  const secondIntent=makeIntent(first.workspace.exchangeState.raw,groupId,[ids[2]]),plan=await s.service.previewPositionOffset(secondIntent,()=>true);assert.equal(plan.direct,true);
  const second=await s.service.commitPositionOffset(plan),config=second.workspace.view.authoredDisplay;
  assert.equal(config.nodeDisplays.find(n=>n.id===ids[0]).position.x,firstIntent.items[0].position.x+8);
  assert.equal(config.nodeDisplays.find(n=>n.id===ids[2]).position.x,secondIntent.items[0].position.x+8);
});

test('unsent requests recover as uncommitted after another client advances',async t=>{
  const s=await httpFixture(t),plan=await s.service.previewPositionOffset(makeIntent(s.sample.workspace));s.lose('before');
  await assert.rejects(()=>s.service.commitPositionOffset(plan),ProjectEditOutcomeError);
  const authority=new LocalProjectAuthority(s.directory),peer=await authority.connect(s.opened.client.sessionId),request=direct(s.sample.workspace,0,makeIntent(s.sample.workspace));
  await authority.commitPositionOffset(peer.sessionId,peer.clientId,request);
  const recovered=await s.service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'not-committed');assert.equal(recovered.previewExpired,false);
  assert.equal(s.opened.client.pending(),undefined);
});

test('later edits after a lost success retain the unresolved original request',async t=>{
  const s=await httpFixture(t),plan=await s.service.previewPositionOffset(makeIntent(s.sample.workspace));s.lose('after');
  await assert.rejects(()=>s.service.commitPositionOffset(plan),ProjectEditOutcomeError);
  const authority=new LocalProjectAuthority(s.directory),peer=await authority.connect(s.opened.client.sessionId);
  await authority.commit(peer.sessionId,peer.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  await assert.rejects(()=>s.service.recoverEditOutcome(()=>true),/其他操作已修改工作区/);
  assert.equal(s.opened.client.pending().request.requestId,plan.requestId);
});

test('the same group ID cannot merge focus histories across independent clients',async t=>{
  const s=await setup(t),peer=await s.authority.connect(s.opened.sessionId),groupId=randomUUID();
  const first=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,direct(s.opened.workspace,0,makeIntent(s.opened.workspace,groupId,[ids[0]])));
  const second=await s.authority.commitPositionOffset(peer.sessionId,peer.clientId,direct(first.workspace,1,makeIntent(first.workspace,groupId,[ids[2]])));
  const once=await s.authority.commit(peer.sessionId,peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(once.workspace,first.workspace);
  const twice=await s.authority.commit(peer.sessionId,peer.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(twice.workspace,s.opened.workspace);
  assert.notDeepEqual(second.workspace,first.workspace);
});

test('direct requests enforce HTTP authorization and unverified-resource read-only state',async t=>{
  const s=await httpFixture(t),request=direct(s.sample.workspace,0,makeIntent(s.sample.workspace));
  const rejected=await fetch(`/api/sessions/${s.opened.client.sessionId}/commit-position-offset`,{method:'POST',
    headers:{'content-type':'application/json','x-mailuo-client':s.opened.client.clientId},body:JSON.stringify(request)});assert.equal(rejected.status,401);
  const authority=new LocalProjectAuthority(s.directory),peer=await authority.connect(s.opened.client.sessionId),archive=await authority.export(peer.sessionId,peer.clientId,0),projectFile=await decodeProject(archive.bytes);
  const payload=Buffer.from('{"opaque":true}'),path='snapshots/unverified.json';
  projectFile.manifest.resources.push({kind:'snapshot',path,size:payload.length,sha256:createHash('sha256').update(payload).digest('hex'),required:false});projectFile.resources.set(path,payload);
  const opened=await authority.open(await encodeProject(projectFile,{verifySnapshot:async()=>{}}));assert.equal(opened.readOnly,true);
  await assert.rejects(()=>authority.commitPositionOffset(opened.sessionId,opened.clientId,direct(opened.workspace,0,makeIntent(opened.workspace))),/只读/);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,opened.workspace);
});

test('an incomplete committed reply remains pending until a valid replay is verified',async t=>{
  const s=await setup(t);let corrupt=2,ack=0;
  const client={sessionId:s.opened.sessionId,resumedPending:false,pending:()=>undefined,acknowledge:()=>{ack++;},
    snapshot:()=>s.authority.snapshot(s.opened.sessionId,s.opened.clientId),commitPlan:async(path,input)=>{
      const result=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,input);
      if(corrupt-->0){const copy=structuredClone(result);copy.workspace.views[0].authoredDisplay.nodeDisplays.find(node=>node.id===ids[0]).position.x=999;return copy;}return result;}};
  const host={sessionId:client.sessionId,cacheKey:'project',revision:0,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(client,s.opened,s.opened.name);
  const plan=await service.previewPositionOffset(makeIntent(s.opened.workspace));
  await assert.rejects(()=>service.commitPositionOffset(plan),ProjectEditOutcomeError);assert.equal(ack,0);
  await assert.rejects(()=>service.recoverEditOutcome(()=>true),/已提交坐标无法核对/);assert.equal(ack,0);
  const recovered=await service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');assert.equal(ack,1);
});

test('a same-revision reordering of opaque fields or the display property blocks direct adoption',async t=>{
  for(const change of ['extension','display-key']){
    const s=await httpFixture(t,{modify:w=>{w.opaque={first:1,second:2};}}),plan=await s.service.previewPositionOffset(makeIntent(s.sample.workspace));
    if(change==='extension')s.host.workspace.exchangeState.raw.opaque={second:2,first:1};
    if(change==='display-key'){
      const config=s.host.workspace.exchangeState.raw.views[0].authoredDisplay,nodes=config.nodeDisplays;
      delete config.nodeDisplays;config.nodeDisplays=nodes;
    }
    await assert.rejects(()=>s.service.commitPositionOffset(plan),/变化/);assert.deepEqual(s.calls,[]);
  }
});

async function scene(workspace){
  const decoded=await decodeWorkspaceV3(JSON.stringify(workspace));
  const prepared=await prepareAuthoredSpatial({view:decoded.views[0],snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
  return composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true,useAuthoredLayerSpace:true,
    sessionRevealedLayerIds:new Set(decoded.views[0].authoredDisplay.layers.map(layer=>layer.id))});
}

test('first manual offset freezes exactly the same multi-layer spaces and workspace as the legacy preview',async t=>{
  for(const mode of ['none','partial']){
    const s=await setup(t,w=>{const config=w.views[0].authoredDisplay;config.layers[1].visible=false;
      for(const [i,layer] of config.layers.entries())if(mode==='none'||i===0)delete layer.mailuoLayerSpace;});
    const peer=await s.authority.open(s.sample.bytes),intent=makeIntent(s.opened.workspace,undefined,ids),before=await scene(s.opened.workspace);
    const requestId=randomUUID(),preview=await s.authority.previewPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:0,requestId,intent});
    assert.deepEqual(preview.requiresConfirmation,[]);
    const expected=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:0,requestId,previewId:preview.previewId,intent:preview.intent});
    const request=direct(peer.workspace,0,intent),result=await s.authority.commitPositionOffset(peer.sessionId,peer.clientId,request);
    assert.deepEqual(result.workspace,expected.workspace);assert.equal(result.receipt.committedRevision,1);
    assert.deepEqual(result.workspace.opaque,s.opened.workspace.opaque);
    assert.deepEqual(result.workspace.views[0].authoredDisplay.relationDisplays,s.opened.workspace.views[0].authoredDisplay.relationDisplays);
    assert.deepEqual(result.workspace.views[0].authoredDisplay.transitions,s.opened.workspace.views[0].authoredDisplay.transitions);
    assert.deepEqual(result.workspace.views[0].authoredDisplay.layers.map(layer=>layer.visible),s.opened.workspace.views[0].authoredDisplay.layers.map(layer=>layer.visible));
    const after=await scene(result.workspace),positions=new Map(after.projection.nodes.filter(n=>n.kind==='record').map(n=>[n.nodeDisplayId,n.position]));
    for(const original of before.projection.nodes.filter(n=>n.kind==='record'&&!ids.includes(n.nodeDisplayId)))
      assert.deepEqual(positions.get(original.nodeDisplayId),original.position);
    const replay=await s.authority.commitPositionOffset(peer.sessionId,peer.clientId,request);assert.equal(replay.receipt.replayed,true);
    const undo=await s.authority.commit(peer.sessionId,peer.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undo.workspace,peer.workspace);
    const redo=await s.authority.commit(peer.sessionId,peer.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redo.workspace,result.workspace);
    const archive=await s.authority.export(peer.sessionId,peer.clientId,3),reopened=await s.authority.open(archive.bytes);assert.deepEqual(reopened.workspace,result.workspace);
  }
});

test('first manual offset is one HTTP commit and survives a lost response and refresh',async t=>{
  const s=await httpFixture(t,{modify:w=>w.views[0].authoredDisplay.layers.forEach(layer=>delete layer.mailuoLayerSpace)});
  const intent=makeIntent(s.sample.workspace),plan=await s.service.previewPositionOffset(intent);assert.equal(plan.direct,true);assert.deepEqual(s.calls,[]);
  s.lose('after');await assert.rejects(()=>s.service.commitPositionOffset(plan),ProjectEditOutcomeError);
  assert.deepEqual(s.calls.map(x=>x.operation),['commit-position-offset']);
  const resumed=await ProjectClient.resume(s.opened.client.sessionId),host={sessionId:resumed.client.sessionId,cacheKey:'project',revision:resumed.snapshot.revision,draftRevision:0,pendingDraft:false,readOnly:false,outcome:()=>{}};
  const service=new ProjectService(()=>host);host.workspace=await service.bindRemote(resumed.client,resumed.snapshot,resumed.snapshot.name);
  const recovered=await service.recoverEditOutcome(()=>true);assert.equal(recovered.outcome,'committed');assert.equal(resumed.client.pending(),undefined);
  assert.ok(recovered.workspace.view.authoredDisplay.layers.every(layer=>layer.mailuoLayerSpace));
  assert.equal(recovered.workspace.view.authoredDisplay.nodeDisplays.find(node=>node.id===ids[0]).position.x,intent.items[0].position.x+8);
});

test('first direct move checks same-revision replacement and refuses unconfirmed automatic layouts',async t=>{
  const s=await setup(t,w=>w.views[0].authoredDisplay.layers.forEach(layer=>delete layer.mailuoLayerSpace)),request=direct(s.opened.workspace,0,makeIntent(s.opened.workspace));
  const archive=await s.authority.export(s.opened.sessionId,s.opened.clientId,0),projectFile=await decodeProject(archive.bytes),changed=structuredClone(s.opened.workspace);changed.opaque.example='外部替换';
  const replacement=await s.authority.open(await encodeProject(await replaceEditedProjectWorkspace(projectFile,changed))),filename='0000000000000000.json';
  await copyFile(join(s.directory,replacement.sessionId,'history',filename),join(s.directory,s.opened.sessionId,'history',filename));
  await assert.rejects(()=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,request),/失效/);
  assert.deepEqual((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace,changed);
  const automatic=await setup(t,w=>{const c=w.views[0].authoredDisplay;c.layers.forEach(layer=>delete layer.mailuoLayerSpace);c.layers[1].mailuoLayoutMode='auto';});
  await assert.rejects(()=>automatic.authority.commitPositionOffset(automatic.opened.sessionId,automatic.opened.clientId,direct(automatic.opened.workspace,0,makeIntent(automatic.opened.workspace,undefined,[ids[0]]))),/预览或确认/);
});

test('missing positions and unrelated automatic layers fall back to the existing preview',async t=>{
  for(const modify of [w=>{const c=w.views[0].authoredDisplay;c.layers.forEach(layer=>delete layer.mailuoLayerSpace);delete c.nodeDisplays.find(n=>n.id===ids[2]).position;},
    w=>{const c=w.views[0].authoredDisplay;c.layers.forEach(layer=>delete layer.mailuoLayerSpace);c.layers[1].mailuoLayoutMode='auto';}]){
    const s=await httpFixture(t,{modify}),intent=makeIntent(s.sample.workspace,undefined,[ids[0]]);
    const preview=await s.service.previewPositionOffset(intent);assert.equal(preview.direct,undefined);assert.deepEqual(s.calls.map(x=>x.operation),['preview-position-offset']);
  }
});

test('an older direct-offset service still receives only safe locked-space direct requests',async t=>{
  const s=await httpFixture(t,{legacyFreeze:true}),intent=makeIntent(s.sample.workspace),plan=await s.service.previewPositionOffset(intent);
  assert.equal(plan.direct,true);await s.service.commitPositionOffset(plan,true);
  assert.deepEqual(s.calls.map(x=>x.operation),['commit-position-offset']);
});

test('first direct move never bypasses confirmation for an explicit automatic target',async t=>{
  const s=await setup(t,w=>{const config=w.views[0].authoredDisplay;config.layers.forEach(layer=>delete layer.mailuoLayerSpace);config.layers[0].mailuoLayoutMode='auto';});
  const decoded=await decodeWorkspaceV3(JSON.stringify(s.opened.workspace)),prepared=await prepareAuthoredSpatial({view:decoded.views[0],snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
  const node=s.opened.workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.id===ids[0]);
  const intent={viewId:s.opened.workspace.views[0].id,items:[{node,position:prepared.layout.nodePositions.get(node.id)}],delta:{x:5,y:4}};
  await assert.rejects(()=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,direct(s.opened.workspace,0,intent)),/预览或确认/);
  const requestId=randomUUID(),preview=await s.authority.previewPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual(preview.requiresConfirmation.map(item=>item.id),[node.layerId]);
  await assert.rejects(()=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:0,requestId,intent:preview.intent,previewId:preview.previewId}),/请先确认/);
  assert.deepEqual((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace,s.opened.workspace);
});

test('first direct move refuses an occupied layer-space extension',async t=>{
  const s=await setup(t,w=>{const c=w.views[0].authoredDisplay;c.layers[0].mailuoLayerSpace={format:'other-plugin',version:1,keep:true};delete c.layers[1].mailuoLayerSpace;});
  const intent=makeIntent(s.opened.workspace,undefined,[ids[0]]);
  await assert.rejects(()=>s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,direct(s.opened.workspace,0,intent)),/预览或确认|space|空间/);
  assert.deepEqual((await s.authority.snapshot(s.opened.sessionId,s.opened.clientId)).workspace,s.opened.workspace);
});
