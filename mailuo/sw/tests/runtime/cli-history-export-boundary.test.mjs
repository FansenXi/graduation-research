import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdtemp,mkdir,readFile,rm,rmdir,stat,symlink,unlink,writeFile} from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const sw=fileURLToPath(new URL('../..',import.meta.url)),cli=join(sw,'tools/workspace-edit.mjs');
const fixture=await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8');
function run(args,ok=true){const result=spawnSync(process.execPath,[cli,...args],{cwd:sw,encoding:'utf8',timeout:8000,maxBuffer:30e6});assert.equal(result.error,undefined,`command timeout: ${result.error}`);assert.equal(result.status===0,ok,result.stderr);return result}
const exists=async path=>{try{await access(path);return true}catch{return false}};
async function withStore(fn){
  const root=await mkdtemp(join(tmpdir(),'mailuo-export-boundary-test-'));
  try{const store=join(root,'store'),input=join(root,'input.json');await writeFile(input,fixture);run(['store','init','--store',store,'--workspace',input]);await fn({root,store,input})}
  finally{if(!resolve(root).startsWith(resolve(tmpdir())+sep)||!root.split(sep).at(-1).startsWith('mailuo-export-boundary-test-'))throw Error('unsafe test cleanup');await rm(root,{recursive:true,force:true})}
}

test('exports refuse only the active store root reserved generation names, including its directory alias',async()=>withStore(async({root,store})=>{
  const alias=join(root,'alias');await symlink(store,alias,process.platform==='win32'?'junction':'dir');
  const w=JSON.parse(fixture),record=structuredClone(w.records.find(item=>item.id==='a')),operation=join(root,'edit.json');record.fields.name='待恢复';
  await writeFile(operation,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:record}]));
  run(['store','apply','--store',store,'--expect-revision','0','--request-id','edit','--operations',operation]);
  run(['store','undo','--store',store,'--expect-revision','1','--request-id','undo']);
  const before=run(['store','show','--store',store]).stdout;
  assert.equal(JSON.parse(before).future.length,1);assert.equal(JSON.parse(before).receipts.length,2);
  const suffixes=['.json',...(process.platform==='win32'?['.JSON','.json.','.json ']:[])];
  for(const suffix of suffixes){
    const name='0000000000000003'+suffix,canonical=await stat(join(store,'0000000000000000.json'),{bigint:true});
    let equivalent=false;try{const candidate=await stat(join(store,'0000000000000000'+suffix),{bigint:true});equivalent=candidate.dev===canonical.dev&&candidate.ino===canonical.ino}catch(error){if(error.code!=='ENOENT')throw error}
    if(!equivalent){
      const output=join(store,name);run(['store','export','--store',store,'--output',output]);assert.equal(JSON.parse(await readFile(output,'utf8')).formatVersion,'0.5.3');continue;
    }
    for(const directory of [store,alias]){
      const output=join(directory,name),result=run(['store','export','--store',store,'--output',output],false);
      assert.match(result.stderr,/reserved|generation/i);assert.equal(await exists(output),false);
    }
  }
  assert.equal(run(['store','show','--store',store]).stdout,before);
  const ordinary=join(store,'project.json'),child=join(store,'exports'),inside=join(child,'0000000000000001.json'),outside=join(root,'0000000000000001.json');await mkdir(child);
  for(const output of [ordinary,inside,outside,join(store,'000000000000001.json'),join(store,'00000000000000001.json')]){
    run(['store','export','--store',store,'--output',output]);assert.equal(JSON.parse(await readFile(output,'utf8')).formatVersion,'0.5.3');
  }
  run(['store','export','--store',store,'--output',ordinary],false);
  assert.equal(run(['store','show','--store',store]).stdout,before);
  run(['store','redo','--store',store,'--expect-revision','2','--request-id','redo']);
  assert.equal(JSON.parse(run(['store','show','--store',store]).stdout).workspace.records.find(item=>item.id==='a').fields.name,'待恢复');
}));

test('existing case-equivalent reserved files are reported promptly and retained',async()=>withStore(async({store})=>{
  const blocker=join(store,process.platform==='win32'?'0000000000000001.JSON':'0000000000000001.json');
  const original='valuable data that is not a generation';await writeFile(blocker,original);
  run(['store','show','--store',store],false);assert.equal(await readFile(blocker,'utf8'),original);
  const operation=join(store,'external-edit.json');const w=JSON.parse(fixture),record=structuredClone(w.records.find(item=>item.id==='a'));record.fields.name='must not publish';
  await writeFile(operation,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:record}]));
  run(['store','apply','--store',store,'--expect-revision','0','--request-id','blocked','--operations',operation],false);
  assert.equal(await readFile(blocker,'utf8'),original);
}));

test('an alias retargeted after validation cannot redirect an export into the store',{timeout:30000},async()=>withStore(async({root,store})=>{
  const outside=join(root,'outside'),alias=join(root,'switchable'),preload=join(root,'pause.cjs'),signal=join(root,'link-ready'),release=join(root,'release');
  await mkdir(outside);await symlink(outside,alias,process.platform==='win32'?'junction':'dir');
  await writeFile(preload,`const f=require('node:fs'),p=require('node:fs/promises'),m=require('node:module');const old=p.link;p.link=async(...args)=>{f.writeFileSync(process.env.MAILUO_TEST_SIGNAL,'ready');while(!f.existsSync(process.env.MAILUO_TEST_RELEASE))await new Promise(r=>setTimeout(r,10));return old(...args)};m.syncBuiltinESMExports();`);
  const filename='0000000000000001.json',child=spawn(process.execPath,['-r',preload,cli,'store','export','--store',store,'--output',join(alias,filename)],{cwd:sw,env:{...process.env,MAILUO_TEST_SIGNAL:signal,MAILUO_TEST_RELEASE:release}});
  let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);const ended=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve)});
  try{
    let count=0;while(!await exists(signal)&&count++<500)await new Promise(resolve=>setTimeout(resolve,10));assert.equal(await exists(signal),true,'export reached the pending link');
    if(process.platform==='win32')await rmdir(alias);else await unlink(alias);
    await symlink(store,alias,process.platform==='win32'?'junction':'dir');await writeFile(release,'continue');
    assert.equal(await ended,0,stderr);assert.equal(JSON.parse(stdout).output,join(outside,filename));assert.equal(await exists(join(outside,filename)),true);assert.equal(await exists(join(store,filename)),false);
    assert.equal(JSON.parse(run(['store','show','--store',store]).stdout).revision,0);
  }finally{if(child.exitCode===null)child.kill()}
}));

test('an unexplained exclusive-link collision fails quickly without retrying forever',async()=>withStore(async({root,store})=>{
  const fault=join(root,'collision.cjs'),operation=join(root,'edit.json'),w=JSON.parse(fixture),record=structuredClone(w.records.find(item=>item.id==='a'));
  record.fields.name='不得发布';await writeFile(operation,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:record}]));
  await writeFile(fault,`const p=require('node:fs/promises'),m=require('node:module');p.link=async()=>{const e=Error('injected EEXIST');e.code='EEXIST';throw e};m.syncBuiltinESMExports();`);
  const before=run(['store','show','--store',store]).stdout;
  for(const args of [
    ['store','apply','--store',store,'--expect-revision','0','--request-id','edit','--operations',operation],
    ['store','checkpoint','--store',store,'--expect-revision','0','--request-id','checkpoint','--name','测试快照'],
  ]){
    const result=spawnSync(process.execPath,['-r',fault,cli,...args],{cwd:sw,encoding:'utf8',timeout:8000});
    assert.equal(result.error,undefined,`command timeout: ${result.error}`);assert.notEqual(result.status,0);assert.match(result.stderr,/reserved history generation name collision/);
  }
  assert.equal(run(['store','show','--store',store]).stdout,before);
}));
