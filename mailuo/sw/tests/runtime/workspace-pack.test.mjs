import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,mkdir,cp,rm,stat,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {exportPackArchive} from '../../dist/package-io/src/index.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const cli=join(root,'tools/workspace-pack.mjs');
const temp=await mkdtemp(join(tmpdir(),'mailuo-pack-test-'));
const run=(...args)=>{
  if(args[0]==='convert')args.push('--version','1');
  const result=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8'});
  let body;
  try{body=JSON.parse(result.status===0?result.stdout:result.stderr);}catch{throw Error(`invalid CLI response ${result.status}: ${result.stdout} ${result.stderr}`);}
  return {status:result.status,...body};
};
const readJson=async path=>JSON.parse(await readFile(path,'utf8'));
const exists=async path=>{try{await stat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
async function compareTree(left,right,indexPath){
  async function entries(root,base=''){
    const result=[];
    for(const item of await readdir(join(root,base),{withFileTypes:true})){
      const name=base?`${base}/${item.name}`:item.name;
      result.push(`${item.isDirectory()?'dir':'file'}:${name}`);
      if(item.isDirectory())result.push(...await entries(root,name));
    }
    return result.sort();
  }
  const list=await entries(left);assert.deepEqual(await entries(right),list);
  for(const entry of list)if(entry.startsWith('file:')&&entry.slice(5)!==indexPath){
    const name=entry.slice(5);assert.deepEqual(await readFile(join(left,...name.split('/'))),await readFile(join(right,...name.split('/'))),name);
  }
}
const context={format:'mailuo-research-context',formatVersion:'0.1',context:{id:'context:test',typeId:'research.context',label:'Test',focusRecordIds:['a'],macroAnchorIds:['a','b'],sourceIds:['source:letter'],status:'draft',author:'author',version:2,createdAt:'2025-01-01',updatedAt:'2025-01-02',revisionHistory:[{revision:1,author:'author',at:'2025-01-01',summary:'created',ops:1}]},sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[]};
const previous=structuredClone(context);previous.context.version=1;previous.context.label='Before';
const workspace={
  format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:test',
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string',required:true}]}],relationTypes:[{id:'exchange',version:1,roles:{sender:{min:1},receiver:{min:1}},fields:[{id:'quote',dataType:'text'}]}],extraSchemaMetadata:{retained:true}},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲'},legacy:{source:'original'}},{id:'b',typeId:'person',schemaVersion:1,fields:{name:'乙'}},{id:'__proto__',typeId:'person',schemaVersion:1,fields:{name:'特殊 ID'}}],
  relations:[{id:'r1',typeId:'exchange',schemaVersion:1,roles:{sender:['a'],receiver:['b']},fields:{quote:'来信'},legacy:{sourceId:'source:letter'}}],
  sources:[{id:'source:letter',title:'来信',evidence_level:'transcription',versions:[{id:'v1',page:4},{id:'v2',page:5}]}],
  views:[{id:'second',positions:{b:{x:2,y:3}},layers:['y','x']},{id:'first',positions:{a:{x:5,y:7}},mapping:{from:'x',to:'y'}}],
  contexts:[context],contextVersions:[previous],organization:{version:1,lineages:[{id:'lineage',skeletonIds:['a','b'],steps:[{recordId:'a',provenance:[{sourceId:'source:letter'}]}]}]}
};
try{
  const base=join(temp,'base.json'),archive=join(temp,'base.zip'),roundtrip=join(temp,'roundtrip.json');
  await writeFile(base,JSON.stringify(workspace));
  assert.equal(run('convert','--input',base,'--to','archive','--output',archive).ok,true);
  assert.equal(run('convert','--input',archive,'--to','workspace','--output',roundtrip).ok,true);
  assert.deepEqual(await readJson(roundtrip),workspace,'ZIP preserves raw schema, authored view order, records, relations, source versions and context versions');

  const empty=join(temp,'empty.json'),emptyZip=join(temp,'empty.zip'),emptyAgain=join(temp,'empty-again.json');
  await writeFile(empty,JSON.stringify({...workspace,contexts:[],contextVersions:[]}));
  assert.equal(run('convert','--input',empty,'--to','archive','--output',emptyZip).ok,true);
  assert.equal(run('convert','--input',emptyZip,'--to','workspace','--output',emptyAgain).ok,true);
  assert.deepEqual((await readJson(emptyAgain)).contexts,[]);
  assert.deepEqual((await readJson(emptyAgain)).contextVersions,[]);

  const dir=join(temp,'pack'),refused=run('convert','--input',base,'--to','pack','--output',dir);
  assert.equal(refused.status,1);
  assert.ok(refused.losses.some(item=>item.resource==='workspace.contextVersions'));
  assert.equal(await exists(dir),false);
  const packBase={...workspace};delete packBase.contextVersions;
  const portable=join(temp,'portable.json');await writeFile(portable,JSON.stringify(packBase));

  // Typed field references are checked for both entity kinds on every conversion path.
  for(const [entity,refType,target] of [
    ['record','record-reference','workspace'],['record','source-reference','archive'],
    ['relation','record-reference','pack'],['relation','source-reference','archive'],
  ]){
    const fixture=structuredClone(packBase),field='linked',missing=refType==='record-reference'?'missing:record':'missing:source';
    fixture.schema[entity==='record'?'recordTypes':'relationTypes'][0].fields.push({id:field,dataType:refType});
    fixture[entity==='record'?'records':'relations'][0].fields[field]=missing;
    const input=join(temp,`${entity}-${refType}.json`),destination=join(temp,`${entity}-${refType}.out`);
    const bytes=Buffer.from(JSON.stringify(fixture));await writeFile(input,bytes);
    const result=run('convert','--input',input,'--to',target,'--output',destination);
    assert.equal(result.status,1);
    const expected = refType==='source-reference'
      ? `${entity} .*: ${field}: 找不到来源 ${missing}`
      : `${entity} .*: dangling (reference|source) ${field}: ${missing}`;
    assert.match(result.error,new RegExp(expected));
    assert.equal(await exists(destination),false);
    assert.deepEqual(await readFile(input),bytes);
    await writeFile(destination,'existing destination');
    assert.equal(run('convert','--input',input,'--to',target,'--output',destination).status,1);
    assert.equal(await readFile(destination,'utf8'),'existing destination');
  }
  const validRefs=structuredClone(packBase);
  validRefs.schema.recordTypes[0].fields.push({id:'linkedRecord',dataType:'record-reference'},{id:'linkedSource',dataType:'source-reference'});
  validRefs.schema.relationTypes[0].fields.push({id:'linkedRecord',dataType:'record-reference'},{id:'linkedSource',dataType:'source-reference'});
  Object.assign(validRefs.records[0].fields,{linkedRecord:'b',linkedSource:'source:letter'});
  Object.assign(validRefs.relations[0].fields,{linkedRecord:'a',linkedSource:'source:letter'});
  const validRefsPath=join(temp,'valid-refs.json');await writeFile(validRefsPath,JSON.stringify(validRefs));
  assert.equal(run('convert','--input',validRefsPath,'--to','archive','--output',join(temp,'valid-refs.zip')).ok,true);

  // The package importer intentionally remains unchanged; the conversion CLI rejects
  // an invalid reference even when the bad input is already an otherwise valid ZIP.
  const invalidArchive=structuredClone(validRefs);invalidArchive.relations[0].fields.linkedSource='missing:source';
  const invalidArchivePath=join(temp,'invalid-ref.zip');await writeFile(invalidArchivePath,exportPackArchive(invalidArchive));
  const invalidArchiveOutput=join(temp,'invalid-ref-from-zip.json');
  assert.match(run('convert','--input',invalidArchivePath,'--to','workspace','--output',invalidArchiveOutput).error,/relation r1: linkedSource: 找不到来源 missing:source/);
  assert.equal(await exists(invalidArchiveOutput),false);

  const created=run('convert','--input',portable,'--to','pack','--output',dir);
  assert.equal(created.ok,true);
  assert.equal(created.generatedMetadata['manifest.version'],'0.0.0');
  assert.equal(run('validate-index','--pack',dir).records,3);
  const packJson=join(temp,'from-pack.json');
  const metadata=run('convert','--input',dir,'--to','workspace','--output',packJson);
  assert.equal(metadata.status,1);
  assert.ok(metadata.losses.some(item=>item.resource==='manifest.version'));
  assert.ok(metadata.losses.some(item=>item.resource==='manifest.views[1]'));
  assert.equal(await exists(packJson),false);
  assert.equal(run('convert','--input',dir,'--to','workspace','--output',packJson,'--allow-loss').ok,true);
  assert.deepEqual(await readJson(packJson),packBase,'directory roundtrip preserves logical graph and view order');
  const packZip=join(temp,'from-pack.zip'),packZipJson=join(temp,'pack-zip.json');
  assert.equal(run('convert','--input',dir,'--to','archive','--output',packZip,'--allow-loss').ok,true);
  assert.equal(run('convert','--input',packZip,'--to','workspace','--output',packZipJson).ok,true);
  assert.deepEqual(await readJson(packZipJson),packBase);

  const validRefDir=join(temp,'valid-ref-pack');
  assert.equal(run('convert','--input',validRefsPath,'--to','pack','--output',validRefDir).ok,true);
  const invalidRefDir=join(temp,'invalid-ref-pack');await cp(validRefDir,invalidRefDir,{recursive:true});
  const refShardPath=join(invalidRefDir,'data','records','all.jsonl');
  const invalidShard=(await readFile(refShardPath,'utf8')).replace('"linkedRecord":"b"','"linkedRecord":"missing:record"');
  await writeFile(refShardPath,invalidShard);
  const refManifestPath=join(invalidRefDir,'manifest.json'),refManifest=await readJson(refManifestPath);
  refManifest.files[0].sha256=createHash('sha256').update(invalidShard).digest('hex');await writeFile(refManifestPath,JSON.stringify(refManifest));
  const refOut=join(temp,'invalid-ref-from-dir.json');
  assert.match(run('convert','--input',invalidRefDir,'--to','workspace','--output',refOut).error,/record a: dangling reference linkedRecord: missing:record/);
  assert.equal(await exists(refOut),false);
  assert.equal(await readFile(refShardPath,'utf8'),invalidShard);

  const unknown=join(temp,'unknown.json');await writeFile(unknown,JSON.stringify({...packBase,extension:{history:['one']}}));
  const unknownResult=run('convert','--input',unknown,'--to','archive','--output',join(temp,'unknown.zip'));
  assert.ok(unknownResult.losses.some(item=>item.resource==='workspace.extension'));
  const unknownCopy=join(temp,'unknown-copy.json');
  assert.equal(run('convert','--input',unknown,'--to','workspace','--output',unknownCopy).ok,true);
  assert.deepEqual(await readJson(unknownCopy),await readJson(unknown));
  const duplicate=join(temp,'duplicate.json');
  await writeFile(duplicate,JSON.stringify(packBase).replace('"id":"workspace:test"','"id":"workspace:test","id":"other"'));
  assert.match(run('convert','--input',duplicate,'--to','workspace','--output',join(temp,'duplicate-out.json')).error,/duplicate JSON key "id"/);
  const precision=join(temp,'precision.json');
  await writeFile(precision,JSON.stringify(packBase).replace('"formatVersion":"0.5.1"','"precision":9007199254740993,"formatVersion":"0.5.1"'));
  assert.match(run('convert','--input',precision,'--to','workspace','--output',join(temp,'precision-out.json')).error,/number cannot be preserved/);
  const badUtf8=join(temp,'bad-utf8.json');await writeFile(badUtf8,Buffer.from([0x7b,0x22,0xc0,0x22,0x3a,0x30,0x7d]));
  assert.match(run('convert','--input',badUtf8,'--to','workspace','--output',join(temp,'bad-utf8-out.json')).error,/invalid UTF-8/);
  const noViews=join(temp,'no-views.json');await writeFile(noViews,JSON.stringify({...packBase,views:[]}));
  assert.match(run('convert','--input',noViews,'--to','pack','--output',join(temp,'no-views-pack')).error,/requires at least one authored view/);

  // Index repair operates on a copy and retains resources the exchange format cannot represent.
  await mkdir(join(dir,'additional','empty'),{recursive:true});
  await writeFile(join(dir,'additional','evidence.bin'),Buffer.from([0,1,2,255]));
  const exactCopy=join(temp,'exact-copy');
  assert.equal(run('convert','--input',dir,'--to','pack','--output',exactCopy).ok,true);
  await compareTree(dir,exactCopy,'');
  const staleIndex=join(dir,'meta','record-index.json'),staleBytes=Buffer.from('{"a":{"file":"wrong","typeId":"person"}}');
  await writeFile(staleIndex,staleBytes);
  assert.equal(run('validate-index','--pack',dir).status,1);
  const repaired=join(temp,'repaired');
  assert.equal(run('rebuild-index','--pack',dir,'--output',repaired).records,3);
  assert.deepEqual(await readFile(staleIndex),staleBytes,'source index remains untouched');
  await compareTree(dir,repaired,'meta/record-index.json');
  assert.deepEqual(await readFile(join(repaired,'additional','evidence.bin')),Buffer.from([0,1,2,255]));
  assert.equal((await stat(join(repaired,'additional','empty'))).isDirectory(),true);
  assert.equal(run('validate-index','--pack',repaired).ok,true);
  assert.equal(run('rebuild-index','--pack',dir,'--output',repaired).status,1,'existing directory is never replaced');
  assert.equal(run('rebuild-index','--pack',dir,'--output',join(dir,'nested')).status,1,'destination cannot be inside source');
  assert.equal(await exists(join(dir,'nested')),false);
  const missing=join(temp,'missing-index');await cp(repaired,missing,{recursive:true});
  await rm(join(missing,'meta','record-index.json'));
  const restored=join(temp,'restored-index');
  assert.equal(run('rebuild-index','--pack',missing,'--output',restored).records,3);
  assert.equal(run('validate-index','--pack',restored).ok,true);
  assert.equal(await exists(join(missing,'meta','record-index.json')),false);

  const damaged=join(temp,'damaged');await cp(repaired,damaged,{recursive:true});
  await writeFile(join(damaged,'data','sources','all.jsonl'),'tampered\n');
  const rejected=join(temp,'rejected');
  assert.match(run('rebuild-index','--pack',damaged,'--output',rejected).error,/checksum mismatch/);
  assert.equal(await exists(rejected),false);
  const duplicateShard=join(temp,'duplicate-shard');await cp(repaired,duplicateShard,{recursive:true});
  const shardPath=join(duplicateShard,'data','records','all.jsonl'),shard=await readFile(shardPath,'utf8');
  const ambiguous=shard.replace('"id":"a"','"id":"a","id":"a"');await writeFile(shardPath,ambiguous);
  const duplicateManifestPath=join(duplicateShard,'manifest.json'),duplicateManifest=await readJson(duplicateManifestPath);
  duplicateManifest.files[0].sha256=createHash('sha256').update(ambiguous).digest('hex');await writeFile(duplicateManifestPath,JSON.stringify(duplicateManifest));
  assert.match(run('validate-index','--pack',duplicateShard).error,/duplicate JSON key "id"/);
  const malicious=join(temp,'malicious');await cp(repaired,malicious,{recursive:true});
  const manifestPath=join(malicious,'manifest.json'),manifest=await readJson(manifestPath);
  manifest.files[0].path='../outside.jsonl';await writeFile(manifestPath,JSON.stringify(manifest));
  assert.match(run('validate-index','--pack',malicious).error,/unsafe pack path/);

  const existing=join(temp,'existing.json');await writeFile(existing,'keep');
  assert.equal(run('convert','--input',portable,'--to','workspace','--output',existing).status,1);
  assert.equal(await readFile(existing,'utf8'),'keep');

  const real=join(root,'domain-packs/history-seed'),realCopy=join(temp,'real-copy');
  const originalManifest=await readFile(join(real,'manifest.json'));
  assert.equal(run('rebuild-index','--pack',real,'--output',realCopy).records,142);
  await compareTree(real,realCopy,'meta/record-index.json');
  assert.deepEqual(await readFile(join(realCopy,'manifest.json')),originalManifest);
  assert.deepEqual(await readFile(join(realCopy,'projections/skeleton-expansions.v0.1.json')),await readFile(join(real,'projections/skeleton-expansions.v0.1.json')));
  assert.equal(run('validate-index','--pack',realCopy).ok,true);
  assert.deepEqual(await readFile(join(real,'manifest.json')),originalManifest);
  console.log('PASS workspace, archive and directory conversion; multi-view and source versions; explicit losses; safe index recovery');
}finally{await rm(temp,{recursive:true,force:true});}
