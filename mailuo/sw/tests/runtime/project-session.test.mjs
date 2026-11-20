import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodePackArchiveV2,encodePackArchiveV2} from '../../dist/package-io/src/index.js';
import {openProjectSession,restoreProjectDraft} from '../../dist/project-files/src/index.js';
import {projectFileTarget} from '../../tools/project-file-io.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const input=JSON.parse(await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const initial={...input,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},
  unknownResource:{evidence:['保留',null],nested:{keep:true}}};
const edit=structuredClone(initial);edit.records[0].fields.name='修改后的名字';
const baseline=await encodePackArchiveV2(initial),draft=await encodePackArchiveV2(edit);
const validate=async bytes=>{await decodePackArchiveV2(bytes);};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-project-session-'));
const actualTemp=await realpath(temp);assert.equal(dirname(actualTemp),tempBase);assert.ok(basename(actualTemp).startsWith('mailuo-project-session-'));
const exists=async path=>{try{await stat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
try{
  const sourcePath=join(temp,'source.zip'),newPath=join(temp,'copy.zip');await writeFile(sourcePath,baseline);
  const nodeSource=projectFileTarget(sourcePath),source={read:nodeSource.read,createNew:nodeSource.createNew};
  const session=await openProjectSession(baseline,{validate,source});
  assert.deepEqual(session.read().bytes,baseline);assert.equal(session.read().dirty,false);
  assert.equal((await session.checkSource()).status,'unchanged');
  const returned=session.read().bytes;returned[0]=0;
  assert.deepEqual(session.read().bytes,baseline,'callers cannot mutate cached bytes');
  const supplied=draft.slice();await session.setDraft(supplied,0);supplied[0]=0;
  assert.deepEqual(session.read().bytes,draft);assert.equal(session.read().dirty,true);
  assert.deepEqual(await readFile(sourcePath),Buffer.from(baseline),'editing only touches the independent cache');
  await assert.rejects(()=>session.setDraft(baseline,0),/draft revision changed/);
  await assert.rejects(()=>session.setDraft(Uint8Array.of(1,2,3),1),/archive size invalid/);
  assert.deepEqual(session.read().bytes,draft,'failed edits retain the draft');
  await assert.rejects(()=>session.save(),/conditional atomic replace unavailable/);
  assert.deepEqual(await readFile(sourcePath),Buffer.from(baseline));
  const external=structuredClone(initial);external.records[1].fields.name='外部修改';
  const externalBytes=await encodePackArchiveV2(external);await writeFile(sourcePath,externalBytes);
  assert.deepEqual(await session.checkSource(),{status:'changed',expected:hash(baseline),actual:hash(externalBytes)});
  await assert.rejects(()=>session.save(),/source file changed/);
  assert.deepEqual(session.read().bytes,draft);assert.deepEqual(await readFile(sourcePath),Buffer.from(externalBytes));

  // A serializable recovery record is for local draft storage, never a project file.
  const recovery=await session.exportDraft();
  const recoveryPath=join(temp,'local-draft.json');await writeFile(recoveryPath,JSON.stringify(recovery));
  const recoveredProcess=spawnSync(process.execPath,['--input-type=module','-e',
    `import {readFile} from 'node:fs/promises';import {decodePackArchiveV2} from './dist/package-io/src/index.js';import {restoreProjectDraft} from './dist/project-files/src/index.js';const record=JSON.parse(await readFile(process.argv[1],'utf8'));const session=await restoreProjectDraft(record,{validate:async b=>{await decodePackArchiveV2(b);}});const state=session.read();const raw=(await decodePackArchiveV2(state.bytes)).raw;process.stdout.write(JSON.stringify({dirty:state.dirty,name:raw.records[0].fields.name}));`,recoveryPath],
    {cwd:root,encoding:'utf8'});
  assert.equal(recoveredProcess.status,0,recoveredProcess.stderr);
  assert.deepEqual(JSON.parse(recoveredProcess.stdout),{dirty:true,name:'修改后的名字'});
  const recovered=await restoreProjectDraft(JSON.parse(JSON.stringify(recovery)),{validate,source});
  assert.deepEqual(recovered.read().bytes,draft);assert.equal(recovered.read().dirty,true);
  assert.equal((await recovered.checkSource()).status,'changed');
  const tampered=structuredClone(recovery);tampered.draftSha256='0'.repeat(64);
  await assert.rejects(()=>restoreProjectDraft(tampered,{validate,source}),/draft checksum mismatch/);
  const saved=await recovered.saveAs(projectFileTarget(newPath));
  assert.equal(saved.dirty,false);assert.deepEqual(await readFile(newPath),Buffer.from(draft));
  assert.deepEqual(await readFile(sourcePath),Buffer.from(externalBytes),'Save As never overwrites the original');
  assert.equal((await recovered.checkSource()).status,'unchanged');
  const reopened=spawnSync(process.execPath,['--input-type=module','-e',
    `import {readFile} from 'node:fs/promises';import {decodePackArchiveV2} from './dist/package-io/src/index.js';const p=(await decodePackArchiveV2(await readFile(process.argv[1]))).raw;process.stdout.write(JSON.stringify(p));`,newPath],
    {cwd:root,encoding:'utf8',maxBuffer:4*1024*1024});
  assert.equal(reopened.status,0,reopened.stderr);const reopenedRaw=JSON.parse(reopened.stdout);
  assert.equal(reopenedRaw.records[0].fields.name,'修改后的名字');
  for(const key of ['schema','relations','sources','views','unknownResource','exchange'])assert.deepEqual(reopenedRaw[key],initial[key],key);

  const existing=join(temp,'existing.zip');await writeFile(existing,baseline);
  await recovered.setDraft(baseline,recovered.read().revision);
  await assert.rejects(()=>recovered.saveAs(projectFileTarget(existing)),/EEXIST/);
  assert.deepEqual(await readFile(existing),Buffer.from(baseline));assert.deepEqual(recovered.read().bytes,baseline);
  assert.equal(recovered.read().dirty,true);
  const reset=recovered.discard(recovered.read().revision);
  assert.equal(reset.dirty,false);assert.deepEqual(reset.bytes,draft);
  await recovered.setDraft(baseline,reset.revision);
  const failing=join(temp,'missing-parent','failed.zip');
  await assert.rejects(()=>recovered.saveAs(projectFileTarget(failing)));
  assert.equal(await exists(failing),false);assert.deepEqual(recovered.read().bytes,baseline);

  // Terminate a real separate writer while a new copy is staged. The original
  // and the caller's draft survive; the new name is absent or fully written.
  const interrupted=join(temp,'interrupted.bin'),size=64*1024*1024;
  const child=spawn(process.execPath,['--input-type=module','-e',
    `import {projectFileTarget} from './tools/project-file-io.mjs';const data=new Uint8Array(64*1024*1024);data.fill(7);process.stdout.write('START\\n');await projectFileTarget(process.argv[1]).createNew(data);`,interrupted],
    {cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true});
  const exited=once(child,'exit');let staged=false;
  try{
    await Promise.race([once(child.stdout,'data'),exited.then(()=>{throw Error('writer exited before staging');})]);
    for(let tries=0;tries<300;tries++){
      const names=await readdir(temp);
      if(names.some(name=>name.startsWith('.interrupted.bin.')&&name.endsWith('.tmp'))||await exists(interrupted)){staged=true;break;}
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.equal(staged,true,'writer entered its real staging path');
  }finally{if(child.exitCode===null)child.kill();await exited;}
  assert.deepEqual(await readFile(sourcePath),Buffer.from(externalBytes));assert.deepEqual(recovered.read().bytes,baseline);
  if(await exists(interrupted)){
    const bytes=await readFile(interrupted);assert.equal(bytes.length,size);assert.equal(hash(bytes),hash(Buffer.alloc(size,7)));
  }

  // A storage implementation may expose a true conditional atomic replace.
  // Conflict and edits made while a save is in flight must retain the draft.
  let disk=baseline.slice(),release;
  const gate=new Promise(resolve=>{release=resolve;});
  const atomic={read:async()=>disk.slice(),createNew:async()=>{throw Error('unused');},
    replaceIfUnchanged:async(expected,bytes)=>{await gate;if(hash(disk)!==expected)return {status:'conflict',actual:hash(disk)};disk=bytes.slice();return {status:'saved'};}};
  const concurrent=await openProjectSession(baseline,{validate,source:atomic});
  await concurrent.setDraft(draft,0);
  const inFlight=concurrent.save();
  await assert.rejects(()=>concurrent.save(),/already in progress/);
  await concurrent.setDraft(baseline,1);
  release();await inFlight;
  assert.deepEqual(disk,draft);assert.deepEqual(concurrent.read().bytes,baseline);
  assert.equal(concurrent.read().dirty,true,'a later edit is still unsaved after an earlier save completes');
  assert.equal((await concurrent.checkSource()).status,'unchanged');
  const changed=await openProjectSession(baseline,{validate,source:{read:async()=>baseline.slice(),createNew:async()=>{},
    replaceIfUnchanged:async()=>({status:'conflict',actual:hash(externalBytes)})}});
  await changed.setDraft(draft,0);await assert.rejects(()=>changed.save(),/source file changed/);
  assert.deepEqual(changed.read().bytes,draft);assert.equal(changed.read().dirty,true);
  const missing=await openProjectSession(baseline,{validate,source:projectFileTarget(join(temp,'missing-source.zip'))});
  assert.deepEqual(await missing.checkSource(),{status:'changed',expected:hash(baseline),actual:null});
  await assert.rejects(()=>missing.save(),/source file changed/);

  let finishValidation;
  const validating=new Promise(resolve=>{finishValidation=resolve;});
  let delayed=false;
  const slow=await openProjectSession(baseline,{validate:async bytes=>{if(delayed&&hash(bytes)===hash(draft))await validating;await validate(bytes);}});
  delayed=true;const stale=slow.setDraft(draft,0);
  await slow.setDraft(baseline,0);finishValidation();await assert.rejects(()=>stale,/draft revision changed/);
  assert.deepEqual(slow.read().bytes,baseline);
  console.log('PASS independent cache, version conflict, non-overwriting Save As, recovery and fresh process');
}finally{await rm(actualTemp,{recursive:true,force:true});}
