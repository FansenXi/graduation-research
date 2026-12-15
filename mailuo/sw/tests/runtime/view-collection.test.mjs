import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {decodeProject,encodeProject,createEmptyProject,replaceProjectWorkspace,replaceEditedProjectWorkspace} from '../../dist/project-files/src/index.js';
import {prepareVersionedWorkspaceBatch as prepare,workspaceV3CommandRegistry} from '../../dist/workspace-commands/src/index.js';

const sample=new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
const demo=async()=>(await decodeProject(await readFile(sample))).workspace;
const add={type:'view.create',viewId:'view:blank',label:'空白视图'};
const copy={type:'view.copy',sourceViewId:'view:layers',viewId:'view:copy',label:'通信副本'};
const rename={type:'view.rename',viewId:copy.viewId,label:'分册通信'};
const erase=viewId=>({type:'view.delete',viewId});
const apply=async(w,op)=>(await prepare(w,[op])).workspace;

test('view collection is a closed set of independent V3 operations and blank views have one empty editable layer',async()=>{
  const empty=(await decodeProject(await createEmptyProject('空白项目'))).workspace;
  const v3=await apply(empty,add);
  assert.deepEqual(empty.views,[]);
  assert.equal((await apply(empty,{...add,label:'视图 1'})).views.length,1);
  await assert.rejects(apply({...empty,opaque:'layer:'+add.viewId},add),/图层标识/);
  assert.equal(v3.views.length,1);
  assert.equal(v3.views[0].label,add.label);
  assert.equal(v3.views[0].authoredDisplay.layers.length,1);
  assert.deepEqual(v3.views[0].authoredDisplay.nodeDisplays,[]);
  const second=await apply(v3,{...add,viewId:'extra',label:'  第二视图  '});
  assert.deepEqual(second.views.map(v=>v.label),['空白视图','第二视图']);
  assert.deepEqual(await apply(second,erase('extra')),v3);
  await assert.rejects(apply(v3,erase(add.viewId)),/至少/);
  await assert.rejects(apply(v3,{...add,viewId:'new'}),/同名/);
  await assert.rejects(apply(v3,{...add,label:'名称'}),/标识/);
  await assert.rejects(apply(v3,{...add,viewId:'v2',label:'  '}),/名称/);
  await assert.rejects(apply(v3,{...add,viewId:'v2',label:'新建',authoredDisplay:{}}),/字段/);
  await assert.rejects(apply(v3,copy),/不存在/);
  await assert.rejects(prepare(v3,[add,copy]),/单独/);
  await assert.rejects(apply({...empty,formatVersion:'0.5.2'},add),/V3/);
  for(const op of [add,copy,rename,erase('x')])assert.ok(workspaceV3CommandRegistry[op.type]);
});

test('copy and rename keep every display, branch, role, layout, source and extension in view scope',async()=>{
  const w=await demo(),base=structuredClone(w);
  const copied=await apply(w,copy);
  const expected={...base.views[0],id:copy.viewId,label:copy.label};
  assert.deepEqual(copied,{...base,views:[...base.views,expected]});
  const updated=await apply(copied,rename);
  assert.deepEqual(updated,{...base,views:[...base.views,{...expected,label:rename.label}]});
  assert.deepEqual(await apply(updated,erase(copy.viewId)),base);
  assert.deepEqual(await apply(updated,erase(copy.sourceViewId)),{...base,views:[{...expected,label:rename.label}]});
  assert.deepEqual(w,base);
});

test('a view removal refuses dangling outside references and respects local identities',async()=>{
  const w=await demo(),copied=await apply(w,copy);
  const display=w.views[0].authoredDisplay.nodeDisplays[0].id;
  for(const value of [display,{[copy.viewId]:true},[copy.viewId]]){
    await assert.rejects(apply({...copied,unknownExtension:value},erase(copy.viewId)),/引用/);
  }
  const foreign=structuredClone(copied);
  foreign.views[0].unknownExtension={target:copy.viewId};
  await assert.rejects(apply(foreign,erase(copy.viewId)),/引用/);
  const reserved={...w,unknownExtension:{viewId:copy.viewId}};
  await assert.rejects(apply(reserved,copy),/标识/);
});

test('deleting an explicit opening view promotes the survivor on export only, including checkpoints, undo and restart',async t=>{
  const root=await mkdtemp(join(tmpdir(),'views-history-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const input=await decodeProject(await readFile(sample)),w=await apply(input.workspace,copy);
  const document=await replaceEditedProjectWorkspace(input,w);
  document.manifest.defaultViewId=copy.viewId;
  const bytes=await encodeProject(document);
  const service=new LocalProjectAuthority(root);
  const {sessionId,clientId,defaultViewId}=await service.open(bytes);
  assert.equal(defaultViewId,copy.viewId);
  const checkpoint=await service.createCheckpoint(sessionId,clientId,{expectedRevision:0,requestId:randomUUID(),name:'两份视图'});
  const change={requestId:randomUUID(),expectedRevision:0,action:{kind:'edit',operations:[erase(copy.viewId)]}};
  await service.preview(sessionId,clientId,change);
  assert.deepEqual((await service.snapshot(sessionId,clientId)).workspace,w);
  const first=await service.commit(sessionId,clientId,change);
  assert.deepEqual(first.workspace,input.workspace);
  await assert.rejects(service.commit(sessionId,clientId,{...change,requestId:randomUUID()}),/stale|revision|变化/);
  const project=await decodeProject((await service.export(sessionId,clientId,1)).bytes);
  assert.equal(project.manifest.defaultViewId,copy.sourceViewId);
  assert.deepEqual(project.workspace,input.workspace);
  const previous=await decodeProject(await service.exportCheckpoint(sessionId,clientId,{id:checkpoint.id,expectedRevision:1}));
  assert.deepEqual(previous.workspace,w);
  assert.equal(previous.manifest.defaultViewId,copy.viewId);
  const undo=await service.commit(sessionId,clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undo.workspace,w);
  assert.equal((await decodeProject((await service.export(sessionId,clientId,2)).bytes)).manifest.defaultViewId,copy.viewId);
  const restarted=new LocalProjectAuthority(root),other=await restarted.connect(sessionId);
  const redo=await restarted.commit(sessionId,other.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redo.workspace,input.workspace);
  assert.equal((await restarted.snapshot(sessionId,other.clientId)).defaultViewId,copy.sourceViewId);
  await assert.rejects(replaceProjectWorkspace(document,new TextEncoder().encode(JSON.stringify(input.workspace))),/defaultViewId/);
});
