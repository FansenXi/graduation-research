import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeProject} from '../../dist/project-files/src/index.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),tool=join(root,'tools/project-file.mjs');
const sourceBytes=await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'));
const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-project-cli-'));
const actualTemp=await realpath(temp);assert.equal(dirname(actualTemp),tempBase);assert.ok(basename(actualTemp).startsWith('mailuo-project-cli-'));
function run(...args){
  const child=spawnSync(process.execPath,[tool,...args],{cwd:root,encoding:'utf8'});
  let response;try{response=JSON.parse(child.status===0?child.stdout:child.stderr);}catch{throw Error(`CLI ${child.status}: ${child.stdout} ${child.stderr}`);}
  return {status:child.status,...response};
}
const exists=async path=>{try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
try{
  const input=join(temp,'legacy.json'),project=join(temp,'source.mlproj'),output=join(temp,'changed.mlproj');
  const operations=join(temp,'operations.json'),restored=join(temp,'original.json');
  const blank=join(temp,'blank.mlproj');
  assert.equal(run('create','--name','空白','--output',blank).status,0);
  const empty=await decodeProject(await readFile(blank));assert.equal(empty.workspace.formatVersion,'0.5.3');assert.deepEqual(empty.workspace.records,[]);
  await writeFile(input,sourceBytes);await writeFile(operations,JSON.stringify([{type:'record.upsert',value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'经 CLI 修改'}}}]));
  assert.equal(run('import','--input',input,'--name','合成项目','--output',project).status,0);
  assert.equal((await decodeProject(await readFile(project))).workspace.formatVersion,'0.5.3');
  const inspect=run('inspect','--input',project);
  assert.equal(inspect.status,0);assert.equal(inspect.project.name,'合成项目');assert.equal(inspect.project.projectId,'fixture:authored-layers');
  assert.deepEqual(inspect.unverifiedResources,[]);
  const before=await readFile(project);
  const preview=run('preview','--input',project,'--operations',operations);
  assert.equal(preview.status,0,JSON.stringify(preview));assert.equal(preview.changes[0].kind,'record');
  assert.equal(preview.sourceSha256,createHash('sha256').update(before).digest('hex'));
  assert.deepEqual(await readFile(project),before);assert.equal(await exists(output),false);
  const applied=run('apply','--input',project,'--operations',operations,'--output',output);
  assert.equal(applied.status,0,JSON.stringify(applied));
  const opened=await decodeProject(await readFile(output));assert.equal(opened.workspace.records[0].fields.name,'经 CLI 修改');
  assert.deepEqual(opened.workspace.relations,JSON.parse(sourceBytes).relations);
  assert.deepEqual(opened.workspace.views,JSON.parse(sourceBytes).views);
  assert.deepEqual(await readFile(project),before);assert.deepEqual(await readFile(input),sourceBytes);
  assert.equal(run('restore-original','--input',output,'--resource','original/input','--output',restored).status,0);
  assert.deepEqual(await readFile(restored),sourceBytes);
  const save=run('save','--input',project,'--operations',operations,'--expect-sha256',preview.sourceSha256);
  assert.equal(save.status,0,JSON.stringify(save));assert.equal(save.capability,'optimistic-check');
  assert.deepEqual(await readFile(save.backup),before);
  assert.equal((await decodeProject(await readFile(project))).workspace.records[0].fields.name,'经 CLI 修改');
  const afterSave=await readFile(project);
  const stale=run('save','--input',project,'--operations',operations,'--expect-sha256',preview.sourceSha256);
  assert.equal(stale.status,1);assert.match(stale.error,/source file changed/);assert.deepEqual(await readFile(project),afterSave);
  const failed=run('apply','--input',project,'--operations',operations,'--output',output);
  assert.equal(failed.status,1);assert.equal((await decodeProject(await readFile(output))).workspace.records[0].fields.name,'经 CLI 修改');
  const directoryOut=join(temp,'directory.mlproj');
  const directory=run('import','--input',temp,'--name','目录','--output',directoryOut);
  assert.equal(directory.status,1);assert.match(directory.error,/directory.*not supported/i);assert.equal(await exists(directoryOut),false);
  const fresh=spawnSync(process.execPath,['--input-type=module','-e',
    `import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(JSON.stringify({name:p.workspace.records[0].fields.name,source:p.resources.has('original/input')}));`,output],{cwd:root,encoding:'utf8'});
  assert.equal(fresh.status,0,fresh.stderr);assert.deepEqual(JSON.parse(fresh.stdout),{name:'经 CLI 修改',source:true});
  console.log('PASS .mlproj CLI import, preview, edit, original extraction and fresh process');
}finally{await rm(actualTemp,{recursive:true,force:true});}
