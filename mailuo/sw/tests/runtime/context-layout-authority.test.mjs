import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFile,mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {encodeProject,decodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/project-codec.js';

async function sample(){
  const workspace=JSON.parse(await readFile(new URL('../fixtures/record-fusion-context-v3.json',import.meta.url),'utf8'));
  const other=JSON.parse(JSON.stringify(workspace.contexts[0]).replaceAll('ctx:one','ctx:other'));other.context.label='另一个专题';workspace.contexts.push(other);
  workspace.views[0].contextLayouts['ctx:one'].extension={marker:'保留'};
  workspace.views[0].contextLayouts['ctx:one'].positions.a.note='固定点扩展';
  workspace.views[0].contextLayouts['ctx:one'].fixed.a.note='约束扩展';
  workspace.views[0].contextLayouts['ctx:other']={algorithm:'elk-layered',positions:{b:{x:777,y:888}},fixed:{b:{x:777,y:888}},custom:{keep:true}};
  const raw=Buffer.from(JSON.stringify(workspace)),attachment=Buffer.from([0,255,12,34]);
  const resource=(kind,path,bytes)=>({kind,path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  const bytes=await encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'专题布局测试',resources:[resource('workspace','workspace.json',raw),resource('attachment','attachments/evidence.bin',attachment)]},resources:new Map([['workspace.json',raw],['attachments/evidence.bin',attachment]])});
  return {workspace,bytes,attachment};
}
test('context layout is planned from current state and preserves other layouts, fixed points and extensions',async()=>{
  const item=await sample(),root=await mkdtemp(join(tmpdir(),'context-layout-')),authority=new LocalProjectAuthority(root),opened=await authority.open(item.bytes),requestId=randomUUID();
  const intent={kind:'layout',layout:{viewId:'view:one',contextId:'ctx:one',action:'arrange'}};
  const plan=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});assert.equal(plan.unchanged,false);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,item.workspace);
  const request={expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent};
  const result=await authority.commitContext(opened.sessionId,opened.clientId,request),before=item.workspace.views[0].contextLayouts,after=result.workspace.views[0].contextLayouts;
  assert.equal(after['ctx:one'].algorithm,'elk-layered');assert.deepEqual(after['ctx:one'].fixed,before['ctx:one'].fixed);
  assert.deepEqual(after['ctx:one'].extension,before['ctx:one'].extension);assert.equal(after['ctx:one'].positions.a.note,'固定点扩展');assert.deepEqual(after['ctx:one'].positions.a,{x:11,y:21,note:'固定点扩展'});
  assert.deepEqual(after['ctx:other'],before['ctx:other']);assert.deepEqual(result.workspace.records,item.workspace.records);assert.deepEqual(result.workspace.relations,item.workspace.relations);
  await assert.rejects(()=>authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),intent}),/已变化/);
  const restarted=new LocalProjectAuthority(root),reconnected=await restarted.connect(opened.sessionId);
  const replay=await restarted.commitContext(opened.sessionId,reconnected.clientId,request);assert.equal(replay.receipt.replayed,true);assert.deepEqual(replay.workspace,result.workspace);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,item.workspace);
  const redone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redone.workspace,result.workspace);
  const exported=await authority.export(opened.sessionId,opened.clientId,redone.revision),project=await decodeProject(exported.bytes);assert.deepEqual(project.workspace,result.workspace);assert.deepEqual(Buffer.from(project.resources.get('attachments/evidence.bin')),item.attachment);
});
test('a later edit invalidates the previous layout preview without changing either topic',async()=>{
  const item=await sample(),authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'context-layout-stale-'))),opened=await authority.open(item.bytes),peer=await authority.connect(opened.sessionId),requestId=randomUUID();
  const intent={kind:'layout',layout:{viewId:'view:one',contextId:'ctx:one',action:'arrange'}};
  const plan=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const source=item.workspace.sources[0];const edit=await authority.commit(opened.sessionId,peer.clientId,{expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',operations:[{type:'source.upsert',value:{...source,title:'其他客户端修改'}}]}});
  await assert.rejects(()=>authority.commitContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent}),/预览已失效/);
  const current=await authority.snapshot(opened.sessionId,opened.clientId);assert.deepEqual(current.workspace,edit.workspace);assert.deepEqual(current.workspace.views,item.workspace.views);
});
test('reset and unpin operate on one selected topic and retain unrelated layout metadata',async()=>{
  const item=await sample(),authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'context-layout-reset-'))),opened=await authority.open(item.bytes);
  async function act(revision,layout){const requestId=randomUUID(),intent={kind:'layout',layout},plan=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,intent});return authority.commitContext(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,previewId:plan.previewId,intent:plan.intent});}
  const unpinned=await act(0,{viewId:'view:one',contextId:'ctx:one',action:'unpin',recordId:'a'});
  assert.equal(Object.hasOwn(unpinned.workspace.views[0].contextLayouts['ctx:one'].fixed,'a'),false);
  assert.deepEqual(unpinned.workspace.views[0].contextLayouts['ctx:other'],item.workspace.views[0].contextLayouts['ctx:other']);
  const reset=await act(1,{viewId:'view:one',contextId:'ctx:other',action:'reset'});assert.equal(reset.workspace.views[0].contextLayouts['ctx:other'].algorithm,'existing');
});
test('reset keeps position extensions separate from fixed-point extensions through undo and redo',async()=>{
  const item=await sample(),layout=item.workspace.views[0].contextLayouts['ctx:one'];
  layout.positions.a={x:100,y:200,note:'位置值',positionOnly:{keep:true}};
  layout.fixed.a={x:11,y:21,note:'固定值',fixedOnly:{keep:true}};
  item.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(item.bytes),new TextEncoder().encode(JSON.stringify(item.workspace))));
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'context-layout-reset-ext-'))),opened=await authority.open(item.bytes),requestId=randomUUID();
  const intent={kind:'layout',layout:{viewId:'view:one',contextId:'ctx:one',action:'reset'}};
  const preview=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:preview.previewId,intent:preview.intent});
  const after=result.workspace.views[0].contextLayouts;
  assert.deepEqual(after['ctx:one'].positions.a,{x:11,y:21,note:'位置值',positionOnly:{keep:true}});
  assert.deepEqual(after['ctx:one'].fixed.a,layout.fixed.a);
  assert.equal(Object.hasOwn(after['ctx:one'].positions,'b'),false);
  assert.deepEqual(after['ctx:other'],item.workspace.views[0].contextLayouts['ctx:other']);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,item.workspace);
  const redone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redone.workspace,result.workspace);
});
