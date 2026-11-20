import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';

// Deterministic interference at the final check/rename gap. The injected write
// touches only a new synthetic file; no product source is edited.
const candidate=process.env.MAILUO_CANDIDATE_SW;
if(!candidate)throw Error('MAILUO_CANDIDATE_SW is required');
const out=resolve(process.env.MAILUO_QA_EVIDENCE||'../../../docs/acceptance/independent-project-file-pr94/race');
await fs.promises.mkdir(out,{recursive:true});
const qaRoot=resolve(dirname(fileURLToPath(import.meta.url)),'../../../');
const fixture=await fs.promises.readFile(join(qaRoot,'docs/acceptance/independent-editor-g1-evidence/b0035fd-v2/fixture.json'));
const p=await import(pathToFileURL(join(candidate,'dist/project-files/src/index.js')).href);
const {projectFileTarget}=await import(pathToFileURL(join(candidate,'tools/project-file-io.mjs')).href);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const original=await p.convertWorkspaceToProject(fixture,{name:'隔离竞态',sourceName:'fixture.json'});
const doc=await p.decodeProject(original),draftWorkspace=structuredClone(doc.workspace),externalWorkspace=structuredClone(doc.workspace);
draftWorkspace.records[0].fields.name='待保存草稿';externalWorkspace.records[1].fields.name='外部并发修改';
const encode=async workspace=>p.encodeProject(await p.replaceProjectWorkspace(doc,new TextEncoder().encode(JSON.stringify(workspace))));
const draft=await encode(draftWorkspace),external=await encode(externalWorkspace);
const source=join(out,'race-source.mlproj');
await fs.promises.writeFile(source,original,{flag:'wx'});
await fs.promises.writeFile(join(out,'external-copy.mlproj'),external,{flag:'wx'});
const session=await p.openProjectSession(original,{validate:async bytes=>{await p.validateProjectForWrite(bytes);},source:projectFileTarget(source)});
await session.setDraft(draft,0);
const nativeRename=fs.promises.rename;
let injection;
try{
  fs.promises.rename=async(from,to)=>{
    if(resolve(to)===resolve(source)){
      const pre=await fs.promises.readFile(source);
      await fs.promises.writeFile(source,external);
      const changed=await fs.promises.readFile(source);
      injection={beforeSha256:hash(pre),externalSha256:hash(changed)};
    }
    return nativeRename(from,to);
  };
  syncBuiltinESMExports();
  const saved=await session.save();
  const actual=await fs.promises.readFile(source),backup=await fs.promises.readFile(saved.backup);
  assert.ok(injection,'interference must occur immediately before the real rename');
  assert.equal(injection.beforeSha256,hash(original));assert.equal(injection.externalSha256,hash(external));
  assert.equal(saved.capability,'optimistic-check');assert.equal(saved.dirty,false);
  assert.deepEqual(actual,Buffer.from(draft));assert.deepEqual(backup,Buffer.from(original));
  assert.notEqual(hash(actual),hash(external),'the external write in the gap was overwritten');
  const result={candidate:'82b892a8a38cf9efebddf2ba671a544a517521d1',injection,
    sourceAfterSha256:hash(actual),draftSha256:hash(draft),backupSha256:hash(backup),originalSha256:hash(original),
    returnedCapability:saved.capability,returnedDirty:saved.dirty,externalWriteOverwritten:true};
  await fs.promises.writeFile(join(out,'race-result.json'),JSON.stringify(result,null,2));
  console.log('PASS controlled race demonstrates the documented optimistic-check gap; external data can be overwritten');
}finally{
  fs.promises.rename=nativeRename;syncBuiltinESMExports();
}
