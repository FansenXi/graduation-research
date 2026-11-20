import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,stat} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';

const candidate=process.env.MAILUO_CANDIDATE_SW;
if(!candidate)throw Error('MAILUO_CANDIDATE_SW is required');
const out=resolve(process.env.MAILUO_QA_EVIDENCE||'../../../docs/acceptance/independent-project-file-pr94/independent');
await mkdir(out,{recursive:true});
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../../');
const sourceFixture=JSON.parse(await readFile(join(root,'docs/acceptance/independent-editor-g1-evidence/b0035fd-v2/fixture.json'),'utf8'));
const snapshot=await readFile(join(root,'docs/acceptance/independent-snapshot-pr87/5dd16ba/plain-browser.json'));
const python=process.env.MAILUO_PYTHON||'C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe';
const moduleAt=path=>import(pathToFileURL(join(candidate,'dist',path)).href);
const [project,pack,io]=await Promise.all([moduleAt('project-files/src/index.js'),moduleAt('package-io/src/index.js'),
  import(pathToFileURL(join(candidate,'tools/project-file-io.mjs')).href)]);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const enc=new TextEncoder(),workspaceBytes=Buffer.from(JSON.stringify(sourceFixture,null,2)+'\n');
const bin=Buffer.from([0,255,1,2,128,10]),opaque=Buffer.from([13,0,66,200]);
const workspacePath=join(out,'v2-original.json'),normalPath=join(out,'plain.mlproj');
const results=[];
function cli(...args){
  const child=spawnSync(process.execPath,[join(candidate,'tools/project-file.mjs'),...args],{cwd:candidate,encoding:'utf8'});
  const text=(child.status===0?child.stdout:child.stderr).trim();
  let result;try{result=JSON.parse(text);}catch{throw Error(`CLI ${child.status}: ${child.stdout} ${child.stderr}`);}
  return {status:child.status,...result};
}
async function exists(path){try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function test(name,fn){
  try{await fn();results.push({name,result:'PASS'});console.log(`PASS ${name}`);}
  catch(error){results.push({name,result:'FAIL',error:String(error.stack||error)});console.error(`FAIL ${name}: ${error}`);}
}
function inspectZip(file){
  const code=`import base64,hashlib,json,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 items={name:{"size":len(z.read(name)),"sha256":hashlib.sha256(z.read(name)).hexdigest(),"base64":base64.b64encode(z.read(name)).decode()} for name in z.namelist()}
 print(json.dumps({"items":items,"manifest":json.loads(z.read("manifest.json"))},ensure_ascii=True))`;
  const child=spawnSync(python,['-c',code,file],{encoding:'utf8',maxBuffer:16*1024*1024});
  assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);
}
function add(manifest,resources,kind,path,bytes,extra={}){
  manifest.resources.push({kind,path,size:bytes.length,sha256:hash(bytes),...extra});resources.set(path,Uint8Array.from(bytes));
}
await writeFile(workspacePath,workspaceBytes,{flag:'wx'});
let baseProject,loadedProject,withSnapshot;
await test('explicit V2 import and independent ZIP verification',async()=>{
  const imported=cli('import','--input',workspacePath,'--name','独立容器','--output',normalPath);
  assert.equal(imported.status,0,JSON.stringify(imported));
  baseProject=await readFile(normalPath);loadedProject=await project.decodeProject(baseProject);
  const independent=inspectZip(normalPath),names=Object.keys(independent.items).sort();
  assert.deepEqual(names,['manifest.json','original/input','workspace.json']);
  assert.equal(independent.manifest.format,'mailuo-project');assert.equal(independent.manifest.formatVersion,1);
  assert.equal(independent.manifest.projectId,sourceFixture.id);
  assert.deepEqual(Buffer.from(independent.items['original/input'].base64,'base64'),workspaceBytes);
  assert.deepEqual(Buffer.from(independent.items['workspace.json'].base64,'base64'),workspaceBytes);
  for(const entry of independent.manifest.resources){
    assert.equal(independent.items[entry.path].size,entry.size);assert.equal(independent.items[entry.path].sha256,entry.sha256);
  }
  assert.deepEqual(loadedProject.workspace,sourceFixture);
  await assert.rejects(()=>pack.decodePackArchiveV2(baseProject));
  const v2=await pack.encodePackArchiveV2(sourceFixture);
  await assert.rejects(()=>project.decodeProject(v2));
  await writeFile(join(out,'plain-zip-inventory.json'),JSON.stringify(independent,null,2));
});
await test('binary, unknown optional resources and actual snapshot retain bytes',async()=>{
  assert.ok(loadedProject);
  const manifest=structuredClone(loadedProject.manifest),resources=new Map(loadedProject.resources);
  manifest.extraQA={keep:['保留',null]};
  add(manifest,resources,'attachment','attachments/memo.bin',bin,{description:'二进制'});
  add(manifest,resources,'vendor-future','extensions/opaque.bin',opaque,{required:false,future:{keep:true}});
  add(manifest,resources,'snapshot','snapshots/browser.json',snapshot,{required:false});
  // This verifies the exact previously browser-validated fixture, not arbitrary sessions.
  const verifySnapshot=async bytes=>assert.equal(hash(bytes),hash(snapshot));
  withSnapshot=await project.encodeProject({manifest,resources},{verifySnapshot});
  const file=join(out,'resources-and-snapshot.mlproj');await writeFile(file,withSnapshot,{flag:'wx'});
  const result=inspectZip(file);
  assert.deepEqual(Buffer.from(result.items['attachments/memo.bin'].base64,'base64'),bin);
  assert.deepEqual(Buffer.from(result.items['extensions/opaque.bin'].base64,'base64'),opaque);
  assert.deepEqual(Buffer.from(result.items['snapshots/browser.json'].base64,'base64'),snapshot);
  assert.deepEqual(result.manifest.extraQA,{keep:['保留',null]});
  assert.deepEqual(result.manifest.resources.find(item=>item.path==='extensions/opaque.bin').future,{keep:true});
  const inspect=await project.decodeProject(withSnapshot);
  assert.deepEqual(inspect.unverifiedResources,['snapshots/browser.json']);
  await assert.rejects(()=>project.validateProjectForWrite(withSnapshot),/snapshot validator required/);
  await assert.rejects(()=>project.encodeProject(inspect),/snapshot validator required/);
  assert.deepEqual((await project.decodeProject(withSnapshot,{verifySnapshot})).resources.get('snapshots/browser.json'),new Uint8Array(snapshot));
  await writeFile(join(out,'resource-zip-inventory.json'),JSON.stringify(result,null,2));
});
await test('named snapshot cannot become workspace or be rewritten without verification',async()=>{
  const snapshotInput=join(root,'docs/acceptance/independent-snapshot-pr87/5dd16ba/plain-browser.json');
  const forbidden=join(out,'snapshot-as-workspace.mlproj');
  const imported=cli('import','--input',snapshotInput,'--name','不应建立','--output',forbidden);
  assert.equal(imported.status,1);assert.match(imported.error,/named snapshot/i);assert.equal(await exists(forbidden),false);
  const file=join(out,'resources-and-snapshot.mlproj');assert.ok(withSnapshot);
  const ops=join(out,'snapshot-ops.json');
  await writeFile(ops,JSON.stringify([{type:'record.upsert',value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'不应保存'}}}]),{flag:'wx'});
  const before=hash(await readFile(file));
  const preview=cli('preview','--input',file,'--operations',ops);
  assert.equal(preview.status,0,JSON.stringify(preview));assert.deepEqual(preview.unverifiedResources,['snapshots/browser.json']);
  const result=cli('apply','--input',file,'--operations',ops,'--output',join(out,'snapshot-forbidden.mlproj'));
  assert.equal(result.status,1);assert.match(result.error,/snapshot validator required/i);
  assert.equal(await exists(join(out,'snapshot-forbidden.mlproj')),false);
  const saved=cli('save','--input',file,'--operations',ops,'--expect-sha256',before);
  assert.equal(saved.status,1);assert.match(saved.error,/snapshot validator required/i);
  const after=hash(await readFile(file));assert.equal(after,before);
  await writeFile(join(out,'snapshot-guard.json'),JSON.stringify({imported,preview:{status:preview.status,unverifiedResources:preview.unverifiedResources},
    apply:result,save:saved,sourceBeforeSha256:before,sourceAfterSha256:after,outputExists:await exists(join(out,'snapshot-forbidden.mlproj'))},null,2));
});
await test('real source conflict retains external change and dirty draft',async()=>{
  assert.ok(loadedProject&&baseProject);
  const draft=structuredClone(loadedProject.workspace);draft.records[0].fields.name='待保存草稿';
  const draftBytes=await project.encodeProject(await project.replaceProjectWorkspace(loadedProject,enc.encode(JSON.stringify(draft))));
  const external=structuredClone(loadedProject.workspace);external.records[1].fields.name='外部变更';
  const externalBytes=await project.encodeProject(await project.replaceProjectWorkspace(loadedProject,enc.encode(JSON.stringify(external))));
  const source=join(out,'conflict-source.mlproj');await writeFile(source,baseProject,{flag:'wx'});
  const session=await project.openProjectSession(baseProject,{validate:async value=>{await project.validateProjectForWrite(value);},source:io.projectFileTarget(source)});
  await session.setDraft(draftBytes,0);await writeFile(source,externalBytes);
  let failure;try{await session.save();}catch(error){failure=error;}
  assert.equal(failure?.name,'ProjectSourceChangedError');assert.equal(failure.expected,hash(baseProject));assert.equal(failure.actual,hash(externalBytes));
  assert.deepEqual(await readFile(source),Buffer.from(externalBytes));assert.deepEqual(session.read().bytes,draftBytes);assert.equal(session.read().dirty,true);
  const recovery=await session.exportDraft(),restored=await project.restoreProjectDraft(recovery,{validate:async value=>{await project.validateProjectForWrite(value);}});
  assert.deepEqual(restored.read().bytes,draftBytes);assert.equal(restored.read().dirty,true);
  await writeFile(join(out,'source-conflict.json'),JSON.stringify({error:failure.message,expected:failure.expected,actual:failure.actual,
    externalSha256:hash(await readFile(source)),draftSha256:hash(session.read().bytes),dirty:session.read().dirty,recoveredDirty:restored.read().dirty},null,2));
});
await test('save as is exclusive and preserves all project resources',async()=>{
  assert.ok(withSnapshot);
  const verifySnapshot=async bytes=>assert.equal(hash(bytes),hash(snapshot));
  const doc=await project.decodeProject(withSnapshot,{verifySnapshot});
  const changed=structuredClone(doc.workspace);changed.records[0].fields.name='另存后的草稿';
  const newDraft=await project.encodeProject(await project.replaceProjectWorkspace(doc,enc.encode(JSON.stringify(changed))),{verifySnapshot});
  const source=join(out,'save-as-source.mlproj'),existing=join(out,'save-as-existing.mlproj'),target=join(out,'save-as-new.mlproj');
  await writeFile(source,withSnapshot,{flag:'wx'});await writeFile(existing,'已有内容',{flag:'wx'});
  const validate=async bytes=>{await project.validateProjectForWrite(bytes,{verifySnapshot});};
  const session=await project.openProjectSession(withSnapshot,{validate,source:io.projectFileTarget(source)});
  await session.setDraft(newDraft,0);
  let collision;try{await session.saveAs(io.projectFileTarget(existing));}catch(error){collision=error;}
  assert.match(collision?.message??'',/EEXIST/);assert.equal((await readFile(existing,'utf8')),'已有内容');
  assert.deepEqual(session.read().bytes,newDraft);assert.equal(session.read().dirty,true);
  assert.equal(hash(await readFile(source)),hash(withSnapshot));
  const saved=await session.saveAs(io.projectFileTarget(target));
  assert.equal(saved.dirty,false);assert.equal((await session.checkSource()).status,'unchanged');
  assert.equal(hash(await readFile(target)),hash(newDraft));assert.equal(hash(await readFile(source)),hash(withSnapshot));
  const archive=inspectZip(target);
  assert.deepEqual(Buffer.from(archive.items['attachments/memo.bin'].base64,'base64'),bin);
  assert.deepEqual(Buffer.from(archive.items['extensions/opaque.bin'].base64,'base64'),opaque);
  assert.deepEqual(Buffer.from(archive.items['snapshots/browser.json'].base64,'base64'),snapshot);
  await writeFile(join(out,'save-as.json'),JSON.stringify({collision:collision.message,existingUnchanged:true,
    sourceSha256:hash(await readFile(source)),sourceBeforeSha256:hash(withSnapshot),newSha256:hash(await readFile(target)),
    dirtyAfterSuccess:saved.dirty,sourceAfterSuccess:await session.checkSource(),resources:['attachments/memo.bin','extensions/opaque.bin','snapshots/browser.json']},null,2));
});
await writeFile(join(out,'independent-results.json'),JSON.stringify({candidateCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:candidate,encoding:'utf8'}).trim(),
  node:process.version,python,results},null,2));
if(results.some(item=>item.result==='FAIL'))process.exitCode=1;
