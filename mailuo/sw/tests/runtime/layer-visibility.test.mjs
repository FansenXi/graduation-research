import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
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
