import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';

async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'mailuo-name-race-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const left=new LocalProjectAuthority(root),a=await left.create('未命名项目');
  const right=new LocalProjectAuthority(root),b=await right.connect(a.sessionId);
  return {root,left,right,a,b};
}

test('competing names have one winner and refresh the stale instance',async t=>{
  const {root,left,right,a,b}=await setup(t);
  const outcomes=await Promise.allSettled([
    left.renameProject(a.sessionId,a.clientId,{expectedName:a.name,name:'左侧名称'}),
    right.renameProject(b.sessionId,b.clientId,{expectedName:b.name,name:'右侧名称'}),
  ]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  const winner=outcomes.find(x=>x.status==='fulfilled').value.name;
  assert.match(outcomes.find(x=>x.status==='rejected').reason.message,/名称已变化/);
  assert.equal((await left.snapshot(a.sessionId,a.clientId)).name,winner);
  assert.equal((await right.snapshot(b.sessionId,b.clientId)).name,winner);
  const cold=await new LocalProjectAuthority(root).connect(a.sessionId);assert.equal(cold.name,winner);
});

test('automatic first name does not overwrite a name saved by another instance',async t=>{
  const {root,left,right,a,b}=await setup(t);
  await right.renameProject(b.sessionId,b.clientId,{expectedName:b.name,name:'手动名称'});
  const requestId=randomUUID(),intent={viewId:'default',input:{target:{kind:'initial'},position:{x:12,y:34},name:'第一个主题'}};
  const preview=await left.previewCanvasNode(a.sessionId,a.clientId,{expectedRevision:0,requestId,intent});
  await left.commitCanvasNode(a.sessionId,a.clientId,{previewId:preview.previewId,expectedRevision:0,requestId,intent:preview.intent});
  assert.equal((await left.snapshot(a.sessionId,a.clientId)).name,'手动名称');
  assert.equal((await new LocalProjectAuthority(root).connect(a.sessionId)).name,'手动名称');
});

const interrupted=`
import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
const original=fs.promises.open;
fs.promises.open=async (...args)=>{const handle=await original(...args);
  if(/session-[^/]+\\.tmp$/.test(String(args[0]))){
    const write=handle.writeFile.bind(handle);
    handle.writeFile=async data=>{await write(data.slice(0,10));process.stdout.write('READY\\n');await new Promise(()=>{});};
  }
  return handle;};syncBuiltinESMExports();
const {LocalProjectAuthority}=await import('./tools/local-project-authority.mjs');
const authority=new LocalProjectAuthority(process.argv[1]),client=await authority.connect(process.argv[2]);
setInterval(()=>{},1000);
await authority.renameProject(client.sessionId,client.clientId,{expectedName:client.name,name:'中断的名称'});
`;
test('a killed name writer releases the lock and leaves the last confirmed name intact',async t=>{
  const {root,left,a}=await setup(t);
  await left.renameProject(a.sessionId,a.clientId,{expectedName:a.name,name:'已确认名称'});
  const metadata=join(root,a.sessionId,'session.json'),before=await readFile(metadata);
  const child=spawn(process.execPath,['--input-type=module','-e',interrupted,root,a.sessionId],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);const exited=once(child,'exit');
  t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');});
  const ready=await Promise.race([once(child.stdout,'data').then(([data])=>String(data)),exited.then(()=>{throw Error(`writer exited early: ${stderr}`);})]);
  assert.match(ready,/READY/);assert.deepEqual(await readFile(metadata),before);
  const pending=left.renameProject(a.sessionId,a.clientId,{expectedName:'已确认名称',name:'恢复后名称'});
  assert.ok(child.kill('SIGKILL'));
  const [code,signal]=await exited;
  if(process.platform==='win32')assert.notEqual(code,0);
  else {assert.equal(code,null);assert.equal(signal,'SIGKILL');}
  assert.equal((await pending).name,'恢复后名称');
  assert.equal((await new LocalProjectAuthority(root).connect(a.sessionId)).name,'恢复后名称');
});

const competing=`
import {LocalProjectAuthority} from './tools/local-project-authority.mjs';
const authority=new LocalProjectAuthority(process.argv[1]),client=await authority.connect(process.argv[2]);
process.stdout.write('READY\\n');
await new Promise(resolve=>process.stdin.once('data',resolve));
try{const result=await authority.renameProject(client.sessionId,client.clientId,{expectedName:client.name,name:process.argv[3]});process.stdout.write(JSON.stringify({name:result.name})+'\\n');}
catch(error){process.stdout.write(JSON.stringify({error:error.message})+'\\n');}
`;
test('independent processes cannot both confirm a rename from the same name',async t=>{
  const {root,a}=await setup(t);
  const start=name=>{
    const child=spawn(process.execPath,['--input-type=module','-e',competing,root,a.sessionId,name],{cwd:process.cwd(),stdio:['pipe','pipe','pipe']});
    let output='',stderr='';let readyResolve;const ready=new Promise(resolve=>readyResolve=resolve);
    child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('READY\n'))readyResolve();});
    child.stderr.on('data',chunk=>stderr+=chunk);
    const done=once(child,'exit').then(([code])=>{assert.equal(code,0,stderr);return JSON.parse(output.split('\n')[1]);});
    t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');});
    return {child,ready,done};
  };
  const left=start('进程一'),right=start('进程二');
  await Promise.race([Promise.all([left.ready,right.ready]),Promise.all([left.done,right.done]).then(()=>{throw Error('writers exited before barrier');})]);
  left.child.stdin.end('go');right.child.stdin.end('go');
  const results=await Promise.all([left.done,right.done]);
  assert.equal(results.filter(item=>item.name).length,1);
  assert.match(results.find(item=>item.error).error,/名称已变化/);
  const cold=await new LocalProjectAuthority(root).connect(a.sessionId);
  assert.equal(cold.name,results.find(item=>item.name).name);
});

const noSpace=`
import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
const original=fs.promises.open;
fs.promises.open=async (...args)=>{const handle=await original(...args);
  if(/session-[^/]+\\.tmp$/.test(String(args[0]))){const write=handle.writeFile.bind(handle);
    handle.writeFile=async data=>{await write(data.slice(0,10));throw Object.assign(new Error('ENOSPC injected'),{code:'ENOSPC'});};}
  return handle;};syncBuiltinESMExports();
const {LocalProjectAuthority}=await import('./tools/local-project-authority.mjs');
const authority=new LocalProjectAuthority(process.argv[1]),client=await authority.connect(process.argv[2]);
try{await authority.renameProject(client.sessionId,client.clientId,{expectedName:client.name,name:'失败的名称'});process.exitCode=2;}
catch(error){if(error.code!=='ENOSPC')throw error;}
`;
test('a partial metadata write with ENOSPC preserves the confirmed name and permits retry',async t=>{
  const {root,left,a}=await setup(t);
  await left.renameProject(a.sessionId,a.clientId,{expectedName:a.name,name:'已确认名称'});
  const metadata=join(root,a.sessionId,'session.json'),before=await readFile(metadata);
  const child=spawn(process.execPath,['--input-type=module','-e',noSpace,root,a.sessionId],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  const [code,signal]=await once(child,'exit');assert.equal(code,0,stderr);assert.equal(signal,null);
  assert.deepEqual(await readFile(metadata),before);
  assert.equal((await left.renameProject(a.sessionId,a.clientId,{expectedName:'已确认名称',name:'重试成功'})).name,'重试成功');
  assert.equal((await new LocalProjectAuthority(root).connect(a.sessionId)).name,'重试成功');
});
