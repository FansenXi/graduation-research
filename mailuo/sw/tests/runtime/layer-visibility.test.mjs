import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {copyFile,cp,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';

const bytes=await readFile(new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url));
async function project(t){
  const root=await mkdtemp(join(tmpdir(),'mailuo-toggle-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const service=new LocalProjectAuthority(root);
  const {sessionId,clientId,workspace}=await service.open(bytes);
  const view=workspace.views[0],first=view.authoredDisplay.layers[0];
  const request={expectedRevision:0,requestId:randomUUID(),intent:{viewId:view.id,
    action:{type:'visibility',id:first.id,visible:!first.visible}}};
  const changed=structuredClone(workspace);
  changed.views[0].authoredDisplay.layers[0].visible=!first.visible;
  return {root,service,sessionId,clientId,workspace,request,changed};
}
const history=(kind,expectedRevision)=>({requestId:randomUUID(),expectedRevision,action:{kind}});
function noChange(workspace,requestId,expectedRevision=0,source='record'){
  const record=workspace.records[0],view=workspace.views[0];
  const operation=source==='record'?{type:'record.upsert',value:record,expectedRevision:record.revision??0}:
    {type:'view.edit',viewId:view.id,operations:[{type:'position.remove',id:'absent-position'}]};
  return {requestId,expectedRevision,action:{kind:'edit',operations:[operation]}};
}
const reused=/history request ID was reused with different content/;

test('a no-change receipt reserves its ID across clients, direct and previewed edits and checkpoints',async t=>{
  const {service,sessionId,clientId,request,workspace,changed}=await project(t);
  const peer=(await service.connect(sessionId)).clientId;
  const plan=await service.previewLayerAction(sessionId,peer,request);
  const noop=noChange(workspace,request.requestId);
  assert.equal((await service.commit(sessionId,clientId,noop)).status,'unchanged');
  await assert.rejects(service.commitLayerVisibility(sessionId,peer,request),reused);
  await assert.rejects(service.commitLayerAction(sessionId,peer,{...request,previewId:plan.previewId}),reused);
  await assert.rejects(service.createCheckpoint(sessionId,peer,{expectedRevision:0,requestId:request.requestId,name:'冲突快照'}),reused);
  assert.deepEqual(await service.listCheckpoints(sessionId,clientId),[]);
  const replay=await service.commit(sessionId,peer,noop);
  assert.equal(replay.status,'unchanged');
  assert.equal(replay.revision,0);
  assert.equal(replay.canUndo,false);
  assert.deepEqual(replay.workspace,workspace);
  await service.commitLayerVisibility(sessionId,peer,{...request,requestId:randomUUID()});
  const later=await service.commit(sessionId,clientId,noop);
  assert.equal(later.status,'unchanged');
  assert.equal(later.evaluatedRevision,0);
  assert.equal(later.revision,1);
  assert.deepEqual(later.workspace,changed);
});

test('a committed visibility request rejects an unchanged edit and still replays exactly once',async t=>{
  const {service,sessionId,clientId,request,workspace,changed}=await project(t);
  await service.commitLayerVisibility(sessionId,clientId,request);
  for(const revision of [0,1])
    await assert.rejects(service.commit(sessionId,clientId,noChange(workspace,request.requestId,revision)),reused);
  const replay=await service.commitLayerVisibility(sessionId,clientId,request);
  assert.deepEqual(replay.receipt,{requestId:request.requestId,committedRevision:1,replayed:true});
  assert.equal(replay.revision,1);
  assert.deepEqual(replay.workspace,changed);
});

test('checkpoint IDs cannot become no-change receipts even after the authority restarts',async t=>{
  const {root,service,sessionId,clientId,request,workspace}=await project(t);
  const checkpoint={expectedRevision:0,requestId:request.requestId,name:'起点'};
  const original=await service.createCheckpoint(sessionId,clientId,checkpoint);
  const reopened=new LocalProjectAuthority(root),peer=(await reopened.connect(sessionId)).clientId;
  for(const type of ['record','view'])
    await assert.rejects(reopened.commit(sessionId,peer,noChange(workspace,request.requestId,0,type)),reused);
  await assert.rejects(reopened.commitLayerVisibility(sessionId,peer,request),reused);
  assert.deepEqual(await reopened.createCheckpoint(sessionId,peer,checkpoint),original);
  assert.deepEqual(await reopened.listCheckpoints(sessionId,peer),[original]);
  const state=await reopened.snapshot(sessionId,peer);
  assert.equal(state.revision,0);
  assert.deepEqual(state.workspace,workspace);
});

test('a visibility intent and its explicit preview publish equivalent content and one reversible edit',async t=>{
  const {service,sessionId,clientId,request,workspace,changed}=await project(t);
  const twin=await project(t);
  const plan=await twin.service.previewLayerAction(twin.sessionId,twin.clientId,request);
  const explicit=await twin.service.commitLayerAction(twin.sessionId,twin.clientId,{...request,previewId:plan.previewId});
  const direct=await service.commitLayerVisibility(sessionId,clientId,request);
  assert.deepEqual(direct,explicit);
  assert.deepEqual(direct.workspace,changed);
  assert.equal(direct.receipt.replayed,false);
  assert.equal(direct.revision,1);
  const replay=await twin.service.commitLayerVisibility(twin.sessionId,twin.clientId,request);
  assert.equal(replay.receipt.replayed,true);
  const undo=await service.commit(sessionId,clientId,history('undo',1));
  assert.deepEqual(undo.workspace,workspace);
  assert.equal(undo.canUndo,false);
  assert.equal(undo.canRedo,true);
  assert.deepEqual((await service.commit(sessionId,clientId,history('redo',2))).workspace,changed);
});

test('a lost response replays across restart and later writes without evaluating the stale intent',async t=>{
  const {root,service,sessionId,clientId,request,workspace,changed}=await project(t);
  await service.commitLayerVisibility(sessionId,clientId,request);
  const reopened=new LocalProjectAuthority(root);
  const client=(await reopened.connect(sessionId)).clientId;
  const retry=()=>reopened.commitLayerVisibility(sessionId,client,request);
  const replay=await retry();
  assert.deepEqual(replay.workspace,changed);
  assert.deepEqual(replay.receipt,{requestId:request.requestId,replayed:true,committedRevision:1});
  const conflict=structuredClone(request);
  conflict.intent.action.visible=!request.intent.action.visible;
  await assert.rejects(reopened.commitLayerVisibility(sessionId,client,conflict),/request ID was reused/);
  await assert.rejects(reopened.commitLayerVisibility(sessionId,client,{...request,requestId:randomUUID()}),/预览已失效/);
  await reopened.commit(sessionId,client,history('undo',1));
  const later=await retry();
  assert.deepEqual(later.receipt,replay.receipt);
  assert.deepEqual(later.workspace,workspace);
  assert.equal(later.revision,2);
  const files=await readdir(join(root,sessionId,'history'));
  assert.equal(files.filter(file=>/^\d{16}\.json$/.test(file)).length,3);
});

test('only a single existing layer can be toggled and generic display replacement remains prohibited',async t=>{
  const {service,sessionId,clientId,request,workspace,changed}=await project(t);
  const apply=patch=>service.commitLayerVisibility(sessionId,clientId,{...request,...patch});
  const {intent}=request;
  for(const action of [{...intent.action,visible:1},{...intent.action,mode:'auto'},
    {type:'set-layout',mode:'auto',id:intent.action.id},{type:'remove-layer',id:intent.action.id}]){
    await assert.rejects(apply({intent:{...intent,action}}),/显隐操作/);
  }
  await assert.rejects(apply({previewId:'forged'}),/显隐操作/);
  await assert.rejects(apply({intent:{...intent,initialPreviewId:'forged'}}),/显隐操作/);
  await assert.rejects(apply({intent:{...intent,action:{...intent.action,id:'missing'}}}),/图层已不存在/);
  await assert.rejects(apply({intent:{...intent,viewId:'missing'}}),/视图已不存在/);
  await assert.rejects(service.commitLayerVisibility(sessionId,randomUUID(),request),/客户端不存在/);
  await assert.rejects(service.commit(sessionId,clientId,{...history('edit',0),action:{kind:'edit',operations:[
    {type:'view.edit',viewId:intent.viewId,operations:[{type:'view.setting',key:'authoredDisplay',value:changed.views[0].authoredDisplay}]}
  ]}}),/图层操作预览/);
  await assert.rejects(service.commit(sessionId,clientId,{...history('edit',0),action:{kind:'edit',operations:[
    {type:'view.edit',viewId:intent.viewId,operations:[{...intent.action,type:'layer.visibility.set'}]}
  ]}}),/图层操作预览/);
  const result=await service.snapshot(sessionId,clientId);
  assert.equal(result.revision,0);
  assert.deepEqual(result.workspace,workspace);
});

test('simultaneous visibility requests use the captured intent and serialize on the same project',async t=>{
  const {service,sessionId,clientId,request,changed}=await project(t);
  const second=(await service.connect(sessionId)).clientId;
  const mutable=structuredClone(request);
  const first=service.commitLayerVisibility(sessionId,clientId,mutable);
  mutable.intent.action.visible=!mutable.intent.action.visible;
  const duplicate=service.commitLayerVisibility(sessionId,second,request);
  const other=service.commitLayerVisibility(sessionId,second,{...request,requestId:randomUUID()});
  const [a,b]=await Promise.all([first,duplicate,assert.rejects(other,/预览已失效/)]);
  assert.deepEqual(a.workspace,changed);
  assert.equal(b.receipt.replayed,true);
  assert.equal(b.revision,1);
  assert.deepEqual(b.workspace,a.workspace);
});

// Prepare a real peer publication off to the side, then deliver its immutable
// generation without refreshing the first authority's private candidate.
async function deliverPeerEdit(t,original,publish){
  const {root,sessionId,service,clientId,workspace}=original;
  const peerRoot=await mkdtemp(join(tmpdir(),'mailuo-toggle-peer-'));
  t.after(()=>rm(peerRoot,{recursive:true,force:true}));
  await cp(join(root,sessionId),join(peerRoot,sessionId),{recursive:true});
  const peer=new LocalProjectAuthority(peerRoot),connection=await peer.connect(sessionId);
  await publish(peer,connection.clientId);
  assert.deepEqual((await service.snapshot(sessionId,clientId)).workspace,workspace);
  const generation=join(sessionId,'history','0000000000000001.json');
  await copyFile(join(peerRoot,generation),join(root,generation));
}

for(const missingPreview of [false,true])test('a peer receipt wins over a staged visibility change or a lost preview, preview missing='+missingPreview,async t=>{
  const original=await project(t);
  const {service,sessionId,clientId,request,root,changed}=original;
  await deliverPeerEdit(t,original,(peer,id)=>peer.commitLayerVisibility(sessionId,id,request));
  const answer=missingPreview?
    await service.commitLayerAction(sessionId,clientId,{...request,previewId:randomUUID()}):
    await service.commitLayerVisibility(sessionId,clientId,request);
  assert.deepEqual(answer.receipt,{requestId:request.requestId,committedRevision:1,replayed:true});
  assert.deepEqual(answer.workspace,changed);
  assert.equal((await readdir(join(root,sessionId,'history'))).length,2);
});

for(const noOp of [false,true])test('a concurrent checkpoint reserves its ID even at the unchanged revision, no-op='+noOp,async t=>{
  const original=await project(t);
  const {service,sessionId,clientId,workspace,request,root}=original;
  const checkpoint={expectedRevision:0,requestId:request.requestId,name:'远端起点'};
  await deliverPeerEdit(t,original,(peer,id)=>peer.createCheckpoint(sessionId,id,checkpoint));
  await assert.rejects(noOp?service.commit(sessionId,clientId,noChange(workspace,request.requestId)):
    service.commitLayerVisibility(sessionId,clientId,request),reused);
  const fresh=await service.snapshot(sessionId,clientId);
  assert.equal(fresh.revision,0);
  assert.deepEqual(fresh.workspace,workspace);
  assert.equal((await readdir(join(root,sessionId,'history'))).length,2);
  const committed=await service.commitLayerVisibility(sessionId,clientId,{...request,requestId:randomUUID()});
  assert.equal(committed.revision,1);
  assert.deepEqual(committed.workspace,original.changed);
});

test('queued preview and generic requests use the same captured input for planning, persistence and replay',async t=>{
  const {service,sessionId,clientId,request,changed}=await project(t);
  const preview=await service.previewLayerAction(sessionId,clientId,request);
  const planned={...request,previewId:preview.previewId,intent:preview.intent};
  const mutable=structuredClone(planned),first=service.commitLayerAction(sessionId,clientId,mutable);
  mutable.requestId=randomUUID();
  mutable.intent.action.visible=!mutable.intent.action.visible;
  const saved=await first;
  assert.deepEqual(saved.workspace,changed);
  assert.equal(saved.receipt.requestId,request.requestId);
  assert.equal((await service.commitLayerAction(sessionId,clientId,planned)).receipt.replayed,true);

  const row=structuredClone(changed.records[0]);
  row.fields.name='输入时的名称';
  const edit={expectedRevision:1,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'record.upsert',expectedRevision:row.revision??0,value:row}]}};
  const pending=structuredClone(edit),second=service.commit(sessionId,clientId,pending);
  pending.requestId=randomUUID();
  pending.action.operations[0].value.fields.name='调用方稍后改写的内容';
  const updated=await second;
  assert.equal(updated.receipt.requestId,edit.requestId);
  assert.equal(updated.workspace.records[0].fields.name,'输入时的名称');
  assert.equal((await service.commit(sessionId,clientId,edit)).receipt.replayed,true);
  assert.equal((await service.snapshot(sessionId,clientId)).revision,2);
});
