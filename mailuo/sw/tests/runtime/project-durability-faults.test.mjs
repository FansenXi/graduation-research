import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {encodeProject,decodeProject,replaceProjectWorkspace,createEmptyProject} from '../../dist/project-files/src/index.js';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';

// Fault the real filesystem adapter in a separate process, after a prefix of
// the candidate has been written, or when it asks the OS to sync that file.
const worker=`
import fs from 'node:fs';
import {basename,dirname} from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
const original=fs.promises.open;
fs.promises.open=async (...args)=>{
  const h=await original(...args);
  if(basename(dirname(String(args[0])))==='history' && basename(String(args[0])).startsWith('.0000000000000003.json.') && args[1]==='wx'){
    const write=h.writeFile.bind(h),sync=h.sync.bind(h);
    h.writeFile=async (data,...rest)=>{
      if(process.env.FAULT==='sync')return write(data,...rest);
      const prefix=typeof data==='string'?data.slice(0,Math.max(1,Math.floor(data.length/2))):data.subarray(0,Math.max(1,Math.floor(data.length/2)));
      await write(prefix,...rest);
      if(process.env.FAULT==='kill'){
        setInterval(()=>{},1000);
        process.stdout.write('PARTIAL');
        await new Promise(()=>{});
      }
      throw Object.assign(new Error('simulated no space during write'),{code:'ENOSPC'});
    };
    h.sync=async ()=>{if(process.env.FAULT==='sync')throw Object.assign(new Error('simulated no space during sync'),{code:'ENOSPC'});return sync();};
  }
  return h;
};
syncBuiltinESMExports();
const {LocalProjectAuthority}=await import('./tools/local-project-authority.mjs');
const authority=new LocalProjectAuthority(process.argv[1]);
const client=await authority.connect(process.argv[2]);
try { await authority.commit(client.sessionId,client.clientId,JSON.parse(process.argv[3])); process.exitCode=2; }
catch(error){process.stderr.write(error.stack+'\\n');if(!error.message.includes('simulated no space'))process.exitCode=3;}
`;
function runWorker(root,sessionId,request,fault){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',worker,root,sessionId,JSON.stringify(request)],
      {cwd:process.cwd(),env:{...process.env,FAULT:fault},stdio:['ignore','pipe','pipe']});
    let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
    let marker='';
    child.stdout.on('data',chunk=>{
      marker+=chunk;
      if(fault==='kill'&&marker==='PARTIAL')child.kill('SIGKILL');
    });
    child.on('error',reject);child.on('exit',(code,signal)=>resolve({code,signal,stderr,marker,killed:child.killed}));
  });
}
function edit(record,revision,name){return {expectedRevision:revision,requestId:randomUUID(),action:{kind:'edit',operations:[
  {type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:{...record.fields,name}}},
]}};}

test('confirmed history and checkpoint survive partial writes, ENOSPC and a killed writer',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-durability-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  input.formatVersion='0.5.2';input.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(input);
  const empty=await decodeProject(await createEmptyProject('持久化测试'));
  // Use the same project and workspace identity for an actual project opening.
  empty.manifest.projectId=workspace.id;
  const bytes=await encodeProject(await replaceProjectWorkspace(empty,new TextEncoder().encode(JSON.stringify(workspace))));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(bytes);
  const first=await authority.commit(opened.sessionId,opened.clientId,edit(opened.workspace.records[0],0,'已确认'));
  assert.equal(first.revision,1);
  const checkpoint=await authority.createCheckpoint(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),name:'已确认快照'});
  const pending=edit(first.workspace.records[0],1,'下一次写入');
  const history=join(root,opened.sessionId,'history');
  const before=new Map(await Promise.all((await readdir(history)).map(async name=>[name,await readFile(join(history,name))])));
  for(const fault of ['write','sync','kill']){
    const result=await runWorker(root,opened.sessionId,pending,fault);
    if(fault==='kill'){
      assert.equal(result.marker,'PARTIAL',result.stderr);
      assert.ok(result.killed);
      if(process.platform==='win32')assert.notEqual(result.code,0);
      else assert.equal(result.signal,'SIGKILL',result.stderr);
    }
    else {assert.equal(result.code,0,result.stderr);assert.match(result.stderr,/simulated no space/);}
    for(const [name,content] of before)assert.deepEqual(await readFile(join(history,name)),content);
    assert.ok(!(await readdir(history)).includes('0000000000000003.json'));
    const fresh=new LocalProjectAuthority(root),client=await fresh.connect(opened.sessionId);
    assert.equal(client.revision,1);assert.deepEqual(client.workspace,first.workspace);
    const restored=await fresh.restoreCheckpoint(opened.sessionId,client.clientId,{id:checkpoint.id,expectedRevision:1});
    assert.deepEqual(restored.workspace,first.workspace);
  }
  const fresh=new LocalProjectAuthority(root),client=await fresh.connect(opened.sessionId);
  const retried=await fresh.commit(opened.sessionId,client.clientId,pending);
  assert.equal(retried.revision,2);assert.equal(retried.workspace.records[0].fields.name,'下一次写入');
  const restarted=new LocalProjectAuthority(root),final=await restarted.connect(opened.sessionId);
  assert.deepEqual(final.workspace,retried.workspace);
  assert.equal((await restarted.commit(final.sessionId,final.clientId,pending)).receipt.replayed,true);
});
