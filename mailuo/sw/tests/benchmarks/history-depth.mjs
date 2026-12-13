// From a built sw checkout: node tests/benchmarks/history-depth.mjs [32] > history.json
// One Node process per phase. Reconnect by session ID to avoid process-wide
// history caches. No timing includes validation, forced GC or directory scans.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const count=Number(process.argv[2]??32);
assert(Number.isSafeInteger(count)&&count>0);
const source='../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj';
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=value=>hash(JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
  ?Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v));
const cpu=()=>{const {user,system}=process.cpuUsage();return (user+system)/1000;};
async function heap(){
  // Let promises and weak references from the last operation leave scope.
  await yieldTurn();global.gc();await yieldTurn();global.gc();
  const {heapUsed,external,arrayBuffers}=process.memoryUsage();
  return {heapUsed,external,arrayBuffers};
}

// Measure logical bytes of new or replaced files, not device block writes.
// The store's file names, generation encoding and number of files may change.
function inventory(directory){
  let previous=new Map();
  return async()=>{
    const files=new Map(),changed={};
    let bytes=0,writtenBytes=0;
    for(const path of (await readdir(directory,{recursive:true})).sort()){
      const info=await stat(join(directory,path),{bigint:true});
      if(!info.isFile())continue;
      const size=Number(info.size),identity=[info.ino,info.mtimeNs,info.size].join(':');
      files.set(path,identity);bytes+=size;
      if(previous.get(path)!==identity){changed[path]=size;writtenBytes+=size;}
    }
    previous=files;
    return {bytes,writtenBytes,changed,files:files.size};
  };
}

async function runPhase(phase,root,id){
  const {LocalProjectAuthority}=await import(pathToFileURL(resolve('tools/local-project-authority.mjs')));
  const {decodeProject}=await import(pathToFileURL(resolve('dist/project-files/src/index.js')));
  const bytes=await readFile(source),authority=new LocalProjectAuthority(root);
  const start=performance.now(),c0=cpu();
  let opened=id?await authority.connect(id):await authority.open(bytes);
  const startup={elapsedMs:performance.now()-start,cpuMs:cpu()-c0};
  const {sessionId,clientId}=opened;
  const readFiles=inventory(join(root,sessionId,'history'));
  const input=await decodeProject(bytes),original=input.workspace;
  const target=original.records.find(r=>r.id==='guide:light');
  const width=target.fields.name.length;
  const pad=i=>String(i).padStart(width,'0');
  const name=i=>i===0?target.fields.name:pad(i).replace(/\d/g,d=>'〇一二三四五六七八九'[d]);
  assert.equal(Buffer.byteLength(name(count)),Buffer.byteLength(name(0)));
  const depth=i=>phase==='undo'?count-i:i;
  const firstRevision={edit:0,undo:count,redo:count*2}[phase];
  const verify=(workspace,n)=>{
    const expected=n?{...original,records:original.records.map(r=>r.id!==target.id?r:
      {...r,revision:(r.revision??0)+n,fields:{...r.fields,name:name(n)}})}:original;
    assert.deepEqual(workspace,expected);
    return digest(workspace);
  };
  function check(result,i){
    const n=depth(i);
    assert.equal(result.revision,firstRevision+i);
    assert.equal(result.canUndo,n>0);
    assert.equal(result.canRedo,phase!=='edit'&&n<count);
    return verify(result.workspace,n);
  }
  startup.workspaceHash=check(opened,0);
  opened=null;
  startup.history=await readFiles();
  startup.memory=await heap();

  async function measure(i){
    const expectedRevision=firstRevision+i-1,requestId=phase+'-'+pad(i);
    const request={expectedRevision,requestId};
    let result,preview;
    const t0=performance.now(),before=cpu();
    if(phase==='edit'){
      const intent={groupId:'focus-'+pad(i),edits:[{kind:'record',id:target.id,typeId:target.typeId,
        field:'name',op:'set',value:name(i)}]};
      const plan=await authority.previewFieldIntent(sessionId,clientId,{...request,intent});
      preview={cpuMs:cpu()-before,elapsedMs:performance.now()-t0};
      result=await authority.commitFieldIntent(sessionId,clientId,{...request,previewId:plan.previewId,intent:plan.intent});
    }else result=await authority.commit(sessionId,clientId,{...request,action:{kind:phase}});
    const cpuMs=cpu()-before,elapsedMs=performance.now()-t0;
    assert.equal(result.status,'committed');
    const workspaceHash=check(result,i);
    return {i,depth:depth(i),revision:result.revision,cpuMs,elapsedMs,preview,workspaceHash};
  }

  let writtenBytes=0;
  const samples=[];
  for(let i=1;i<=count;i++){
    const sample=await measure(i);
    sample.memory=await heap();
    sample.history=await readFiles();
    writtenBytes+=sample.history.writtenBytes;
    samples.push(sample);
    if(i===1||i%4===0||i===count)console.error(phase,i,Math.round(sample.cpuMs),Math.round(sample.elapsedMs),sample.history.writtenBytes);
  }
  const output=await authority.export(sessionId,clientId,firstRevision+count);
  const project=await decodeProject(output.bytes);
  assert.equal(project.manifest.projectId,input.manifest.projectId);
  const workspaceHash=verify(project.workspace,depth(count));
  assert.deepEqual(await readFile(source),bytes);
  return {sessionId,input:hash(bytes),records:original.records.length,relations:original.relations.length,
    startup,samples,writtenBytes,output:{name:name(depth(count)),workspaceHash,bytes:output.bytes.length}};
}

async function main(){
  const root=await mkdtemp(join(tmpdir(),'mailuo-history-depth-'));
  async function run(phase,id=''){
    execFileSync(process.execPath,['--expose-gc',process.argv[1],String(count),phase,root,id],{stdio:'inherit'});
    return JSON.parse(await readFile(join(root,phase+'.json'),'utf8'));
  }
  try{
    const edit=await run('edit'),undo=await run('undo',edit.sessionId),redo=await run('redo',edit.sessionId);
    for(const phase of [undo,redo])assert.equal(phase.input,edit.input);
    assert.equal(undo.output.workspaceHash,edit.startup.workspaceHash);
    assert.equal(redo.output.workspaceHash,edit.output.workspaceHash);
    const writtenBytes=edit.startup.history.bytes+edit.writtenBytes+undo.writtenBytes+redo.writtenBytes;
    console.log(JSON.stringify({version:process.version,count,edit,undo,redo,writtenBytes}));
  }finally{await rm(root,{recursive:true,force:true});}
}

if(process.argv[3]){
  const [phase,root,id]=process.argv.slice(3);
  assert(['edit','undo','redo'].includes(phase));
  await writeFile(join(root,phase+'.json'),JSON.stringify(await runPhase(phase,root,id)),{flag:'wx'});
}
else await main();
