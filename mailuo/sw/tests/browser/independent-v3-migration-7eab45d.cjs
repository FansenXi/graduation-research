'use strict';

// Exercises real files and CLI processes; the expected identities and fields are specified here.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const candidate=path.resolve(process.env.MAILUO_PRODUCT_SW||'../../../_qa_pr99_7eab/mailuo/sw');
const old=path.resolve(process.env.MAILUO_OLD_SW||'../../../_qa_layers593/mailuo/sw');
const root=path.resolve(process.env.MAILUO_EVIDENCE||'../../../mailuo/docs/acceptance/independent-v3-migration-7eab45d');
fs.mkdirSync(root,{recursive:true});
const out=fs.mkdtempSync(path.join(root,'run-'));
const save=(name,value)=>fs.writeFileSync(path.join(out,name),JSON.stringify(value,null,2));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const disk=name=>path.join(out,name);
const entry=(name,bytes)=>({path:name,size:bytes.length,sha256:hash(bytes),base64:bytes.toString('base64')});
const manifest=entry('manifest.json',Buffer.from('{"fixture":"independent"}'));
const attachment=entry('assets/original.bin',Buffer.from([0,17,127,128,238,255]));
const source={format:'mailuo-workspace',formatVersion:'0.5.2',id:'qa:original',
  schema:{recordTypes:[{id:'qa.person',version:1,label:'人物',fields:[{id:'name',dataType:'string',required:true}]}],
    relationTypes:[{id:'qa.letter',version:1,label:'通信',roles:{sender:{min:1,max:1},recipient:{min:1,max:1},author:{min:1,max:1}},
      fields:[{id:'alias',dataType:'string'},{id:'source_id',dataType:'source-reference'}]}]},
  records:[{id:'qa:a',typeId:'qa.person',schemaVersion:1,fields:{name:'甲'}},
    {id:'qa:b',typeId:'qa.person',schemaVersion:1,fields:{name:'乙'}},
    {id:'qa:c',typeId:'qa.person',schemaVersion:1,fields:{name:'丙'}}],
  relations:[{id:'qa:letter',typeId:'qa.letter',schemaVersion:1,roles:{sender:['qa:a'],recipient:['qa:b'],author:['qa:a']},fields:{alias:'合成书信',source_id:'qa:s1'}}],
  sources:[{id:'qa:s1',title:'原始来源'},{id:'qa:s2',title:'补充来源'}],
  sourceVersions:[{sourceId:'qa:s1',versionId:'v1',label:'原始版本',pages:[{pageId:'p1',text:'原始引文正文'}]}],
  citations:[{id:'qa:citation:old',target:{kind:'relation',id:'qa:letter'},
    locator:{sourceId:'qa:s1',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'原始'},
    originalLocator:{sourceId:'qa:s1',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'原始'},status:'unverified'}],
  views:[{id:'qa:view',label:'合成视图',positions:{'qa:a':{x:7,y:8,vendor:{keep:['extra',null]}}}}],
  exchange:{format:'mailuo-exchange',version:1,directory:{kind:'directory',directories:['assets'],files:[manifest,attachment],manifestSha256:manifest.sha256}},
  extension:{keep:['opaque',null]}};
const operations=[{type:'record.delete-linked',id:'qa:b',expectedRevision:0},
  {type:'source.version.upsert',value:{sourceId:'qa:s2',versionId:'v2',pages:[{pageId:'p2',text:'新证据正文'}]}},
  {type:'citation.set',value:{id:'qa:citation:new',target:{kind:'relation',id:'qa:letter'},
    locator:{sourceId:'qa:s2',versionId:'v2',pageId:'p2',range:{start:0,end:3},excerpt:'新证据'},status:'unverified'}}];
const log=[];
function run(program,args,ok=true,cwd=candidate){
  const r=spawnSync(process.execPath,[program,...args],{cwd,encoding:'utf8',timeout:30000});
  log.push({cwd,program,args,status:r.status,stdout:r.stdout,stderr:r.stderr,error:r.error?.message});save('commands.json',log);
  if(ok)assert.equal(r.status,0,`${program}: ${r.stderr} ${r.stdout}`);
  else assert.notEqual(r.status,0,`${program} unexpectedly succeeded`);
  return r;
}
async function main(){
  save('source-v2.json',source);save('mixed-operations.json',operations);
  const sourceHash=hash(fs.readFileSync(disk('source-v2.json')));
  run('tools/workspace-pack.mjs',['convert','--input',disk('source-v2.json'),'--to','archive','--version','2','--output',disk('original-v2.zip')]);
  const original=fs.readFileSync(disk('original-v2.zip')),originalHash=hash(original);
  run('tools/workspace-pack.mjs',['convert','--input',disk('original-v2.zip'),'--to','archive','--version','3','--output',disk('migrated-v3.zip')]);
  assert.equal(hash(fs.readFileSync(disk('original-v2.zip'))),originalHash);
  run('tools/workspace-pack.mjs',['convert','--input',disk('original-v2.zip'),'--to','archive','--version','3','--output',disk('original-v2.zip')],false);
  assert.equal(hash(fs.readFileSync(disk('original-v2.zip'))),originalHash,'in-place conversion must preserve source');
  fs.writeFileSync(disk('occupied.zip'),'do not replace');
  run('tools/workspace-pack.mjs',['convert','--input',disk('original-v2.zip'),'--to','archive','--version','3','--output',disk('occupied.zip')],false);
  assert.equal(fs.readFileSync(disk('occupied.zip'),'utf8'),'do not replace');
  run('tools/workspace-pack.mjs',['convert','--input',disk('migrated-v3.zip'),'--to','workspace','--version','2','--output',disk('old-reader-result.json')],false,old);
  assert.equal(fs.existsSync(disk('old-reader-result.json')),false);
  const io=await import(pathToFileURL(path.join(candidate,'dist/package-io/src/index.js')).href);
  const oldio=await import(pathToFileURL(path.join(old,'dist/package-io/src/index.js')).href);
  const archive=fs.readFileSync(disk('migrated-v3.zip'));
  await assert.rejects(oldio.decodePackArchiveV2(archive));
  const baseline=(await oldio.decodePackArchiveV2(original)).raw;
  assert.deepEqual({...baseline,exchange:source.exchange},source,'original archive content before migration');
  assert.deepEqual(baseline.exchange.directory,source.exchange.directory);
  assert.equal(baseline.exchange.origin.sha256,sourceHash,'V2 pack retains the input JSON origin');
  const migrated=(await io.decodePackArchiveV3(archive)).raw;
  assert.deepEqual({...migrated,formatVersion:'0.5.2'},baseline,'migration must preserve the original V2 archive payload');
  run('tools/workspace-pack.mjs',['convert','--input',disk('migrated-v3.zip'),'--to','workspace','--version','3','--output',disk('migrated-v3.json')]);
  const migratedJson=JSON.parse(fs.readFileSync(disk('migrated-v3.json')));assert.deepEqual(migratedJson,migrated);
  const preview=run('tools/workspace-edit.mjs',['preview','--workspace',disk('migrated-v3.json'),'--operations',disk('mixed-operations.json')]);
  const previewResult=JSON.parse(preview.stdout);save('preview.json',previewResult);
  assert.equal(previewResult.deletionPreviews[0].canCommit,true);
  run('tools/workspace-edit.mjs',['apply','--workspace',disk('migrated-v3.json'),'--operations',disk('mixed-operations.json'),'--output',disk('pending-v3.json')]);
  const pending=JSON.parse(fs.readFileSync(disk('pending-v3.json'))),rel=pending.relations.find(x=>x.id==='qa:letter');
  assert.deepEqual(pending.records.map(x=>x.id),['qa:a','qa:c']);
  assert.deepEqual(rel.roles,{sender:['qa:a'],recipient:[],author:['qa:a']});
  assert.deepEqual(rel.fields,{alias:'合成书信',source_id:'qa:s1'});
  assert.deepEqual(rel.mailuoRelationCompletion,{format:'mailuo-relation-completion',version:1,status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}]});
  assert.deepEqual(pending.sources,source.sources);assert.deepEqual(pending.citations.find(c=>c.id==='qa:citation:old'),source.citations[0]);
  assert.deepEqual(pending.citations.find(c=>c.id==='qa:citation:new'),{...operations[2].value,originalLocator:operations[2].value.locator});
  assert.deepEqual(pending.sourceVersions.find(v=>v.sourceId==='qa:s1'),source.sourceVersions[0]);
  assert.deepEqual(pending.sourceVersions.find(v=>v.sourceId==='qa:s2').pages,[{pageId:'p2',text:'新证据正文'}]);
  assert.deepEqual(pending.views[0].positions['qa:a'],{x:7,y:8,vendor:{keep:['extra',null]}});
  assert.deepEqual(pending.exchange,baseline.exchange);assert.deepEqual(pending.extension,source.extension);
  const batches=await import(pathToFileURL(path.join(candidate,'tools/workspace-batch.mjs')).href);
  const commands=await import(pathToFileURL(path.join(candidate,'dist/workspace-commands/src/index.js')).href);
  const prepared=await batches.prepareAnyWorkspaceBatch(migrated,operations);
  assert.deepEqual(prepared.workspace,pending);assert.deepEqual(prepared.history.before,migrated);assert.deepEqual(prepared.history.after,pending);
  assert.deepEqual(commands.undoNodeDeletion(pending,JSON.parse(JSON.stringify(prepared.history))),migrated);
  assert.deepEqual(commands.redoNodeDeletion(migrated,JSON.parse(JSON.stringify(prepared.history))),pending);
  save('mixed-history.json',prepared.history);
  save('position-operations.json',[{type:'view.edit',viewId:'qa:view',operations:[{type:'position.set',id:'qa:a',x:80,y:90}]}]);
  run('tools/workspace-edit.mjs',['apply','--workspace',disk('pending-v3.json'),'--operations',disk('position-operations.json'),'--output',disk('position-v3.json')]);
  const positioned=JSON.parse(fs.readFileSync(disk('position-v3.json')));
  assert.deepEqual(positioned.views[0].positions['qa:a'],{x:80,y:90,vendor:{keep:['extra',null]}});
  await assert.rejects(io.migrateWorkspaceV3ToV2(pending),/incomplete/i);
  run('tools/workspace-pack.mjs',['convert','--input',disk('pending-v3.json'),'--to','workspace','--version','2','--output',disk('pending-v2.json')],false);
  assert.equal(fs.existsSync(disk('pending-v2.json')),false);
  save('repair-operations.json',[{type:'relation.pending.update',id:'qa:letter',expectedRevision:1,roles:{recipient:['qa:c']}}]);
  run('tools/workspace-edit.mjs',['apply','--workspace',disk('pending-v3.json'),'--operations',disk('repair-operations.json'),'--output',disk('repaired-v3.json')]);
  const repaired=JSON.parse(fs.readFileSync(disk('repaired-v3.json'))),fixed=repaired.relations.find(x=>x.id==='qa:letter');
  assert.deepEqual(fixed.roles,{sender:['qa:a'],recipient:['qa:c'],author:['qa:a']});
  assert.equal(Object.hasOwn(fixed,'mailuoRelationCompletion'),false);assert.deepEqual(repaired.sources,pending.sources);assert.deepEqual(repaired.citations,pending.citations);
  const completedV2=await io.migrateWorkspaceV3ToV2(repaired);assert.equal(completedV2.formatVersion,'0.5.2');
  run('tools/workspace-pack.mjs',['convert','--input',disk('pending-v3.json'),'--to','archive','--version','3','--output',disk('pending-v3.zip')]);
  assert.deepEqual((await io.decodePackArchiveV3(fs.readFileSync(disk('pending-v3.zip')))).raw,pending);
  assert.equal(hash(fs.readFileSync(disk('original-v2.zip'))),originalHash);assert.equal(hash(fs.readFileSync(disk('source-v2.json'))),sourceHash);
  const summary={status:'PASS',candidate,old,sourceSha256:sourceHash,originalV2ArchiveSha256:originalHash,migratedV3ArchiveSha256:hash(archive),
    binaryAttachmentSha256:attachment.sha256,oldReaderRejected:true,inPlaceAndExistingDestinationRejected:true,pendingCannotDowngrade:true,
    completedCanDowngrade:true,mixedUndoRedoRestored:true,preserved:['source IDs','old citation','new citation','position extension','exchange attachment'],
    relationId:'qa:letter',deleted:'qa:b',repairedRecipient:'qa:c'};
  save('summary.json',summary);console.log(JSON.stringify(summary));
}
main().catch(error=>{save('failure.json',{error:String(error.stack||error)});console.error(error);process.exitCode=1;});
