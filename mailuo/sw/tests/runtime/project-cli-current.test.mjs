import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodePackArchiveV2,exportPackArchive} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToProject,decodeProject,encodeProject} from '../../dist/project-files/src/index.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),tool=join(root,'tools/project-file.mjs');
const fixture=JSON.parse(await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function run(...args){
  const child=spawnSync(process.execPath,[tool,...args],{cwd:root,encoding:'utf8'});
  let response;try{response=JSON.parse(child.status===0?child.stdout:child.stderr);}catch{throw Error(`CLI ${child.status}: ${child.stdout} ${child.stderr}`);}
  return {status:child.status,...response};
}
async function temporary(action){
  const base=await realpath(tmpdir()),temp=await mkdtemp(join(base,'mailuo-project-current-cli-'));
  const actual=await realpath(temp);assert.equal(dirname(actual).toLowerCase(),base.toLowerCase());
  assert.ok(basename(actual).startsWith('mailuo-project-current-cli-'));
  try{return await action(actual);}finally{await rm(actual,{recursive:true,force:true});}
}
async function exists(path){try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
function freshRead(path,sourceName=''){
  const child=spawnSync(process.execPath,['--input-type=module','-e',
    `import {readFile} from 'node:fs/promises';import {createHash} from 'node:crypto';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));const d=p.manifest.resources.find(x=>x.kind==='original'&&x.sourceName===process.argv[2]);const b=d&&p.resources.get(d.path);process.stdout.write(JSON.stringify({version:p.workspace.formatVersion,id:p.workspace.id,name:p.workspace.records[0]?.fields.name,sourceSha256:b&&createHash('sha256').update(b).digest('hex')}));`,path,sourceName],{cwd:root,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);
}

test('CLI create defaults to a current V3 project and never replaces an existing output',async()=>temporary(async dir=>{
  const output=join(dir,'new.mlproj');const result=run('create','--name','新项目','--output',output);
  assert.equal(result.status,0,JSON.stringify(result));const before=await readFile(output),project=await decodeProject(before);
  assert.equal(project.workspace.formatVersion,'0.5.3');assert.equal(project.manifest.projectId,project.workspace.id);
  assert.deepEqual(project.workspace.records,[]);assert.equal(freshRead(output).version,'0.5.3');
  assert.equal(run('create','--name','不覆盖','--output',output).status,1);assert.deepEqual(await readFile(output),before);
}));

test('CLI imports V1/V2 JSON and ZIP as V3, preserves source and supports a fresh process',async()=>temporary(async dir=>{
  const source={...fixture,unknownRoot:{vendor:'保留'},sourceVersions:[{sourceId:'source:letter',versionId:'1',pages:[{pageId:'1',text:'正文'}]}],
    citations:[{id:'c1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'1'}}]};
  const v2={...source,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  const cases=[['v1.json',Buffer.from(JSON.stringify(source,null,2)),source],['v1.zip',Buffer.from(exportPackArchive(fixture)),fixture],
    ['v2.json',Buffer.from(JSON.stringify(v2,null,2)),v2],['v2.zip',Buffer.from(await encodePackArchiveV2(v2)),v2]];
  const operations=join(dir,'edits.json');await writeFile(operations,JSON.stringify([{type:'record.upsert',value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'命令行修改'}}}]));
  for(const [name,bytes,workspace] of cases){
    const input=join(dir,name),output=join(dir,`${name}.mlproj`),edited=join(dir,`${name}-edit.mlproj`);await writeFile(input,bytes);
    const imported=run('import','--input',input,'--name','研究','--output',output);assert.equal(imported.status,0,JSON.stringify(imported));
    const project=await decodeProject(await readFile(output));assert.equal(project.workspace.formatVersion,'0.5.3');assert.equal(project.workspace.id,workspace.id);
    assert.deepEqual(Buffer.from(project.resources.get('original/input')),bytes);assert.deepEqual(await readFile(input),bytes);
    for(const key of ['schema','relations','sources','views','unknownRoot','sourceVersions','citations'])
      if(Object.hasOwn(workspace,key))assert.deepEqual(project.workspace[key],workspace[key],`${name}: ${key}`);
    const applied=run('apply','--input',output,'--operations',operations,'--output',edited);assert.equal(applied.status,0,JSON.stringify(applied));
    const reopened=await decodeProject(await readFile(edited));assert.equal(reopened.workspace.records.find(record=>record.id==='person:a').fields.name,'命令行修改');
    const fresh=freshRead(edited,name);assert.equal(fresh.version,'0.5.3');assert.equal(fresh.sourceSha256,hash(bytes));
    assert.deepEqual(Buffer.from(reopened.resources.get('original/input')),bytes);
  }
}));

test('CLI migrates an existing project as a new copy with its ID, old file and opaque resources',async()=>temporary(async dir=>{
  const legacy=Buffer.from(JSON.stringify(fixture)),old=await decodeProject(await convertWorkspaceToProject(legacy,{name:'原项目',sourceName:'source.json'}));
  const attachment=Buffer.from([0,255,13,10]),vendor=Buffer.from([254,0,42]);old.manifest.vendor={keep:true};
  for(const [kind,path,bytes] of [['attachment','attachments/a.bin',attachment],['vendor-data','vendor/b.bin',vendor]]){
    old.manifest.resources.push({kind,path,size:bytes.length,sha256:hash(bytes)});old.resources.set(path,bytes);
  }
  const oldBytes=Buffer.from(await encodeProject(old)),input=join(dir,'old.mlproj'),output=join(dir,'current.mlproj');await writeFile(input,oldBytes);
  const edits=join(dir,'edits.json'),forbidden=join(dir,'old-edited.mlproj');
  await writeFile(edits,JSON.stringify([{type:'record.upsert',value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'旧项目修改'}}}]));
  const blocked=run('apply','--input',input,'--operations',edits,'--output',forbidden);
  assert.equal(blocked.status,1);assert.match(blocked.error,/migrate-project/);assert.equal(await exists(forbidden),false);
  const blockedSave=run('save','--input',input,'--operations',edits,'--expect-sha256',hash(oldBytes));
  assert.equal(blockedSave.status,1);assert.match(blockedSave.error,/migrate-project/);assert.deepEqual(await readFile(input),oldBytes);
  const result=run('migrate-project','--input',input,'--output',output);assert.equal(result.status,0,JSON.stringify(result));
  const current=await decodeProject(await readFile(output));assert.equal(current.workspace.formatVersion,'0.5.3');assert.equal(current.manifest.projectId,old.manifest.projectId);
  assert.deepEqual(current.manifest.vendor,old.manifest.vendor);assert.deepEqual(Buffer.from(current.resources.get('attachments/a.bin')),attachment);
  assert.deepEqual(Buffer.from(current.resources.get('vendor/b.bin')),vendor);assert.deepEqual(Buffer.from(current.resources.get('original/input')),legacy);
  const descriptor=current.manifest.resources.find(item=>item.kind==='original'&&item.sourceName==='old.mlproj');assert.ok(descriptor);
  assert.deepEqual(Buffer.from(current.resources.get(descriptor.path)),oldBytes);assert.deepEqual(await readFile(input),oldBytes);
  const fresh=freshRead(output,'old.mlproj');assert.equal(fresh.version,'0.5.3');assert.equal(fresh.sourceSha256,hash(oldBytes));
  assert.equal(run('migrate-project','--input',input,'--output',output).status,1);
  const bad=join(dir,'bad.mlproj'),badOut=join(dir,'bad-out.mlproj');await writeFile(bad,Buffer.from('not a project'));
  const failed=run('migrate-project','--input',bad,'--output',badOut);assert.equal(failed.status,1);assert.ok(failed.error);assert.equal(await exists(badOut),false);
}));
