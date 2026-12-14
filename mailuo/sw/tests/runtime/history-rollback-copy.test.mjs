import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';
import {exportSessionCopy} from '../../tools/export-session-copy.mjs';

async function roots(t){
  const root=await mkdtemp(join(tmpdir(),'mailuo-session-copy-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const input=join(root,'source'),output=join(root,'output');
  const owner=new LocalProjectAuthority(input);
  const created=await owner.create('保留原会话');
  const {sessionId,clientId}=created;
  for(let i=0;i<3;i++)await owner.createCheckpoint(sessionId,clientId,{expectedRevision:0,requestId:randomUUID(),name:'阶段 '+i});
  return {owner,input,output,sessionId};
}
async function contents(path){
  const result=new Map();
  for(const entry of await readdir(path,{recursive:true,withFileTypes:true})){
    const file=join(entry.parentPath,entry.name);
    result.set(file,entry.isFile()?await readFile(file):null);
  }
  return result;
}

test('offline export expands named checkpoints, preserves all sessions and reopens without touching the source',async t=>{
  const {owner,input,output,sessionId}=await roots(t);
  const other=await owner.create('第二会话');
  const before=await contents(input);
  const {root,sessions}=await exportSessionCopy(input,output);
  assert.equal(sessions.length,2);
  const old=new LocalProjectAuthority(root);
  for(const id of [sessionId,other.sessionId]){
    const dir=join(root,id),copy=join(dir,'history');
    const record=JSON.parse(await readFile(join(copy,'0000000000000000.json')));
    assert.equal(record.sequence,0);assert.equal(record.version,2);
    for(const checkpoint of record.checkpoints)assert.equal(checkpoint.workspace.formatVersion,'0.5.3');
    const original=await createNodeWorkspaceHistoryStore(join(input,id,'history'),{compactHistory:true}).inspect();
    assert.deepEqual(record,{...original.record,sequence:0});
    for(const file of ['session.json','source.mlproj'])assert.deepEqual(await readFile(join(dir,file)),await readFile(join(input,id,file)));
    const connected=await old.connect(id);
    assert.equal(connected.revision,original.inspection.revision);
    await old.createCheckpoint(id,connected.clientId,{requestId:randomUUID(),expectedRevision:0,name:'独立保存'});
  }
  assert.deepEqual(await contents(input),before);
  const after=await contents(output);
  await assert.rejects(exportSessionCopy(input,output),{code:'EEXIST'});
  assert.deepEqual(await contents(output),after);
  await assert.rejects(exportSessionCopy(input,join(input,'nested')),/新目录/);
  assert.deepEqual(await contents(input),before);
});

test('a failed offline export never publishes a partial catalog or alters source data',async t=>{
  const {input,output,sessionId}=await roots(t);
  const file=join(input,sessionId,'source.mlproj'),bytes=await readFile(file);
  await writeFile(file,'damaged');
  let before=await contents(input);
  await assert.rejects(exportSessionCopy(input,output),/未通过核对/);
  await assert.rejects(readdir(output),{code:'ENOENT'});
  assert.deepEqual(await contents(input),before);
  await writeFile(file,bytes);
  await writeFile(join(input,sessionId,'history','0000000000000003.json'),'damaged');
  before=await contents(input);
  await assert.rejects(exportSessionCopy(input,output));
  await assert.rejects(readdir(output),{code:'ENOENT'});
  assert.deepEqual(await contents(input),before);
});
