import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rename,rm,stat,utimes,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {createProjectCatalog} from '../../tools/project-catalog.mjs';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

async function directory(t){
  const root=await mkdtemp(join(tmpdir(),'mailuo-list-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
async function populate(authority){
  const opened=await authority.create('校验手稿');
  const {sessionId,clientId}=opened,requestId=randomUUID();
  const intent={viewId:'default',input:{target:{kind:'initial'},position:{x:2,y:3},name:'章节'}};
  const plan=await authority.previewCanvasNode(sessionId,clientId,{expectedRevision:0,requestId,intent});
  await authority.commitCanvasNode(sessionId,clientId,{previewId:plan.previewId,expectedRevision:0,requestId,intent:plan.intent});
  await authority.commit(sessionId,clientId,{requestId:randomUUID(),expectedRevision:1,action:{kind:'undo'}});
  return opened;
}

test('directory scans cannot evict the editing history, mutate a listing or mask a newer revision',async t=>{
  const root=await directory(t),writer=new LocalProjectAuthority(root);
  const {sessionId,clientId}=await populate(writer);
  const checkpoint=await writer.createCheckpoint(sessionId,clientId,{name:'保留此处',expectedRevision:2,requestId:randomUUID()});
  const active=await writer.create('另一会话');
  const store=createNodeWorkspaceHistoryStore(join(root,active.sessionId,'history'),{compactHistory:true});
  const hint=await store.read(active.projectId);
  const reader=new LocalProjectAuthority(root),catalog=createProjectCatalog(root);
  const see=async()=>(await reader.list(catalog)).find(row=>row.sessionId===sessionId);
  const first=await see(),expected=structuredClone(first);
  assert.equal(first.revision,2);assert.equal(first.canRedo,true);
  assert.equal(first.checkpoints[0].id,checkpoint.id);
  first.name='changed';first.source.kind='file';first.checkpoints[0].name='changed';
  assert.deepEqual(await see(),expected);
  assert.equal(store.reuseRead(active.projectId,hint,randomUUID()).revision,0);
  const request={requestId:randomUUID(),expectedRevision:2,action:{kind:'redo'}};
  const result=await writer.commit(sessionId,clientId,request);
  assert.equal(result.revision,3);assert.equal(result.workspace.records[0].fields.name,'章节');
  const after=await see();
  assert.equal(after.revision,3);assert.equal(after.canUndo,true);assert.equal(after.canRedo,false);
  assert.deepEqual(after.checkpoints,expected.checkpoints);
  assert.equal((await writer.commit(sessionId,clientId,request)).receipt.replayed,true);
});

test('cached rows recheck the source, session identity, complete history chain and directory membership',async t=>{
  const root=await directory(t),writer=new LocalProjectAuthority(root);
  const {sessionId}=await populate(writer),dir=join(root,sessionId);
  const generation=n=>join(dir,'history',String(n).padStart(16,'0')+'.json');
  assert.equal(JSON.parse(await readFile(generation(2),'utf8')).kind,'delta');
  const reader=new LocalProjectAuthority(root),catalog=createProjectCatalog(root);
  const see=async()=>(await reader.list(catalog))[0];
  const expected=await see();assert.equal(expected.revision,2);
  for(const path of [join(dir,'session.json'),join(dir,'source.mlproj'),generation(1),generation(2)]){
    const bytes=await readFile(path),info=await stat(path),damaged=Buffer.from(bytes);
    damaged[0]^=1;
    await writeFile(path,damaged);await utimes(path,info.atime,info.mtime);
    const row=await see();assert.equal(row.sessionId,sessionId);
    assert.ok(row.error,path);assert.equal(row.revision,undefined);
    await writeFile(path,bytes);assert.deepEqual(await see(),expected);
  }
  const saved=join(root,'saved');
  await rename(generation(0),saved);assert.ok((await see()).error);
  await rename(saved,generation(0));assert.deepEqual(await see(),expected);
  await rename(dir,join(root,'not-a-session'));assert.deepEqual(await reader.list(catalog),[]);
});

test('HTTP catalog isolates large scans, keeps bad entries separate and checks again after concurrent edits',async t=>{
  const root=await directory(t),writer=new LocalProjectAuthority(root);
  const {sessionId,clientId}=await populate(writer);
  // Additional JSON whitespace changes the I/O cost without changing the project.
  const meta=join(root,sessionId,'session.json');
  await writeFile(meta,await readFile(meta,'utf8')+' '.repeat(96*1024));
  const other=await writer.create('第二个项目');
  const invalid=join(root,other.sessionId,'source.mlproj'),original=await readFile(invalid);
  await writeFile(invalid,'broken');
  const token=randomUUID(),server=await createProjectServer({root,token});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/sessions';
  assert.equal((await fetch(url)).status,401);
  const listing=async()=>{
    const response=await fetch(url,{headers:{authorization:'Bearer '+token}});
    assert.equal(response.status,200);
    const data=await response.json();assert.equal(data.length,2);
    return new Map(data.map(item=>[item.sessionId,item]));
  };
  const first=await listing();assert.ok(first.get(other.sessionId).error);
  assert.equal(first.get(sessionId).revision,2);
  assert.deepEqual(await listing(),first);
  await writeFile(invalid,original);
  const early=listing();
  await writer.commit(sessionId,clientId,{requestId:randomUUID(),expectedRevision:2,action:{kind:'redo'}});
  const [interleaved,fresh,again]=await Promise.all([early,listing(),listing()]);
  assert.ok([2,3].includes(interleaved.get(sessionId).revision));
  assert.equal(fresh.get(sessionId).revision,3);assert.equal(fresh.get(other.sessionId).name,'第二个项目');
  assert.deepEqual(fresh,again);
});

test('a catalog opened from an inline module rechecks large resources to EOF, including equal-size substitutions',async t=>{
  const {createHash}=await import('node:crypto');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {createEmptyProject,decodeProject,encodeProject}=await import('../../dist/project-files/src/project-codec.js');
  const root=await directory(t);
  const doc=await decodeProject(await createEmptyProject('原始扫描件'));
  const input=Buffer.alloc(1024*1024+31,0x5e);
  doc.manifest.resources.push({kind:'original',path:'original/input',size:input.length,
    sha256:createHash('sha256').update(input).digest('hex')});
  doc.resources.set('original/input',input);
  const bytes=await encodeProject(doc),writer=new LocalProjectAuthority(root);
  assert.ok(bytes.length>1024*1024);
  const {sessionId}=await writer.open(bytes),path=join(root,sessionId,'source.mlproj');
  const moduleUrl=new URL('../../tools/project-catalog.mjs',import.meta.url).href;
  const script=`import {createProjectCatalog} from ${JSON.stringify(moduleUrl)};
    const [result]=await createProjectCatalog(process.argv[1]).read([process.argv[2]]);
    console.log(JSON.stringify(result.item));`;
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','--eval',script,root,sessionId]);
  const expected=JSON.parse(stdout);
  assert.equal(expected.name,'原始扫描件');
  const catalog=createProjectCatalog(root),reader=new LocalProjectAuthority(root);
  assert.deepEqual(await reader.list(catalog),[expected]);
  const changed=Buffer.from(bytes);changed[1024*1024]^=1;
  for(const corrupt of [changed,bytes.subarray(0,bytes.length-1),Buffer.concat([bytes,Buffer.of(0)])]){
    await writeFile(path,corrupt);
    assert.match((await reader.list(catalog))[0].error,/暂时无法读取/);
    await writeFile(path,bytes);
    assert.deepEqual(await reader.list(catalog),[expected]);
  }
});
