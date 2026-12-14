import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import fs from 'node:fs/promises';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expandStoredHistory} from '../../dist/workspace-commands/src/workspace-history.js';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {canvasNodeRequestIds} from '../../dist/workspace-commands/src/canvas-node-create.js';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/workspace-history.js';
import {decodeProject,encodeProject} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3,migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {defaultSpatialConfig,prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {applyJsonDelta} from '../../tools/history-json-delta.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=workspace=>hash(JSON.stringify(workspace));
const direct=(workspace,revision,input,requestId=randomUUID())=>({direct:true,expectedRevision:revision,requestId,expectedWorkspaceSha256:digest(workspace),intent:{viewId:'default',input}});
const initial=(name='第一点')=>({target:{kind:'initial'},position:{x:25,y:-32},name});
async function root(t){const directory=await mkdtemp(join(tmpdir(),'mailuo-direct-node-'));t.after(()=>rm(directory,{recursive:true,force:true}));return directory;}
async function fixture(mutate=()=>{}){
  const old=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  old.formatVersion='0.5.2';old.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(old),view=workspace.views[0];
  view.spatial={...defaultSpatialConfig(),unitScale:.035};view.authoredDisplay.layers[0].mailuoLayoutMode='manual';
  view.authoredDisplay.nodeDisplays.filter(n=>n.layerId===view.authoredDisplay.layers[0].id).forEach((n,i)=>{n.position={x:50+100*i,y:50};n.fixed=true;});
  workspace.opaque=JSON.parse('{"__proto__":{"preserve":true},"extra":[1,null]}');
  mutate(workspace);
  const bytes=Buffer.from(JSON.stringify(workspace)),attachment=Buffer.from([0,255,3]),resource=(kind,path,data)=>({kind,path,size:data.length,sha256:hash(data)});
  const manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'手动层',resources:[resource('workspace','workspace.json',bytes),resource('attachment','attachments/a.bin',attachment)]};
  return {workspace,attachment,bytes:await encodeProject({manifest,resources:new Map([['workspace.json',bytes],['attachments/a.bin',attachment]])})};
}
async function draw(workspace){
  const {views,editor}=await decodeWorkspaceV3(JSON.stringify(workspace));
  const prepared=await prepareAuthoredSpatial({view:views[0],snapshot:editor.snapshot,schema:editor.schema.toJSON()});
  const scene=composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true,useAuthoredLayerSpace:true});
  return new Map(scene.projection.nodes.filter(n=>n.kind==='record').map(n=>[n.nodeDisplayId,n.position]));
}

test('request identity generates reproducible, kind-scoped node identifiers',()=>{
  const requestId=randomUUID(),a=canvasNodeRequestIds(requestId),b=canvasNodeRequestIds(requestId);
  const kinds=['record','type','node-display','layer','record','layer'];
  const first=kinds.map(kind=>a(kind)),second=kinds.map(kind=>b(kind));
  assert.deepEqual(first,second);assert.equal(new Set(first).size,first.length);
  assert.throws(()=>canvasNodeRequestIds('not-a-uuid'),/身份/);
});

test('direct node creates deterministic identities and a durable reversible picked point',async t=>{
  const directory=await root(t),authority=new LocalProjectAuthority(directory),opened=await authority.create('首点');
  assert.equal(opened.capabilities.directCanvasNode,true);
  const request=direct(opened.workspace,0,initial()),ids=canvasNodeRequestIds(request.requestId),layer=ids('layer'),record=ids('record'),display=ids('node-display'),type=ids('type');
  const made=await authority.commitCanvasNode(opened.sessionId,opened.clientId,request);
  assert.deepEqual(made.receipt,{requestId:request.requestId,committedRevision:1,replayed:false});
  assert.equal(made.capabilities.directCanvasNode,true);
  assert.equal(made.workspace.records[0].id,record);assert.equal(made.workspace.records[0].typeId,type);
  const node=made.workspace.views[0].authoredDisplay.nodeDisplays[0];assert.equal(node.id,display);assert.equal(node.entityId,record);assert.equal(node.layerId,layer);assert.deepEqual(node.position,{x:25,y:-32});assert.equal(node.fixed,true);
  const replay=await authority.commitCanvasNode(opened.sessionId,opened.clientId,request);assert.equal(replay.receipt.replayed,true);assert.deepEqual(replay.workspace,made.workspace);
  await assert.rejects(()=>authority.commitCanvasNode(opened.sessionId,opened.clientId,{...request,expectedWorkspaceSha256:'0'.repeat(64)}),/reused/);
  await assert.rejects(()=>authority.commitCanvasNode(opened.sessionId,opened.clientId,{...request,intent:{...request.intent,input:{...request.intent.input,name:'篡改'}}}),/reused/);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,opened.workspace);
  const redone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redone.workspace,made.workspace);
  const restart=new LocalProjectAuthority(directory),connected=await restart.connect(opened.sessionId);
  const recovered=await restart.commitCanvasNode(opened.sessionId,connected.clientId,request);assert.equal(recovered.receipt.replayed,true);assert.deepEqual(recovered.workspace,made.workspace);
});

test('direct requests bind the exact baseline, reject arbitrary identities and keep legacy previews',async t=>{
  const directory=await root(t),authority=new LocalProjectAuthority(directory),opened=await authority.create('校验');
  const req=direct(opened.workspace,0,initial()),id=opened.sessionId,client=opened.clientId;
  for(const bad of [
    {...req,previewId:'forbidden'},
    {...req,requestId:'not-random-uuid'},
    {...req,expectedWorkspaceSha256:'invalid'},
    {...req,intent:{...req.intent,recordId:'user:chosen'}},
    {...req,intent:{...req.intent,input:{...req.intent.input,displayId:'chosen'}}},
    {...req,intent:{...req.intent,input:{...req.intent.input,position:{x:25,y:32,z:4}}}},
  ])await assert.rejects(()=>authority.commitCanvasNode(id,client,bad),/请求无效/);
  await assert.rejects(()=>authority.commitCanvasNode(id,client,{...req,expectedWorkspaceSha256:'0'.repeat(64)}),/预览已失效/);
  await assert.rejects(()=>authority.commitCanvasNode(id,client,{expectedRevision:0,requestId:req.requestId,intent:req.intent}),/预览已失效/);
  assert.deepEqual((await authority.snapshot(id,client)).workspace,opened.workspace);
  const legacyId=randomUUID(),preview=await authority.previewCanvasNode(id,client,{expectedRevision:0,requestId:legacyId,intent:req.intent});
  const legacy=await authority.commitCanvasNode(id,client,{expectedRevision:0,requestId:legacyId,previewId:preview.previewId,intent:preview.intent});
  assert.equal(legacy.workspace.records[0].id,preview.recordId);
  assert.equal((await authority.commitCanvasNode(id,client,{expectedRevision:0,requestId:legacyId,intent:preview.intent})).receipt.replayed,true);
  await assert.rejects(()=>authority.commitCanvasNode(id,client,req),/失效|变化/);
});

test('same-revision source replacement cannot inherit a picked point',async t=>{
  const directory=await root(t),authority=new LocalProjectAuthority(directory),opened=await authority.create('同修订');
  const req=direct(opened.workspace,0,initial()),altered=structuredClone(opened.workspace);altered.opaque={changed:true};
  const api=createWorkspaceHistoryApi(),different=await api.startWorkspaceSession(opened.projectId,altered);
  const path=join(directory,opened.sessionId,'history','0000000000000000.json'),record=JSON.parse(await readFile(path,'utf8'));
  record.serialized=api.serializeWorkspaceSession(different);await writeFile(path,JSON.stringify(record)+'\n');
  await assert.rejects(()=>authority.commitCanvasNode(opened.sessionId,opened.clientId,req),/预览已失效/);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,altered);
  assert.deepEqual(await readdir(join(directory,opened.sessionId,'history')),['0000000000000000.json']);
});

for(const warm of [false,true])test(`publication rechecks a same-revision replacement after direct planning (warm=${warm})`,async t=>{
  const directory=await root(t),authority=new LocalProjectAuthority(directory),opened=await authority.create('并发替换');
  const req=direct(opened.workspace,0,initial()),altered=structuredClone(opened.workspace);altered.opaque={changed:'期间替换'};
  const api=createWorkspaceHistoryApi(),different=await api.startWorkspaceSession(opened.projectId,altered);
  const path=join(directory,opened.sessionId,'history','0000000000000000.json'),record=JSON.parse(await readFile(path,'utf8'));
  record.serialized=api.serializeWorkspaceSession(different);
  // A cold plan first reads the session. A warm plan uses the private
  // candidate. In both cases replace the file at the final CAS read.
  if(!warm)await authority.create('另一项目');
  const publicationRead=warm?1:2;
  const originalRead=fs.readFile;let checks=0;
  fs.readFile=async (...args)=>{if(String(args[0])===path&&++checks===publicationRead)await fs.writeFile(path,JSON.stringify(record)+'\n');return originalRead(...args);};syncBuiltinESMExports();
  try{await assert.rejects(()=>authority.commitCanvasNode(opened.sessionId,opened.clientId,req),/操作预览已失效，请重新预览/);}
  finally{fs.readFile=originalRead;syncBuiltinESMExports();}
  assert.ok(checks>=publicationRead);assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,altered);
  assert.deepEqual(await readdir(join(directory,opened.sessionId,'history')),['0000000000000000.json']);
});

test('independent authorities publish at most one node from a shared revision',async t=>{
  const directory=await root(t),left=new LocalProjectAuthority(directory),opened=await left.create('并发点');
  const right=new LocalProjectAuthority(directory),peer=await right.connect(opened.sessionId);
  const a=direct(opened.workspace,0,initial('甲')),b=direct(opened.workspace,0,initial('乙'));
  const results=await Promise.allSettled([left.commitCanvasNode(opened.sessionId,opened.clientId,a),right.commitCanvasNode(opened.sessionId,peer.clientId,b)]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.match(results.find(x=>x.status==='rejected').reason.message,/stale|变化|失效/);
  const winner=results.find(x=>x.status==='fulfilled').value,final=await left.snapshot(opened.sessionId,opened.clientId);
  assert.equal(final.revision,1);assert.deepEqual(final.workspace,winner.workspace);assert.equal(final.workspace.records.length,1);
});

test('concurrent identical direct requests publish once and return the same node',async t=>{
  const directory=await root(t),left=new LocalProjectAuthority(directory),opened=await left.create('并发重试');
  const right=new LocalProjectAuthority(directory),peer=await right.connect(opened.sessionId),request=direct(opened.workspace,0,initial('同一请求'));
  const results=await Promise.all([left.commitCanvasNode(opened.sessionId,opened.clientId,request),right.commitCanvasNode(opened.sessionId,peer.clientId,request)]);
  assert.deepEqual(results.map(x=>x.receipt.replayed).sort(),[false,true]);
  assert.deepEqual(results[0].workspace,results[1].workspace);assert.equal(results[0].workspace.records.length,1);
  assert.equal((await left.snapshot(opened.sessionId,opened.clientId)).revision,1);
});

async function lastViewOperation(directory,opened){
  const store=createNodeWorkspaceHistoryStore(join(directory,opened.sessionId,'history'),{compactHistory:true});
  const {record}=await store.inspect();
  const history=JSON.parse(await expandStoredHistory(record.serialized));
  return history.state.past.at(-1).action.operations.find(op=>op.type==='view.edit').operations[0];
}
test('a positioned display alone is journaled for established layers, including hidden nodes and opaque extensions',async t=>{
  const directory=await root(t),authority=new LocalProjectAuthority(directory);
  for(const mode of ['manual','auto','implicit','mixed']){
    const sample=await fixture(workspace=>{
      const config=workspace.views[0].authoredDisplay,layer=config.layers[0];
      layer.mailuoLayerSpace={format:'mailuo-authored-layer-space',version:1,scale:2,originX:-10,originY:8};
      layer.opaque={untouched:['甲','乙']};config.layers[1].visible=false;
      config.nodeDisplays[0].vendor=JSON.parse('{"__proto__":{"retained":true},"k":[1,3]}');
      if(mode==='auto'||mode==='implicit'){
        for(const n of config.nodeDisplays)if(n.layerId===layer.id){delete n.position;delete n.fixed;}
        if(mode==='auto')layer.mailuoLayoutMode='auto';
        else delete layer.mailuoLayoutMode;
      }else if(mode==='mixed')delete config.nodeDisplays.at(-1).position;
    });
    const opened=await authority.open(sample.bytes),view=opened.workspace.views[0],layerId=view.authoredDisplay.layers[0].id;
    const position={x:-154,y:9},request=direct(opened.workspace,0,{target:{kind:'existing',layerId,visible:true},position,name:'新节点'});
    request.intent.viewId=view.id;
    const made=await authority.commitCanvasNode(opened.sessionId,opened.clientId,request);
    const ids=canvasNodeRequestIds(request.requestId),recordId=ids('record'),id=ids('node-display');
    const expected=structuredClone(view);
    expected.authoredDisplay.nodeDisplays.push({id,entityId:recordId,layerId,position,fixed:true});
    assert.equal(JSON.stringify(made.workspace.views[0]),JSON.stringify(expected),mode);
    const op=await lastViewOperation(directory,opened);
    if(mode==='auto'||mode==='manual')assert.deepEqual(op,{type:'node-display.add',id,recordId,layerId,position});
    else assert.deepEqual(op,{type:'view.setting',key:'authoredDisplay',value:expected.authoredDisplay});
    const undo=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
    assert.deepEqual(undo.workspace,opened.workspace);
    const redo=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
    assert.deepEqual(redo.workspace,made.workspace);
    const replay=await authority.commitCanvasNode(opened.sessionId,opened.clientId,request);
    assert.equal(replay.receipt.replayed,true);
  }
});
test('a preexisting unrecognized layer space still blocks a picked point without changing the project',async t=>{
  const directory=await root(t),sample=await fixture(workspace=>{
    workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace={format:'external'};
  });
  const authority=new LocalProjectAuthority(directory),opened=await authority.open(sample.bytes);
  const request=direct(opened.workspace,0,{target:{kind:'existing',layerId:'layer:letters',visible:true},position:{x:9,y:18},name:'不应写入'});
  request.intent.viewId='view:layers';
  await assert.rejects(authority.commitCanvasNode(opened.sessionId,opened.clientId,request),/invalid authored layer space/);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,opened.workspace);
});

test('direct creation preserves existing manual layer space, opaque data and multi-role relations',async t=>{
  const directory=await root(t),sample=await fixture(),authority=new LocalProjectAuthority(directory),opened=await authority.open(sample.bytes),before=await draw(opened.workspace);
  const request=direct(opened.workspace,0,{target:{kind:'existing',layerId:'layer:letters',visible:true},position:{x:2100,y:40},name:'落点'});
  request.intent.viewId='view:layers';
  const made=await authority.commitCanvasNode(opened.sessionId,opened.clientId,request),after=await draw(made.workspace);
  for(const [id,position] of before)assert.deepEqual(after.get(id),position);
  assert.deepEqual(made.workspace.relations,opened.workspace.relations);assert.deepEqual(made.workspace.opaque,opened.workspace.opaque);
  const ids=canvasNodeRequestIds(request.requestId),record=ids('record'),display=ids('node-display');
  const node=made.workspace.views[0].authoredDisplay.nodeDisplays.find(x=>x.id===display);
  assert.equal(node.entityId,record);assert.deepEqual(node.position,{x:2100,y:40});assert.equal(node.fixed,true);
  assert.ok(made.workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace);
  assert.equal((await lastViewOperation(directory,opened)).type,'view.setting');
  const archive=await authority.export(opened.sessionId,opened.clientId,1),reopened=await authority.open(archive.bytes);
  assert.deepEqual(await draw(reopened.workspace),after);
});

test('an explicitly revealed hidden layer accepts a point without changing its visibility',async t=>{
  const directory=await root(t),sample=await fixture(workspace=>{workspace.views[0].authoredDisplay.layers[0].visible=false;}),authority=new LocalProjectAuthority(directory),opened=await authority.open(sample.bytes);
  const picked={target:{kind:'existing',layerId:'layer:letters',visible:true,revealed:true},position:{x:42,y:17},name:'临时显示'};
  const request=direct(opened.workspace,0,picked);request.intent.viewId='view:layers';
  const hidden={...request,intent:{...request.intent,input:{...picked,target:{...picked.target,revealed:false}}}};
  await assert.rejects(()=>authority.commitCanvasNode(opened.sessionId,opened.clientId,hidden),/隐藏/);
  const result=await authority.commitCanvasNode(opened.sessionId,opened.clientId,request);
  assert.equal(result.workspace.views[0].authoredDisplay.layers[0].visible,false);
  const ids=canvasNodeRequestIds(request.requestId),nodeId=ids('node-display');
  assert.deepEqual(result.workspace.views[0].authoredDisplay.nodeDisplays.find(x=>x.id===nodeId).position,picked.position);
});

test('an existing generated identity and unverified resources both block publication',async t=>{
  const directory=await root(t),requestId=randomUUID(),ids=canvasNodeRequestIds(requestId),recordId=ids('record');
  const sample=await fixture(workspace=>workspace.records.push({id:recordId,typeId:'fixture.person',schemaVersion:1,fields:{name:'已有节点'}}));
  const authority=new LocalProjectAuthority(directory),opened=await authority.open(sample.bytes);
  const input={target:{kind:'existing',layerId:'layer:letters',visible:true},position:{x:4,y:6},name:'不能覆盖'};
  const request=direct(opened.workspace,0,input,requestId);request.intent.viewId='view:layers';
  await assert.rejects(()=>authority.commitCanvasNode(opened.sessionId,opened.clientId,request),/标识已存在/);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,opened.workspace);
  const project=await decodeProject(sample.bytes),snapshot=Buffer.from('{"opaque":true}'),path='snapshots/unknown.json';
  project.manifest.resources.push({kind:'snapshot',path,size:snapshot.length,sha256:hash(snapshot),required:false});project.resources.set(path,snapshot);
  const archive=await encodeProject(project,{verifySnapshot:async()=>{}}),readonly=await authority.open(archive);
  assert.equal(readonly.readOnly,true);
  const blocked=direct(readonly.workspace,0,input);blocked.intent.viewId='view:layers';
  await assert.rejects(()=>authority.commitCanvasNode(readonly.sessionId,readonly.clientId,blocked),/只读/);
  assert.deepEqual((await authority.snapshot(readonly.sessionId,readonly.clientId)).workspace,readonly.workspace);
});

test('HTTP direct commit still enforces its capability and recovers the original request',async t=>{
  const directory=await root(t),token=randomUUID(),server=await createProjectServer({root:directory,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}/api/sessions`,auth={authorization:`Bearer ${token}`,'content-type':'application/json'};
  const opened=await (await fetch(base,{method:'POST',headers:auth,body:JSON.stringify({name:'HTTP'})})).json();
  const endpoint=`${base}/${opened.sessionId}`,headers={...auth,'x-mailuo-client':opened.clientId},request=direct(opened.workspace,0,initial());
  async function send(payload,extra={}){const r=await fetch(endpoint+'/commit-canvas-node',{method:'POST',headers:{...headers,...extra},body:JSON.stringify(payload)});return {status:r.status,body:await r.json()};}
  assert.equal((await fetch(endpoint+'/snapshot')).status,401);
  assert.equal((await fetch(endpoint+'/commit-canvas-node',{method:'POST',headers:{'content-type':'application/json','x-mailuo-client':opened.clientId},body:JSON.stringify(request)})).status,401);
  const saved=await send(request);assert.equal(saved.status,200);assert.equal(saved.body.receipt.replayed,false);assert.equal(saved.body.capabilities.directCanvasNode,true);
  const replay=await send(request);assert.equal(replay.status,200);assert.equal(replay.body.receipt.replayed,true);assert.deepEqual(replay.body.workspace,saved.body.workspace);
  const changed=await send({...request,expectedWorkspaceSha256:'0'.repeat(64)});assert.equal(changed.status,400);assert.match(changed.body.error,/reused/);
  const layerId=saved.body.workspace.views[0].authoredDisplay.layers[0].id;
  const second=direct(saved.body.workspace,1,{target:{kind:'existing',layerId,visible:true},position:{x:15,y:16},name:'第二点'});
  const delta=await send(second,{'x-mailuo-workspace':'delta-v1'});
  assert.equal(delta.status,200);assert.ok(delta.body.workspaceDelta);
  const restored=applyJsonDelta(saved.body.workspace,delta.body.workspaceDelta.changes);
  assert.equal(digest(restored),delta.body.workspaceDelta.sha256);assert.equal(delta.body.workspaceDelta.baseRevision,1);
  const snapshot=await (await fetch(endpoint+'/snapshot',{headers})).json();assert.deepEqual(restored,snapshot.workspace);
});
