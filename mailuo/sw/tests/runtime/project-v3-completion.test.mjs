import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {decodeWorkspaceV2,migrateWorkspaceV2ToV3,encodePackArchiveV3} from '../../dist/package-io/src/index.js';
import {decodeProject,encodeProject,replaceProjectWorkspace,convertWorkspaceToProject,validateProjectForWrite,openProjectSession} from '../../dist/project-files/src/index.js';
import {projectFileTarget} from '../../tools/project-file-io.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const enc=new TextEncoder(),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const operation={type:'record.delete-linked',id:'person:b',expectedRevision:0};
function workspace(){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.schema.relationTypes[0].roles.recipient={min:1,max:1};w.schema.relationTypes[0].roles.carrier={min:1,max:1};
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.relations[0].roles.carrier=['person:c'];
  const config=w.views[0].authoredDisplay;
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
  config.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  w.citations=[{id:'cite:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}}];
  w.vendor={nested:{keep:'原样'}};return w;
}
async function cleanup(temp){
  const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-project-v3-'));
  await rm(actual,{recursive:true,force:true});
}
const run=(...args)=>spawnSync(process.execPath,['tools/project-file.mjs',...args],{encoding:'utf8'});

test('migrate a copy of a real project, preview, save and reopen its incomplete relation',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-project-v3-'));
  try{
    const v2=workspace(),originalInput=enc.encode(JSON.stringify(v2));
    const imported=await decodeProject(await convertWorkspaceToProject(originalInput,{name:'旧项目',sourceName:'old.json'}));
    const attachment=Uint8Array.of(0,255,128,42),extra=Uint8Array.of(1,2,3);
    for(const [kind,path,bytes] of [['attachment','attachments/evidence.bin',attachment],['vendor-data','vendor/data.bin',extra]]){
      imported.manifest.resources.push({kind,path,size:bytes.length,sha256:hash(bytes),required:false});imported.resources.set(path,bytes);
    }
    const originalBytes=await encodeProject(imported),source=join(temp,'old.mlproj'),copy=join(temp,'copy.mlproj');
    await writeFile(source,originalBytes,{flag:'wx'});
    const v3=await migrateWorkspaceV2ToV3(imported.workspace);
    const updated=await replaceProjectWorkspace(imported,enc.encode(JSON.stringify(v3))),copyBytes=await encodeProject(updated);
    const session=await openProjectSession(originalBytes,{source:projectFileTarget(source),validate:async bytes=>{await validateProjectForWrite(bytes);}});
    await session.setDraft(copyBytes,0);await session.saveAs(projectFileTarget(copy));
    assert.deepEqual(await readFile(source),Buffer.from(originalBytes));
    assert.deepEqual((await decodeProject(await readFile(copy))).resources.get('original/input'),originalInput);
    const ops=join(temp,'delete.json'),pendingFile=join(temp,'pending.mlproj');await writeFile(ops,JSON.stringify([operation]));
    const preview=run('preview','--input',copy,'--operations',ops);assert.equal(preview.status,0,preview.stderr);
    assert.equal(JSON.parse(preview.stdout).deletionPreviews[0].canCommit,true);
    const applied=run('apply','--input',copy,'--operations',ops,'--output',pendingFile);assert.equal(applied.status,0,applied.stderr);
    const pendingBytes=await readFile(pendingFile),project=await decodeProject(pendingBytes),pending=project.workspace;
    assert.equal(pending.records.some(item=>item.id==='person:b'),false);
    assert.deepEqual(pending.relations[0].roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:['person:c']});
    assert.deepEqual(pending.relations[0].mailuoRelationCompletion.missing,[{role:'recipient',minimum:1,actual:0}]);
    assert.deepEqual(pending.sources,v2.sources);assert.deepEqual(pending.citations,v2.citations);assert.deepEqual(pending.vendor,v2.vendor);
    assert.deepEqual(project.resources.get('original/input'),originalInput);
    assert.deepEqual(project.resources.get('attachments/evidence.bin'),attachment);assert.deepEqual(project.resources.get('vendor/data.bin'),extra);
    await assert.rejects(decodeWorkspaceV2(JSON.stringify(pending)),/unsupported V2 workspace/);
    if(process.env.MAILUO_V2_PROJECT_CODEC){
      const old=await import(pathToFileURL(process.env.MAILUO_V2_PROJECT_CODEC).href);
      await assert.rejects(old.decodeProject(pendingBytes),/unsupported V2 workspace/);
    }
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      "import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(JSON.stringify(p.workspace));",pendingFile],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),pending);
    const invalid=structuredClone(pending);invalid.relations[0].mailuoRelationCompletion.missing[0].actual=1;
    await assert.rejects(replaceProjectWorkspace(project,enc.encode(JSON.stringify(invalid))),/completion marker/);
    const repair=join(temp,'repair.json');await writeFile(repair,JSON.stringify([{type:'relation.pending.update',id:'relation:letter',expectedRevision:1,roles:{recipient:['person:c']}}]));
    const stale=run('save','--input',pendingFile,'--operations',repair,'--expect-sha256','0'.repeat(64));
    assert.notEqual(stale.status,0);assert.deepEqual(await readFile(pendingFile),pendingBytes);
    const saved=run('save','--input',pendingFile,'--operations',repair,'--expect-sha256',hash(pendingBytes));assert.equal(saved.status,0,saved.stderr);
    const result=JSON.parse(saved.stdout);assert.equal(result.capability,'optimistic-check');
    assert.deepEqual(await readFile(result.backup),pendingBytes);
    const repaired=(await decodeProject(await readFile(pendingFile))).workspace;
    assert.equal(Object.hasOwn(repaired.relations[0],'mailuoRelationCompletion'),false);
    assert.deepEqual(repaired.relations[0].roles.recipient,['person:c']);
    assert.deepEqual(await readFile(source),Buffer.from(originalBytes));
  }finally{await cleanup(temp);}
});

test('convert a V3 archive into a project while retaining the complete original bytes',async()=>{
  const v3=await migrateWorkspaceV2ToV3(workspace()),archive=await encodePackArchiveV3(v3);
  const project=await decodeProject(await convertWorkspaceToProject(archive,{name:'V3 导入',sourceName:'v3.zip'}));
  assert.deepEqual(project.workspace,v3);assert.deepEqual(project.resources.get('original/input'),archive);
});
