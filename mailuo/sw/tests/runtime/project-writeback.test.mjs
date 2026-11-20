import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {convertWorkspaceToProject,decodeProject,encodeProject,replaceProjectWorkspace,openProjectSession} from '../../dist/project-files/src/index.js';
import {projectFileTarget} from '../../tools/project-file-io.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const legacy=await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'));
const original=await convertWorkspaceToProject(legacy,{name:'写回测试',sourceName:'input.json'});
const opened=await decodeProject(original),updated=structuredClone(opened.workspace);
updated.records[0].fields.name='保存后的名称';
const draft=await encodeProject(await replaceProjectWorkspace(opened,new TextEncoder().encode(JSON.stringify(updated))));
const validate=async bytes=>{await decodeProject(bytes);};
const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-writeback-'));
const actualTemp=await realpath(temp);assert.equal(dirname(actualTemp),tempBase);assert.ok(basename(actualTemp).startsWith('mailuo-writeback-'));
const exists=async path=>{try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
try{
  const path=join(temp,'project.mlproj');await writeFile(path,original);
  const session=await openProjectSession(original,{validate,source:projectFileTarget(path)});
  await session.setDraft(draft,0);
  const saved=await session.save();
  assert.equal(saved.capability,'optimistic-check');assert.equal(saved.dirty,false);
  assert.equal(typeof saved.backup,'string');assert.deepEqual(await readFile(saved.backup),Buffer.from(original));
  assert.deepEqual(await readFile(path),Buffer.from(draft));
  const fresh=spawnSync(process.execPath,['--input-type=module','-e',
    `import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(p.workspace.records[0].fields.name);`,path],{cwd:root,encoding:'utf8'});
  assert.equal(fresh.status,0,fresh.stderr);assert.equal(fresh.stdout,'保存后的名称');

  await session.setDraft(original,session.read().revision);
  const external=structuredClone(updated);external.records[1].fields.name='外部程序修改';
  const externalBytes=await encodeProject(await replaceProjectWorkspace(opened,new TextEncoder().encode(JSON.stringify(external))));
  await writeFile(path,externalBytes);
  await assert.rejects(()=>session.save(),/source file changed/);
  assert.deepEqual(await readFile(path),Buffer.from(externalBytes));assert.deepEqual(session.read().bytes,original);
  assert.equal(session.read().dirty,true);assert.deepEqual(await readFile(saved.backup),Buffer.from(original));

  // Change the real file immediately after the session's initial read. The
  // adapter must recheck before it creates a backup or replaces the path.
  const conflictPath=join(temp,'conflict.mlproj');await writeFile(conflictPath,original);
  const target=projectFileTarget(conflictPath),interfering={...target,replaceWithChecks:async(expected,bytes)=>{
    await writeFile(conflictPath,externalBytes);return target.replaceWithChecks(expected,bytes);
  }};
  const conflict=await openProjectSession(original,{validate,source:interfering});await conflict.setDraft(draft,0);
  await assert.rejects(()=>conflict.save(),/source file changed/);
  assert.deepEqual(await readFile(conflictPath),Buffer.from(externalBytes));assert.deepEqual(conflict.read().bytes,draft);

  // Interrupt a real Node writer during temporary staging. It may have
  // completed before the kill; in either case source is complete and an
  // original backup exists before a changed source can be published.
  const crashPath=join(temp,'crash.mlproj'),candidate=join(temp,'candidate.mlproj');
  await writeFile(crashPath,original);await writeFile(candidate,draft);
  const child=spawn(process.execPath,['--input-type=module','-e',
    `import {readFile} from 'node:fs/promises';import {decodeProject,openProjectSession} from './dist/project-files/src/index.js';import {projectFileTarget} from './tools/project-file-io.mjs';const source=await readFile(process.argv[1]),draft=await readFile(process.argv[2]);const s=await openProjectSession(source,{validate:async b=>{await decodeProject(b);},source:projectFileTarget(process.argv[1])});await s.setDraft(draft,0);process.stdout.write('START\\n');await s.save();`,crashPath,candidate],
    {cwd:root,stdio:['ignore','pipe','pipe'],windowsHide:true});
  const exited=once(child,'exit');let started=false;
  try{
    await Promise.race([once(child.stdout,'data'),exited.then(()=>{throw Error('writer exited before starting');})]);
    for(let i=0;i<300;i++){
      const names=await readdir(temp);
      if(names.some(name=>name.startsWith('.crash.mlproj.')&&name.endsWith('.tmp'))||!Buffer.from(await readFile(crashPath)).equals(Buffer.from(original))){started=true;break;}
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    assert.equal(started,true,'real writer reached staging or completed');
  }finally{if(child.exitCode===null)child.kill();await exited;}
  const after=await readFile(crashPath);
  assert.ok(after.equals(Buffer.from(original))||after.equals(Buffer.from(draft)));
  if(after.equals(Buffer.from(draft))){
    const backup=(await readdir(temp)).find(name=>name.startsWith('crash.mlproj.backup-'));
    assert.ok(backup);assert.deepEqual(await readFile(join(temp,backup)),Buffer.from(original));
  }
  assert.deepEqual(await readFile(candidate),Buffer.from(draft));
  console.log('PASS .mlproj optimistic writeback, retained backup, external conflict, interruption and fresh process');
}finally{await rm(actualTemp,{recursive:true,force:true});}
