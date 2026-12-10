import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,mkdir,rm,stat,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeWorkspaceV2,encodePackArchiveV2,decodePackArchiveV2} from '../../dist/package-io/src/index.js';

// This fixture was made and successfully imported by the actual browser
// exporter/importer; regenerate with generate-named-snapshot-fixture.mjs.
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const edit=join(root,'tools/workspace-edit.mjs'),pack=join(root,'tools/workspace-pack.mjs');
const original=await readFile(join(root,'tests/runtime/fixtures/named-snapshot-gui.json'));
const snapshot=JSON.parse(original),extension=snapshot.mailuoLocalSnapshot;
const workspace=structuredClone(snapshot);delete workspace.mailuoLocalSnapshot;
const digest=value=>createHash('sha256').update(value).digest('hex');
const snapshotDigest=value=>{
  const current=structuredClone(value),item=current.mailuoLocalSnapshot;delete current.mailuoLocalSnapshot;
  return digest(JSON.stringify({name:item.name,createdAt:item.createdAt,workspace:current,session:item.session}));
};
assert.equal(snapshotDigest(snapshot),extension.sha256,'browser fixture digest covers both body and session');
assert.equal(workspace.records[0].fields.name,'第一次');
assert.equal((await decodeWorkspaceV2(original.toString())).raw.id,'fixture:authored-layers');
const zip=await encodePackArchiveV2(snapshot);
assert.deepEqual((await decodePackArchiveV2(zip)).raw,snapshot);
const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-snapshot-cli-'));
const actualTemp=await realpath(temp);
assert.equal(dirname(actualTemp),tempBase);assert.ok(basename(actualTemp).startsWith('mailuo-snapshot-cli-'));
const input=join(temp,'snapshot.json'),archive=join(temp,'snapshot.zip'),ops=join(temp,'ops.json');
const operation=[{type:'record.upsert',expectedRevision:1,value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'CLI 修改'}}}];
function run(command,...args){
  const result=spawnSync(process.execPath,[command,...args],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024});
  let body;try{body=JSON.parse(result.status===0?result.stdout:result.stderr);}catch{throw Error(`CLI ${result.status}: ${result.stdout} ${result.stderr}`);}
  return {status:result.status,...body};
}
async function exists(path){try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
const forbidden=/named snapshot.*browser/i;
try{
  await writeFile(input,original);await writeFile(archive,zip);await writeFile(ops,JSON.stringify(operation));
  const preview=run(edit,'preview','--workspace',input,'--operations',ops);
  assert.equal(preview.status,0,JSON.stringify(preview));assert.equal(preview.changes[0].kind,'record');
  const edited=join(temp,'edited.json'),converted=join(temp,'converted.json'),convertedZip=join(temp,'converted.zip'),convertedDir=join(temp,'converted-pack');
  const apply=run(edit,'apply','--workspace',input,'--operations',ops,'--output',edited);
  const convert=run(pack,'convert','--input',input,'--to','workspace','--output',converted);
  const toZip=run(pack,'convert','--input',input,'--to','archive','--output',convertedZip);
  const toPack=run(pack,'convert','--input',archive,'--to','pack','--output',convertedDir);
  // On the unpatched CLI these checks show both outputs have stale digests.
  if(apply.status===0){const value=JSON.parse(await readFile(edited,'utf8'));console.error(`REPRO apply: status=0 name=${value.records[0].fields.name} digestMatches=${snapshotDigest(value)===extension.sha256}`);}
  if(convert.status===0){const value=JSON.parse(await readFile(converted,'utf8'));console.error(`REPRO convert: status=0 addedOrigin=${!!value.exchange.origin} digestMatches=${snapshotDigest(value)===extension.sha256}`);}
  for(const [result,path] of [[apply,edited],[convert,converted],[toZip,convertedZip],[toPack,convertedDir]]){
    assert.equal(result.status,1,JSON.stringify(result));assert.match(result.error,forbidden);assert.equal(await exists(path),false);
  }
  const sameOps=join(temp,'same-ops.json'),sameOutput=join(temp,'same.json');
  await writeFile(sameOps,JSON.stringify([{type:'view.edit',viewId:'view:layers',operations:[{type:'position.set',id:'person:a',x:21,y:34}]}]));
  assert.deepEqual(run(edit,'preview','--workspace',input,'--operations',sameOps).changes,[]);
  const same=run(edit,'apply','--workspace',input,'--operations',sameOps,'--output',sameOutput);
  assert.equal(same.status,1,JSON.stringify(same));assert.match(same.error,forbidden);assert.equal(await exists(sameOutput),false);
  // Even when conversion would not add an origin, the browser alone can
  // validate the complete session, so a generic write is conservatively refused.
  const alreadyOrigin=await readFile(join(root,'tests/runtime/fixtures/named-snapshot-gui-origin.json'));
  const withOrigin=JSON.parse(alreadyOrigin);assert.equal(snapshotDigest(withOrigin),withOrigin.mailuoLocalSnapshot.sha256);
  const originInput=join(temp,'with-origin.json'),originOutput=join(temp,'with-origin.zip');
  await writeFile(originInput,alreadyOrigin);
  const sameConversion=run(pack,'convert','--input',originInput,'--to','archive','--output',originOutput);
  assert.equal(sameConversion.status,1,JSON.stringify(sameConversion));assert.match(sameConversion.error,forbidden);
  assert.equal(await exists(originOutput),false);assert.deepEqual(await readFile(originInput),alreadyOrigin);
  const future=structuredClone(snapshot);future.mailuoLocalSnapshot.version=99;
  const futureInput=join(temp,'future.json'),futureOutput=join(temp,'future-output.json');
  await writeFile(futureInput,JSON.stringify(future));
  const unknown=run(edit,'apply','--workspace',futureInput,'--operations',ops,'--output',futureOutput);
  assert.equal(unknown.status,1,JSON.stringify(unknown));assert.match(unknown.error,forbidden);assert.equal(await exists(futureOutput),false);
  const init=join(temp,'refused-store');
  const denied=run(edit,'store','init','--store',init,'--workspace',input);
  assert.equal(denied.status,1,JSON.stringify(denied));assert.match(denied.error,/named snapshot.*browser|history store requires a current 0\.5\.3 workspace/);assert.equal(await exists(init),false);
  // A pre-existing store stays readable and previewable, but no new generation
  // may be published through edits or checkpoint metadata.
  const store=join(temp,'existing-store');await mkdir(store);
  await writeFile(join(store,'0000000000000000.json'),JSON.stringify({format:'mailuo-local-store',version:1,revision:0,workspace:snapshot}));
  const shown=run(edit,'store','show','--store',store);
  assert.equal(shown.status,1,JSON.stringify(shown));assert.match(shown.error,/incompatible history store/);
  const legacyPreview=run(edit,'store','preview','--store',store,'--expect-revision','0','--operations',ops);
  assert.equal(legacyPreview.status,1,JSON.stringify(legacyPreview));assert.match(legacyPreview.error,/incompatible history store/);
  for(const action of [
    ['apply','--operations',ops],['checkpoint','--name','checkpoint'],
  ]){
    const result=run(edit,'store',action[0],'--store',store,'--expect-revision','0','--request-id','test',...action.slice(1));
    assert.equal(result.status,1,JSON.stringify(result));assert.match(result.error,/incompatible history store|named snapshot.*browser/);
    assert.equal(await exists(join(store,'0000000000000001.json')),false);
  }
  // Legacy stores are refused as incompatible before any restore path runs;
  // the files must remain byte-for-byte unchanged.
  const mixed=join(temp,'legacy-mixed-store');await mkdir(mixed);
  const gen0=join(mixed,'0000000000000000.json'),gen1=join(mixed,'0000000000000001.json');
  const bytes0=Buffer.from(JSON.stringify({format:'mailuo-local-store',version:1,revision:0,workspace}));
  const bytes1=Buffer.from(JSON.stringify({format:'mailuo-local-store',version:1,revision:1,workspace:snapshot,
    checkpoints:[{name:'before snapshot',revision:0}]}));
  await writeFile(gen0,bytes0);await writeFile(gen1,bytes1);
  const restorePreview=run(edit,'store','preview-restore','--store',mixed,'--expect-revision','1','--name','before snapshot');
  assert.equal(restorePreview.status,1,JSON.stringify(restorePreview));assert.match(restorePreview.error,/incompatible history store/);
  const restore=run(edit,'store','restore','--store',mixed,'--expect-revision','1','--request-id','restore','--name','before snapshot');
  assert.equal(restore.status,1,JSON.stringify(restore));assert.match(restore.error,/incompatible history store/);
  assert.equal(await exists(join(mixed,'0000000000000002.json')),false);
  assert.deepEqual(await readFile(gen0),bytes0);assert.deepEqual(await readFile(gen1),bytes1);
  // A reserved key belonging to a different extension is still opaque V2 data.
  const ordinary={...workspace,mailuoLocalSnapshot:{format:'unrelated-extension',version:1,data:'preserve'}};
  const ordinaryFile=join(temp,'ordinary.json'),ordinaryOut=join(temp,'ordinary-edit.json'),ordinaryZip=join(temp,'ordinary.zip');
  await writeFile(ordinaryFile,JSON.stringify(ordinary));
  assert.equal(run(edit,'preview','--workspace',ordinaryFile,'--operations',ops).status,0);
  assert.equal(run(edit,'apply','--workspace',ordinaryFile,'--operations',ops,'--output',ordinaryOut).status,0);
  const saved=JSON.parse(await readFile(ordinaryOut,'utf8'));
  assert.equal(saved.records[0].fields.name,'CLI 修改');assert.deepEqual(saved.mailuoLocalSnapshot,ordinary.mailuoLocalSnapshot);
  assert.equal(run(pack,'convert','--input',ordinaryFile,'--to','archive','--output',ordinaryZip).status,0);
  assert.deepEqual((await decodePackArchiveV2(await readFile(ordinaryZip))).raw.mailuoLocalSnapshot,ordinary.mailuoLocalSnapshot);
  // Older tools could already have written a sharded directory with this
  // extension. Index inspection remains readable, but rebuilding must not emit
  // a new directory that appears to contain a recoverable snapshot.
  const oldDirectory=join(temp,'old-directory'),rebuilt=join(temp,'rebuilt');
  assert.equal(run(pack,'convert','--input',ordinaryFile,'--to','pack','--output',oldDirectory).status,0);
  const manifest=JSON.parse(await readFile(join(oldDirectory,'manifest.json'),'utf8'));
  const metaPath=join(oldDirectory,...manifest.exchange.split('/'));
  const meta=JSON.parse(await readFile(metaPath,'utf8'));meta.workspaceExtras.mailuoLocalSnapshot=extension;
  const metaBytes=Buffer.from(JSON.stringify(meta));await writeFile(metaPath,metaBytes);
  assert.equal(run(pack,'validate-index','--pack',oldDirectory).status,0);
  const rebuilding=run(pack,'rebuild-index','--pack',oldDirectory,'--output',rebuilt);
  assert.equal(rebuilding.status,1,JSON.stringify(rebuilding));assert.match(rebuilding.error,forbidden);
  assert.equal(await exists(rebuilt),false);assert.deepEqual(await readFile(metaPath),metaBytes);
  // Preserve the original bytes when explicitly extracting the original source.
  const restored=join(temp,'original.json');
  assert.equal(run(pack,'restore-original','--input',input,'--output',restored).status,0);
  assert.deepEqual(await readFile(restored),original);
  assert.deepEqual(await readFile(input),original);assert.deepEqual(await readFile(archive),Buffer.from(zip));
  console.log('PASS named snapshot CLI write guards, read/preview, original bytes and ordinary V2');
}finally{await rm(actualTemp,{recursive:true,force:true});}
