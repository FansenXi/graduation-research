import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,access,rm} from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const sw=fileURLToPath(new URL('../..',import.meta.url)),cli=join(sw,'tools/workspace-edit.mjs');
const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const exists=async path=>{try{await access(path);return true}catch{return false}};
function sync(args,ok=true){const r=spawnSync(process.execPath,[cli,...args],{cwd:sw,encoding:'utf8',maxBuffer:30e6});assert.equal(r.status===0,ok,r.stderr);return r.stdout?JSON.parse(r.stdout):null}
test('show reads one immutable generation while an independent process edits and creates a checkpoint',{timeout:60000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-cli-history-test-'));
  let child;
  try{
    const dir=join(root,'store'),input=join(root,'input.json'),operations=join(root,'ops.json'),preload=join(root,'pause.cjs'),signal=join(root,'read'),release=join(root,'release');
    await writeFile(input,JSON.stringify(workspace));
    const record=structuredClone(workspace.records.find(item=>item.id==='a'));record.fields.name='并发修改';
    await writeFile(operations,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:record}]));
    await writeFile(preload,`const f=require('node:fs'),p=require('node:fs/promises'),m=require('node:module');const old=p.readFile;let paused=false;p.readFile=async(...args)=>{const bytes=await old(...args);if(!paused&&/\\d{16}\\.json$/.test(String(args[0]))){paused=true;f.writeFileSync(process.env.MAILUO_TEST_SIGNAL,'read');while(!f.existsSync(process.env.MAILUO_TEST_RELEASE))await new Promise(r=>setTimeout(r,10));}return bytes};m.syncBuiltinESMExports();`);
    const loc=['--store',dir];sync(['store','init',...loc,'--workspace',input]);
    child=spawn(process.execPath,['-r',preload,cli,'store','show',...loc],{cwd:sw,env:{...process.env,MAILUO_TEST_SIGNAL:signal,MAILUO_TEST_RELEASE:release}});
    let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
    const exit=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve)});
    let tries=0;while(!await exists(signal)&&tries++<500)await sleep(10);assert.equal(await exists(signal),true,'reader reached generation bytes');
    sync(['store','apply',...loc,'--expect-revision','0','--request-id','change','--operations',operations]);
    sync(['store','checkpoint',...loc,'--expect-revision','1','--request-id','checkpoint','--name','  快照  ']);
    await writeFile(release,'continue');assert.equal(await exit,0,stderr);
    const old=JSON.parse(stdout),now=sync(['store','show',...loc]);
    assert.equal(old.revision,0);assert.deepEqual(old.workspace,workspace);assert.deepEqual(old.past,[]);assert.deepEqual(old.future,[]);assert.deepEqual(old.checkpoints,[]);
    assert.equal(now.revision,1);assert.equal(now.workspace.records.find(item=>item.id==='a').fields.name,'并发修改');assert.equal(now.checkpoints[0].name,'  快照  ');
  }finally{
    if(child&&child.exitCode===null)child.kill();
    if(!resolve(root).startsWith(resolve(tmpdir())+sep)||!root.split(sep).at(-1).startsWith('mailuo-cli-history-test-'))throw Error('unsafe test cleanup');
    await rm(root,{recursive:true,force:true});
  }
});

test('no-op preserves an existing redo branch and committed receipts',{timeout:60000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-cli-history-test-'));
  try{
    const dir=join(root,'store'),input=join(root,'input.json'),rename=join(root,'rename.json'),noop=join(root,'noop.json'),loc=['--store',dir];
    await writeFile(input,JSON.stringify(workspace));
    const record=structuredClone(workspace.records.find(item=>item.id==='a'));record.fields.name='待撤销';
    await writeFile(rename,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:record}]));
    await writeFile(noop,JSON.stringify([{type:'view.edit',viewId:'view:qa',operations:[{type:'node-displays.position',layerId:'layer:first',items:[{id:'node:a:first',position:{x:0,y:0}}]}]}]));
    sync(['store','init',...loc,'--workspace',input]);
    sync(['store','apply',...loc,'--expect-revision','0','--request-id','rename','--operations',rename]);
    sync(['store','undo',...loc,'--expect-revision','1','--request-id','undo']);
    const before=sync(['store','show',...loc]);assert.equal(before.future.length,1);
    const noChange=sync(['store','apply',...loc,'--expect-revision','2','--request-id','noop','--operations',noop]);
    assert.equal(noChange.noChange,true);assert.equal(noChange.revision,2);assert.deepEqual(sync(['store','show',...loc]),before);
    sync(['store','apply',...loc,'--expect-revision','2','--request-id','rename','--operations',noop],false);
    assert.deepEqual(sync(['store','show',...loc]),before);
    sync(['store','redo',...loc,'--expect-revision','2','--request-id','redo']);
    const afterRedo=sync(['store','show',...loc]);assert.equal(afterRedo.workspace.records.find(item=>item.id==='a').fields.name,'待撤销');
    const replay=sync(['store','apply',...loc,'--expect-revision','0','--request-id','rename','--operations',rename]);
    assert.equal(replay.replayed,true);assert.equal(replay.committedRevision,1);assert.deepEqual(sync(['store','show',...loc]),afterRedo);
    const fault=join(root,'fault.cjs'),retry=join(root,'retry.json'),edited=structuredClone(afterRedo.workspace.records.find(item=>item.id==='a'));
    edited.fields.name='故障后';await writeFile(retry,JSON.stringify([{type:'record.upsert',expectedRevision:edited.revision,value:edited}]));
    await writeFile(fault,`const p=require('node:fs/promises'),m=require('node:module');p.link=async()=>{const e=Error('injected publish failure');e.code='EACCES';throw e};m.syncBuiltinESMExports();`);
    const failed=spawnSync(process.execPath,['-r',fault,cli,'store','apply',...loc,'--expect-revision','3','--request-id','fault','--operations',retry],{cwd:sw,encoding:'utf8'});
    assert.notEqual(failed.status,0);assert.match(failed.stderr,/injected publish failure/);assert.deepEqual(sync(['store','show',...loc]),afterRedo);
    sync(['store','apply',...loc,'--expect-revision','3','--request-id','fault','--operations',retry]);
    assert.equal(sync(['store','show',...loc]).workspace.records.find(item=>item.id==='a').fields.name,'故障后');
  }finally{
    if(!resolve(root).startsWith(resolve(tmpdir())+sep)||!root.split(sep).at(-1).startsWith('mailuo-cli-history-test-'))throw Error('unsafe test cleanup');
    await rm(root,{recursive:true,force:true});
  }
});

test('standalone preview and one-shot export keep their current-format behavior and protect existing data',{timeout:60000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-cli-history-test-'));
  try{
    const input=join(root,'input.json'),ops=join(root,'ops.json'),output=join(root,'output.json'),legacy=join(root,'existing-store');
    await writeFile(input,JSON.stringify(workspace));const record=structuredClone(workspace.records.find(item=>item.id==='a'));record.fields.name='一次导出';
    await writeFile(ops,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:record}]));
    const preview=sync(['preview','--workspace',input,'--operations',ops]);assert.equal(preview.ok,true);assert.equal(await exists(output),false);
    const fault=join(root,'fault.cjs');await writeFile(fault,`const p=require('node:fs/promises'),m=require('node:module');p.link=async()=>{throw Error('injected export failure')};m.syncBuiltinESMExports();`);
    const failed=spawnSync(process.execPath,['-r',fault,cli,'apply','--workspace',input,'--operations',ops,'--output',output],{cwd:sw,encoding:'utf8'});
    assert.notEqual(failed.status,0);assert.match(failed.stderr,/injected export failure/);assert.equal(await exists(output),false);
    const result=sync(['apply','--workspace',input,'--operations',ops,'--output',output]);assert.equal(result.historyPersistedInOutput,false);
    const bytes=await readFile(output,'utf8');assert.equal(JSON.parse(bytes).records.find(item=>item.id==='a').fields.name,'一次导出');
    sync(['apply','--workspace',input,'--operations',ops,'--output',output],false);assert.equal(await readFile(output,'utf8'),bytes);
    await mkdir(legacy);const old=join(legacy,'0000000000000000.json');await writeFile(old,'{"format":"old-generation","valuable":"preserve"}');
    sync(['store','show','--store',legacy],false);sync(['store','init','--store',legacy,'--workspace',input],false);
    assert.equal(await readFile(old,'utf8'),'{"format":"old-generation","valuable":"preserve"}');
  }finally{
    if(!resolve(root).startsWith(resolve(tmpdir())+sep)||!root.split(sep).at(-1).startsWith('mailuo-cli-history-test-'))throw Error('unsafe test cleanup');
    await rm(root,{recursive:true,force:true});
  }
});

test('separate CLI processes preserve adjacent history and checkpoint identity through restore and retry',{timeout:60000},async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-cli-history-test-'));
  try{
    const dir=join(root,'store'),other=join(root,'other'),input=join(root,'input.json'),aPath=join(root,'a.json'),bPath=join(root,'b.json'),loc=['--store',dir];
    await writeFile(input,JSON.stringify(workspace));const a=structuredClone(workspace.records.find(r=>r.id==='a')),b=structuredClone(workspace.records.find(r=>r.id==='b'));a.fields.name='第一项';b.fields.name='第二项';
    await writeFile(aPath,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:a}]));await writeFile(bPath,JSON.stringify([{type:'record.upsert',expectedRevision:0,value:b}]));
    sync(['store','init',...loc,'--workspace',input]);sync(['store','apply',...loc,'--expect-revision','0','--request-id','edit-a','--operations',aPath]);
    const cp=sync(['store','checkpoint',...loc,'--expect-revision','1','--request-id','checkpoint-a','--name','阶段一']).checkpoint;
    sync(['store','apply',...loc,'--expect-revision','1','--request-id','edit-b','--operations',bPath]);const afterB=sync(['store','show',...loc]);
    sync(['store','undo',...loc,'--expect-revision','2','--request-id','undo-b']);const undone=sync(['store','show',...loc]);assert.equal(undone.future.length,1);assert.equal(undone.workspace.records.find(r=>r.id==='b').fields.name,workspace.records.find(r=>r.id==='b').fields.name);
    sync(['store','redo',...loc,'--expect-revision','3','--request-id','redo-b']);assert.deepEqual(sync(['store','show',...loc]).workspace,afterB.workspace);
    sync(['store','init','--store',other,'--workspace',input]);const otherBefore=sync(['store','show','--store',other]);sync(['store','preview-restore','--store',other,'--expect-revision','0','--checkpoint-id',cp.id],false);assert.deepEqual(sync(['store','show','--store',other]),otherBefore);
    const restore=['store','restore',...loc,'--expect-revision','4','--request-id','restore-a','--checkpoint-id',cp.id];sync(restore);const restored=sync(['store','show',...loc]);assert.equal(restored.workspace.records.find(r=>r.id==='a').fields.name,'第一项');assert.equal(restored.workspace.records.find(r=>r.id==='b').fields.name,workspace.records.find(r=>r.id==='b').fields.name);
    sync(['store','undo',...loc,'--expect-revision','5','--request-id','undo-restore']);assert.deepEqual(sync(['store','show',...loc]).workspace,afterB.workspace);
    sync(['store','redo',...loc,'--expect-revision','6','--request-id','redo-restore']);const final=sync(['store','show',...loc]);assert.deepEqual(final.workspace,restored.workspace);
    const replay=sync(restore);assert.equal(replay.replayed,true);assert.equal(replay.committedRevision,5);assert.deepEqual(sync(['store','show',...loc]),final);
  }finally{if(!resolve(root).startsWith(resolve(tmpdir())+sep)||!root.split(sep).at(-1).startsWith('mailuo-cli-history-test-'))throw Error('unsafe test cleanup');await rm(root,{recursive:true,force:true});}
});
