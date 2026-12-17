import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalProjectAuthority,httpWorkspaceDeltaReply} from '../../tools/local-project-authority.mjs';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';

test('项目名称持久化、导出和工作区撤销',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-naming-'));
  let authority=new LocalProjectAuthority(root);
  const opened=await authority.create('未命名项目');
  const {sessionId,clientId}=opened,sourcePath=join(root,sessionId,'source.mlproj');
  const original=await readFile(sourcePath);
  const requestId=randomUUID(),intent={viewId:'default',input:{target:{kind:'initial'},position:{x:12,y:34},name:'第一次主题'}};
  const preview=await authority.previewCanvasNode(sessionId,clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitCanvasNode(sessionId,clientId,{previewId:preview.previewId,expectedRevision:0,requestId,intent:preview.intent},httpWorkspaceDeltaReply);
  assert.equal(result.name,'第一次主题');
  assert.equal((await authority.list())[0].name,'第一次主题');
  await authority.renameProject(sessionId,clientId,{name:'手动名称',expectedName:'第一次主题'});
  const undone=await authority.commit(sessionId,clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.equal(undone.name,'手动名称');
  assert.deepEqual(undone.workspace,opened.workspace);
  const redone=await authority.commit(sessionId,clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.equal(redone.name,'手动名称');
  const exported=await decodeProject((await authority.export(sessionId,clientId,3)).bytes);
  assert.equal(exported.manifest.name,'手动名称');
  assert.equal(exported.workspace.records[0].fields.name,'第一次主题');
  assert.deepEqual(await readFile(sourcePath),original);
  authority=new LocalProjectAuthority(root);
  assert.equal((await authority.list())[0].name,'手动名称');
  assert.equal((await authority.connect(sessionId)).name,'手动名称');
  const reopened=await authority.open((await authority.export(sessionId,(await authority.connect(sessionId)).clientId,3)).bytes);
  assert.equal(reopened.name,'手动名称');
});

test('已有名称不被首个主题覆盖',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-named-')));
  const opened=await authority.create('已有名称'),requestId=randomUUID();
  const intent={viewId:'default',input:{target:{kind:'initial'},position:{x:0,y:0},name:'另一主题'}};
  const preview=await authority.previewCanvasNode(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitCanvasNode(opened.sessionId,opened.clientId,{previewId:preview.previewId,expectedRevision:0,requestId,intent:preview.intent});
  assert.equal(result.name,'已有名称');
});

test('有名的旧文件在本机沿用文件名，优先保留作者的项目名',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-naming-file-'));
  const authority=new LocalProjectAuthority(root);
  for(const [before,file,expected] of [['未命名项目','观鸟路线.mlproj','观鸟路线'],
    ['茶会安排','周六.mlproj','茶会安排'],['未命名项目','a/b.mlproj','未命名项目']]){
    const created=await authority.create(before);
    const source=await readFile(join(root,created.sessionId,'source.mlproj'));
    const opened=await authority.open(source,file);
    assert.equal(opened.name,expected);
    assert.deepEqual(await readFile(join(root,opened.sessionId,'source.mlproj')),source);
    const resumed=await new LocalProjectAuthority(root).connect(opened.sessionId);
    assert.equal(resumed.name,expected);
    assert.deepEqual(resumed.workspace,created.workspace);
  }
});
