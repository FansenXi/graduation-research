import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,mkdir,readdir,stat,rm,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeWorkspaceV2,decodePackArchiveV2,importPack,importPackArchive,exportPackArchive} from '../../dist/package-io/src/index.js';
import {ShardedPackReader} from '../../dist/data-engine/src/index.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const cli=join(root,'tools/workspace-pack.mjs');
const temp=await mkdtemp(join(tmpdir(),'mailuo-v2-exchange-'));
const readJson=async path=>JSON.parse(await readFile(path,'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const exists=async path=>{try{await stat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
function run(...args){
  const result=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024});
  let body;try{body=JSON.parse(result.status===0?result.stdout:result.stderr);}catch{throw Error(`CLI response ${result.status}: ${result.stdout} ${result.stderr}`);}
  return {status:result.status,...body};
}
function ok(...args){const result=run(...args);assert.equal(result.status,0,JSON.stringify(result));return result;}
async function tree(root){
  const files=new Map(),dirs=[];
  async function visit(base=''){
    for(const item of await readdir(join(root,base),{withFileTypes:true})){
      const path=base?`${base}/${item.name}`:item.name;
      if(item.isDirectory()){dirs.push(path);await visit(path);}
      else files.set(path,hash(await readFile(join(root,...path.split('/')))));
    }
  }
  await visit();return {dirs:dirs.sort(),files:Object.fromEntries([...files].sort(([a],[b])=>a.localeCompare(b)))};
}
const context={format:'mailuo-research-context',formatVersion:'0.1',context:{id:'context:test',typeId:'research.context',label:'Test',focusRecordIds:['a'],macroAnchorIds:['a','b'],sourceIds:['source:letter'],status:'draft',author:'author',version:2,createdAt:'2025-01-01',updatedAt:'2025-01-02',revisionHistory:[{revision:1,author:'author',at:'2025-01-01',summary:'created',ops:1}]},sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[]};
const previous=structuredClone(context);previous.context.version=1;previous.context.label='Before';
const workspace={format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:test',
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string',required:true}]}],relationTypes:[{id:'exchange',version:1,roles:{sender:{min:1},receiver:{min:1}},fields:[]}],custom:{retained:true}},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲'}},{id:'b',typeId:'person',schemaVersion:1,fields:{name:'乙'}}],
  relations:[{id:'r1',typeId:'exchange',schemaVersion:1,roles:{sender:['a'],receiver:['b']},fields:{}}],
  sources:[{id:'source:letter',title:'来信',evidence_level:'transcription',versions:[{id:'v1',page:4},{id:'v2',page:5}]}],
  views:[{id:'second',positions:{b:{x:2,y:3}},mappings:[{from:'x',to:'y'}]},{id:'first',positions:{a:{x:5,y:7}},extra:{retained:true}}],
  contexts:[context]};

try{
  const schemaFile=join(temp,'schema.json'),schemaOut=join(temp,'schema-workspace.json'),schemaDir=join(temp,'schema-pack'),schemaRestore=join(temp,'schema-restored.json');
  const schemaBytes=Buffer.from(JSON.stringify({recordTypes:[],relationTypes:[],opaque:{value:1}},null,2));await writeFile(schemaFile,schemaBytes);
  ok('convert','--input',schemaFile,'--to','workspace','--output',schemaOut,'--id','schema:explicit');
  const schema=await readJson(schemaOut);assert.equal(schema.id,'schema:explicit');assert.deepEqual(schema.views,[]);assert.deepEqual(schema.schema.opaque,{value:1});
  ok('convert','--input',schemaOut,'--to','pack','--output',schemaDir);
  ok('restore-original','--input',schemaDir,'--output',schemaRestore);
  assert.deepEqual(await readFile(schemaRestore),schemaBytes);
  const schemaManifest=await readJson(join(schemaDir,'manifest.json'));
  assert.equal(schemaManifest.formatVersion,'0.6.0');assert.deepEqual(schemaManifest.views,[]);
  assert.throws(()=>new ShardedPackReader(schemaManifest,{text:async()=>''}),/unsupported/);
  const noViews=join(temp,'old-no-views.json'),noViewsOut=join(temp,'old-no-views-out.json');
  const noViewsFixture=structuredClone(workspace);delete noViewsFixture.views;await writeFile(noViews,JSON.stringify(noViewsFixture));
  ok('convert','--input',noViews,'--to','workspace','--output',noViewsOut);
  assert.deepEqual((await readJson(noViewsOut)).views,[]);
  const oldZip=join(temp,'old.zip'),newZip=join(temp,'new.zip'),oldZipRestore=join(temp,'old-restored.zip');
  const oldZipBytes=Buffer.from(exportPackArchive(workspace,{preserveEmptyResources:true}));await writeFile(oldZip,oldZipBytes);
  ok('convert','--input',oldZip,'--to','archive','--output',newZip);
  ok('restore-original','--input',newZip,'--output',oldZipRestore);assert.deepEqual(await readFile(oldZipRestore),oldZipBytes);
  const collision=join(temp,'collision.json'),collisionOut=join(temp,'collision-out.json'),collisionRestore=join(temp,'collision-restore.json');
  const collisionBytes=Buffer.from(JSON.stringify({...workspace,exchange:{legacy:'retain'},customRoot:{value:3}}));await writeFile(collision,collisionBytes);
  ok('convert','--input',collision,'--to','workspace','--output',collisionOut);
  const collisionResult=await readJson(collisionOut);assert.deepEqual(collisionResult.exchange.displacedRoot,{exchange:{legacy:'retain'}});
  assert.deepEqual(collisionResult.customRoot,{value:3});ok('restore-original','--input',collisionOut,'--output',collisionRestore);
  assert.deepEqual(await readFile(collisionRestore),collisionBytes);
  assert.match(run('convert','--input',collision,'--to','workspace','--output',join(temp,'invalid-loss.json'),'--allow-loss').error,/--allow-loss requires --version 1/);

  const source=join(temp,'old.json'),legacyDir=join(temp,'legacy');
  await writeFile(source,JSON.stringify(workspace));
  ok('convert','--input',source,'--to','pack','--output',legacyDir,'--version','1');
  await mkdir(join(legacyDir,'evidence','empty'),{recursive:true});
  const binary=Buffer.from([0,255,128,1]);await writeFile(join(legacyDir,'evidence','letter.bin'),binary);
  const manifestPath=join(legacyDir,'manifest.json'),oldManifest=await readJson(manifestPath);
  oldManifest.extraMetadata={provenance:'keep',list:[3,2,1]};await writeFile(manifestPath,JSON.stringify(oldManifest,null,1)+'\n');
  const sourceTree=await tree(legacyDir);
  const portable=join(temp,'portable.json'),zip=join(temp,'archive.zip'),v2dir=join(temp,'v2dir'),round=join(temp,'round.json'),restored=join(temp,'restored');
  ok('convert','--input',legacyDir,'--to','workspace','--output',portable);
  const draft=await readJson(portable);draft.extension={untouched:['x','y']};draft.contextVersions=[previous];
  const editedWorkspace=join(temp,'add-history.json');await writeFile(editedWorkspace,JSON.stringify(draft));
  ok('convert','--input',editedWorkspace,'--to','archive','--output',zip);
  const zipBytes=await readFile(zip);
  assert.throws(()=>importPackArchive(zipBytes),/unsupported|invalid archive/);
  ok('convert','--input',zip,'--to','pack','--output',v2dir);
  ok('convert','--input',v2dir,'--to','workspace','--output',round);
  const result=await readJson(round);
  for(const key of ['schema','records','relations','sources','views','contexts','contextVersions','extension'])assert.deepEqual(result[key],draft[key],key);
  assert.throws(()=>importPack(result),/unsupported package/);
  assert.deepEqual(await readFile(join(v2dir,'evidence','letter.bin')),binary);
  assert.equal((await stat(join(v2dir,'evidence','empty'))).isDirectory(),true);
  const newManifest=await readJson(join(v2dir,'manifest.json'));
  assert.deepEqual(newManifest.extraMetadata,oldManifest.extraMetadata);
  assert.deepEqual(newManifest.views,oldManifest.views);
  assert.equal(newManifest.formatVersion,'0.6.0');
  ok('restore-original','--input',v2dir,'--output',restored);
  assert.deepEqual(await tree(restored),sourceTree,'original manifest, file bytes, paths and empty directories');

  const altered=structuredClone(result);altered.records[0].fields.name='编辑副本';altered.views[0].mappings[0].to='z';altered.views.reverse();
  const alteredJson=join(temp,'altered.json'),alteredDir=join(temp,'altered-dir'),alteredRound=join(temp,'altered-round.json'),alteredOriginal=join(temp,'altered-original');
  await writeFile(alteredJson,JSON.stringify(altered));
  ok('convert','--input',alteredJson,'--to','pack','--output',alteredDir);
  ok('validate-index','--pack',alteredDir);
  ok('convert','--input',alteredDir,'--to','workspace','--output',alteredRound);
  const checked=await readJson(alteredRound);
  assert.deepEqual(checked.records,altered.records);assert.deepEqual(checked.views,altered.views);assert.deepEqual(checked.contextVersions,[previous]);
  assert.deepEqual(await readFile(join(alteredDir,'evidence','letter.bin')),binary);
  assert.deepEqual(await readFile(join(alteredDir,'data','sources','all.jsonl')),await readFile(join(v2dir,'data','sources','all.jsonl')));
  ok('restore-original','--input',alteredDir,'--output',alteredOriginal);assert.deepEqual(await tree(alteredOriginal),sourceTree);
  const externallyEdited=join(temp,'externally-edited'),externalJson=join(temp,'external.json'),externalRound=join(temp,'external-dir'),externalRestore=join(temp,'external-original');
  await cp(v2dir,externallyEdited,{recursive:true});
  const changedBinary=Buffer.from([9,8,7,0,255]);await writeFile(join(externallyEdited,'evidence','letter.bin'),changedBinary);
  await writeFile(join(externallyEdited,'evidence','new.bin'),Buffer.from([32,0,9]));
  await mkdir(join(externallyEdited,'fresh','empty'),{recursive:true});
  ok('convert','--input',externallyEdited,'--to','workspace','--output',externalJson);
  ok('convert','--input',externalJson,'--to','pack','--output',externalRound);
  assert.deepEqual(await readFile(join(externalRound,'evidence','letter.bin')),changedBinary);
  assert.deepEqual(await readFile(join(externalRound,'evidence','new.bin')),Buffer.from([32,0,9]));
  assert.equal((await stat(join(externalRound,'fresh','empty'))).isDirectory(),true);
  ok('restore-original','--input',externalRound,'--output',externalRestore);assert.deepEqual(await tree(externalRestore),sourceTree);
  const added=structuredClone(result);added.records.push({...added.records[0],id:'c'});
  const addedInput=join(temp,'added.json'),addedDir=join(temp,'added-dir'),addedRound=join(temp,'added-round.json');
  await writeFile(addedInput,JSON.stringify(added));ok('convert','--input',addedInput,'--to','pack','--output',addedDir);
  ok('validate-index','--pack',addedDir);ok('convert','--input',addedDir,'--to','workspace','--output',addedRound);
  assert.deepEqual((await readJson(addedRound)).records,added.records);
  const removed=await readJson(addedRound);removed.records.pop();
  const removedInput=join(temp,'removed.json'),removedDir=join(temp,'removed-dir');
  await writeFile(removedInput,JSON.stringify(removed));ok('convert','--input',removedInput,'--to','pack','--output',removedDir);ok('validate-index','--pack',removedDir);
  const damaged=structuredClone(result);damaged.exchange.origin.files.find(f=>f.path==='evidence/letter.bin').sha256='0'.repeat(64);
  const damagedInput=join(temp,'damaged.json'),damagedOutput=join(temp,'damaged-pack');await writeFile(damagedInput,JSON.stringify(damaged));
  assert.match(run('convert','--input',damagedInput,'--to','pack','--output',damagedOutput).error,/checksum mismatch: evidence\/letter.bin/);assert.equal(await exists(damagedOutput),false);
  await assert.rejects(()=>decodeWorkspaceV2(JSON.stringify(damaged)),/checksum mismatch/);

  for(const [entity,refType] of [['record','record-reference'],['record','source-reference'],['relation','record-reference'],['relation','source-reference']]){
    const fixture=structuredClone(workspace),field='linked',missing=refType==='record-reference'?'missing:record':'missing:source';
    fixture.schema[entity==='record'?'recordTypes':'relationTypes'][0].fields.push({id:field,dataType:refType});
    fixture[entity==='record'?'records':'relations'][0].fields[field]=missing;
    const input=join(temp,`${entity}-${refType}.json`),output=join(temp,`${entity}-${refType}.out`),bytes=Buffer.from(JSON.stringify(fixture));
    await writeFile(input,bytes);const failure=run('convert','--input',input,'--to','archive','--output',output);
    assert.match(failure.error,/找不到来源|dangling (reference|source)/);assert.equal(await exists(output),false);assert.deepEqual(await readFile(input),bytes);
  }
  // 引文资源（sourceVersions / citations）属于 V2 已知资源：workspace JSON、ZIP2、分片目录 0.6.0 均须无损往返。
  const cited=structuredClone(workspace);
  cited.sourceVersions=[{sourceId:'source:letter',versionId:'v1',label:'誊本',pages:[{pageId:'p4',text:'来信正文'}]},
    {sourceId:'source:letter',versionId:'v2',pages:[{pageId:'p5',text:'二次誊本'}]}];
  cited.citations=[{id:'citation:a-letter',target:{kind:'record',id:'a'},
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2},excerpt:'甲乙'},
    originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2}},
    history:[],status:'unverified'}];
  const citedJson=join(temp,'cited.json'),citedZip=join(temp,'cited.zip'),citedDir=join(temp,'cited-dir'),citedRound=join(temp,'cited-round.json');
  await writeFile(citedJson,JSON.stringify(cited));
  ok('convert','--input',citedJson,'--to','archive','--output',citedZip);
  const citedZipRaw=(await decodePackArchiveV2(await readFile(citedZip))).raw;
  assert.deepEqual(citedZipRaw.sourceVersions,cited.sourceVersions,'ZIP2 keeps source versions');
  assert.deepEqual(citedZipRaw.citations,cited.citations,'ZIP2 keeps citations');
  ok('convert','--input',citedZip,'--to','pack','--output',citedDir);
  const citedManifest=await readJson(join(citedDir,'manifest.json'));
  assert.equal(citedManifest.formatVersion,'0.6.0');
  assert.equal(citedManifest.sourceVersions.length,2);assert.equal(citedManifest.citations.length,1);
  for(const path of [...citedManifest.sourceVersions,...citedManifest.citations])assert.ok(await exists(join(citedDir,...path.split('/'))),path);
  assert.deepEqual(JSON.parse(await readFile(join(citedDir,...citedManifest.citations[0].split('/')),'utf8')),cited.citations[0]);
  ok('convert','--input',citedDir,'--to','workspace','--output',citedRound);
  const citedResult=await readJson(citedRound);
  assert.deepEqual(citedResult.sourceVersions,cited.sourceVersions);assert.deepEqual(citedResult.citations,cited.citations);
  // 旧 V1 存档/目录尚不携带引文资源：显式转换必须报告丢失，不得静默丢弃。
  const citedV1=run('convert','--input',citedJson,'--to','archive','--output',join(temp,'cited-v1.zip'),'--version','1');
  assert.equal(citedV1.status,1);assert.match(JSON.stringify(citedV1.losses),/sourceVersions/);assert.match(JSON.stringify(citedV1.losses),/citations/);
  console.log('PASS synthetic schema, empty views, multi-view/history, binary, exact recovery, edits and rejection');
  console.log('PASS citation resources survive workspace JSON / ZIP2 / 0.6.0 directory and are refused as silent V1 loss');

  const examples=['history-of-science','history-seed'].map(name=>({name,input:join(root,'domain-packs',name)}));
  if(process.env.MAILUO_V04_FIXTURE)examples.push({name:'v04-repository-fixture-migration',input:resolve(process.env.MAILUO_V04_FIXTURE)});
  for(const {name,input} of examples){
    const before=await tree(input),a=join(temp,`${name}.json`),b=join(temp,`${name}.zip`),c=join(temp,`${name}-dir`),d=join(temp,`${name}-again.json`),e=join(temp,`${name}-original`);
    ok('convert','--input',input,'--to','workspace','--output',a);
    ok('convert','--input',a,'--to','archive','--output',b);
    ok('convert','--input',b,'--to','pack','--output',c);
    ok('convert','--input',c,'--to','workspace','--output',d);
    ok('restore-original','--input',c,'--output',e);
    const first=await readJson(a),last=await readJson(d);
    for(const key of ['id','schema','records','relations','sources','views','contexts','contextVersions','organization'])assert.deepEqual(last[key],first[key],`${name}: ${key}`);
    assert.deepEqual(await tree(e),before,`${name}: complete original tree`);
    assert.deepEqual(await tree(input),before,`${name}: input remains unchanged`);
    const copied=await tree(c);
    for(const [path,digest] of Object.entries(before.files))if(path!=='manifest.json')assert.equal(copied.files[path],digest,`${name}: editable copy ${path}`);
    if(name==='v04-repository-fixture-migration'){
      assert.equal(before.files['migration/source-v04.json'],hash(await readFile(join(root,'tests/fixtures/v04_atlas_data.json'))));
      assert.ok(before.files['migration/id-map.json']);assert.ok(before.files['migration-report.json']);
      const report=await readJson(join(e,'migration-report.json'));assert.equal(report.productionOriginVerified,false);
    }
    if(name==='history-seed'){
      const ambiguous=structuredClone(first);ambiguous.records.push({...ambiguous.records[0],id:'p07:new-record'});
      const badInput=join(temp,'ambiguous.json'),badOutput=join(temp,'ambiguous-pack');await writeFile(badInput,JSON.stringify(ambiguous));
      assert.match(run('convert','--input',badInput,'--to','pack','--output',badOutput).error,/new record p07:new-record has no unambiguous shard location/);
      assert.equal(await exists(badOutput),false);
    }
    console.log(`PASS ${name}: ${first.records.length} records, ${first.relations.length} relations, ${first.sources.length} sources, ${first.views.length} views; ${Object.keys(before.files).length} original files`);
  }
}finally{await rm(temp,{recursive:true,force:true});}
