import assert from 'node:assert/strict';
import {spawnSync,execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,readdir,realpath,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {decodeWorkspaceV2,migrateWorkspaceV2ToV3,importWorkspaceJson} from '../../dist/package-io/src/index.js';
import {prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';
import {createWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const edit=join(root,'tools/workspace-edit.mjs'),pack=join(root,'tools/workspace-pack.mjs');
const exec=promisify(execFile);
const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-edit-v2-')),actualTemp=await realpath(temp);
assert.equal(dirname(actualTemp),tempBase);assert.ok(basename(actualTemp).startsWith('mailuo-edit-v2-'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const descriptor=(path,value)=>{const bytes=Buffer.from(value);return {path,size:bytes.length,sha256:hash(bytes),base64:bytes.toString('base64')};};
const manifest=descriptor('manifest.json','{"format":"mailuo-pack"}\n'),binary=descriptor('evidence/letter.bin',Buffer.from([0,255,13,10]));
const context={format:'mailuo-research-context',formatVersion:'0.1',context:{id:'context:test',typeId:'research.context',label:'Test',focusRecordIds:['a'],macroAnchorIds:['a','b'],sourceIds:['source:1'],status:'draft',author:'author',version:2,createdAt:'2025-01-01',updatedAt:'2025-01-02',revisionHistory:[{revision:1,author:'author',at:'2025-01-01',summary:'created',ops:1,opaqueRevision:{retain:true}}],opaqueContext:{retain:true}},sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[],opaqueDocument:{retain:true}};
const previous=structuredClone(context);previous.context.version=1;previous.context.label='Earlier';
const base={format:'mailuo-workspace',formatVersion:'0.5.2',id:'v2-test',
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string',required:true,opaqueField:{retain:true}}],opaqueType:{retain:true}}],relationTypes:[{id:'letter',version:1,roles:{author:{min:1},recipient:{min:1}},fields:[]}],opaqueSchema:{retain:true}},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲'},revision:1,legacy:{identity:'keep'},extension:{retain:true}},{id:'b',typeId:'person',schemaVersion:1,fields:{name:'乙'},revision:1}],
  relations:[{id:'r',typeId:'letter',schemaVersion:1,roles:{author:['a'],recipient:['b']},fields:{},revision:1,opaqueRelation:{retain:true}}],
  sources:[{id:'source:1',title:'来信',evidence_level:'transcription',metadata:{url:'original',extra:'keep'}}],
  views:[{id:'v2',positions:{a:{x:1,y:2,opaquePosition:'keep'}},opaqueView:{retain:true}},{id:'v1',positions:{b:{x:3,y:4}}}],
  contexts:[context],contextVersions:[previous],
  sourceVersions:[{sourceId:'source:1',versionId:'v1',pages:[{pageId:'p1',text:'甲乙'}]}],
  citations:[{id:'citation:1',target:{kind:'record',id:'a'},locator:{sourceId:'source:1',versionId:'v1',pageId:'p1'},status:'unverified',history:[]}],
  opaqueRoot:{retain:[null,1,'x']},exchange:{format:'mailuo-exchange',version:1,origin:{kind:'directory',directories:['evidence','empty'],files:[manifest,binary],manifestSha256:manifest.sha256}}};
const nextContext=structuredClone(context);nextContext.context.version=3;nextContext.context.label='Changed';
delete nextContext.opaqueDocument;delete nextContext.context.opaqueContext;delete nextContext.context.revisionHistory[0].opaqueRevision;
const operations=[
  {type:'record.upsert',expectedRevision:1,value:{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲改'}}},
  {type:'source.upsert',value:{id:'source:1',title:'来信修订',metadata:{url:'new'}}},
  {type:'view.edit',viewId:'v2',operations:[{type:'position.set',id:'a',x:8,y:9}]},
  {type:'context.upsert',expectedVersion:2,document:nextContext},
];
function run(command,...args){
  const result=spawnSync(process.execPath,[command,...args],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024});
  let body;try{body=JSON.parse(result.status===0?result.stdout:result.stderr);}catch{throw Error(`CLI ${result.status}: ${result.stdout} ${result.stderr}`);}
  return {status:result.status,...body};
}
function ok(command,...args){const result=run(command,...args);assert.equal(result.status,0,JSON.stringify(result));return result;}
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const exists=async path=>{try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
async function tree(path){
  const entries={};
  async function visit(base=''){for(const item of await readdir(join(path,base),{withFileTypes:true})){
    const rel=base?`${base}/${item.name}`:item.name;
    if(item.isDirectory()){entries[rel+'/']='directory';await visit(rel);}else entries[rel]=hash(await readFile(join(path,...rel.split('/'))));
  }}
  await visit();return entries;
}
const readHistory=async dir=>(await createNodeWorkspaceHistoryStore(dir).inspect()).inspection;
const canonical=v=>Array.isArray(v)?`[${v.map(canonical).join(',')}]`:v&&typeof v==='object'?`{${Object.keys(v).sort().map(key=>`${JSON.stringify(key)}:${canonical(v[key])}`).join(',')}}`:JSON.stringify(v);
const reseal=envelope=>{envelope.checksum=createHash('sha256').update(canonical(envelope.state)).digest('hex');return envelope;};
const mapWorkspaces=(value,edit)=>{if(!value||typeof value!=='object')return;if(value.workspace&&typeof value.workspace==='object')edit(value.workspace);if(typeof value.formatVersion==='string'&&Array.isArray(value.views))edit(value);for(const child of Object.values(value))mapWorkspaces(child,edit);};
try{
  const input=join(temp,'base.json'),ops=join(temp,'ops.json'),output=join(temp,'result.json');
  const baseBytes=Buffer.from(JSON.stringify(base,null,2));await writeFile(input,baseBytes);await writeFile(ops,JSON.stringify(operations));
  assert.throws(()=>importWorkspaceJson(baseBytes.toString(),'old'),/unsupported package/);
  assert.throws(()=>prepareWorkspaceBatch(base,operations),/unsupported package/,'old command engine rejects V2');
  const preview=ok(edit,'preview','--workspace',input,'--operations',ops);
  assert.deepEqual(preview.changes.map(item=>item.kind),['record','source','view','context']);
  assert.equal(await exists(output),false);assert.deepEqual(await readFile(input),baseBytes);
  const applied=ok(edit,'apply','--workspace',input,'--operations',ops,'--output',output);
  assert.deepEqual(applied.changes,preview.changes);
  const saved=await json(output);await decodeWorkspaceV2(JSON.stringify(saved));
  assert.equal(saved.formatVersion,'0.5.2');assert.equal(saved.records[0].fields.name,'甲改');
  assert.deepEqual(saved.records[0].legacy,base.records[0].legacy);assert.deepEqual(saved.records[0].extension,base.records[0].extension);
  assert.deepEqual(saved.sources[0].metadata,{url:'new',extra:'keep'});assert.equal(saved.sources[0].evidence_level,'transcription');
  assert.deepEqual(saved.views[0].positions.a,{x:8,y:9,opaquePosition:'keep'});assert.deepEqual(saved.views.map(item=>item.id),['v2','v1']);
  assert.deepEqual(saved.contexts[0].opaqueDocument,{retain:true});assert.deepEqual(saved.contexts[0].context.opaqueContext,{retain:true});
  assert.deepEqual(saved.contexts[0].context.revisionHistory[0].opaqueRevision,{retain:true});
  assert.deepEqual(saved.contextVersions.map(item=>item.context.version),[1,2,3]);
  for(const key of ['schema','relations','sourceVersions','citations','opaqueRoot','exchange'])assert.deepEqual(saved[key],base[key],key);
  assert.deepEqual(await readFile(input),baseBytes);
  assert.equal(run(edit,'apply','--workspace',input,'--operations',ops,'--output',output).status,1);
  assert.deepEqual(await json(output),saved);
  const migrationOps=join(temp,'schema-ops.json'),migrationOut=join(temp,'schema-out.json');
  await writeFile(migrationOps,JSON.stringify([{type:'schema.migrate',value:{next:{id:'person',version:2,fields:[{id:'name',dataType:'string',required:true}]}}}]));
  ok(edit,'apply','--workspace',input,'--operations',migrationOps,'--output',migrationOut);
  const migrated=await json(migrationOut);
  assert.deepEqual(migrated.schema.recordTypes[0].opaqueType,{retain:true});
  assert.deepEqual(migrated.schema.recordTypes[0].fields[0].opaqueField,{retain:true});
  assert.deepEqual(migrated.exchange,base.exchange);assert.deepEqual(migrated.sourceVersions,base.sourceVersions);assert.deepEqual(migrated.citations,base.citations);
  const extraValidation=structuredClone(base);extraValidation.schema.recordTypes[0].fields[0].validation={minLength:1,opaqueRule:{retain:true}};
  const guardedInput=join(temp,'guarded-schema.json'),guardedOut=join(temp,'guarded-schema-out.json');await writeFile(guardedInput,JSON.stringify(extraValidation));
  assert.match(run(edit,'apply','--workspace',guardedInput,'--operations',migrationOps,'--output',guardedOut).error,/opaque data that cannot be preserved/);
  assert.equal(await exists(guardedOut),false);

  const baseV3=await migrateWorkspaceV2ToV3(base),savedV3=await migrateWorkspaceV2ToV3(saved),inputV3=join(temp,'base-v3.json');
  await writeFile(inputV3,JSON.stringify(baseV3));
  const invalid=structuredClone(base);invalid.exchange.origin.files[1].sha256='0'.repeat(64);
  const bad=join(temp,'bad.json'),badOutput=join(temp,'bad-output.json'),badStore=join(temp,'bad-store'),badV3=join(temp,'bad-v3.json');
  await writeFile(bad,JSON.stringify(invalid));
  const invalidV3=structuredClone(baseV3);invalidV3.exchange.origin.files[1].sha256='0'.repeat(64);await writeFile(badV3,JSON.stringify(invalidV3));
  assert.match(run(edit,'preview','--workspace',bad,'--operations',ops).error,/checksum mismatch: evidence\/letter.bin/);
  assert.match(run(edit,'apply','--workspace',bad,'--operations',ops,'--output',badOutput).error,/checksum mismatch/);assert.equal(await exists(badOutput),false);
  assert.match(run(edit,'store','init','--store',badStore,'--workspace',badV3).error,/checksum mismatch/);assert.equal(await exists(badStore),false);
  const duplicate=join(temp,'duplicate.json');await writeFile(duplicate,JSON.stringify(base).replace('"formatVersion":"0.5.2"','"formatVersion":"0.5.2","formatVersion":"0.5.2"'));
  assert.match(run(edit,'preview','--workspace',duplicate,'--operations',ops).error,/duplicate JSON key/);
  const downgrade=join(temp,'duplicate-downgrade.json');await writeFile(downgrade,JSON.stringify(base).replace('"formatVersion":"0.5.2"','"formatVersion":"0.5.2","formatVersion":"0.5.1"'));
  assert.match(run(edit,'preview','--workspace',downgrade,'--operations',ops).error,/duplicate JSON key/);
  const duplicateOps=join(temp,'duplicate-ops.json');
  await writeFile(duplicateOps,JSON.stringify(operations).replace('"name":"甲改"','"name":"甲改","name":"乙"'));
  assert.match(run(edit,'preview','--workspace',input,'--operations',duplicateOps).error,/duplicate JSON key/);
  const precisionOps=join(temp,'precision-ops.json');
  await writeFile(precisionOps,JSON.stringify(operations).replace('"x":8','"x":9007199254740993'));
  assert.match(run(edit,'preview','--workspace',input,'--operations',precisionOps).error,/number cannot be preserved/);
  const utf=join(temp,'invalid-utf.json'),goodBuffer=Buffer.from(JSON.stringify(base)),marker=goodBuffer.indexOf(Buffer.from('opaqueRoot'));
  const damagedBytes=Buffer.concat([goodBuffer.subarray(0,marker),Buffer.from([255]),goodBuffer.subarray(marker+1)]);await writeFile(utf,damagedBytes);
  assert.match(run(edit,'preview','--workspace',utf,'--operations',ops).error,/invalid UTF-8/);
  const unknown=join(temp,'unknown.json');await writeFile(unknown,JSON.stringify({...base,formatVersion:'99.0.0'}));
  assert.match(run(edit,'preview','--workspace',unknown,'--operations',ops).error,/unsupported package/);

  const store=join(temp,'store');
  assert.equal(ok(edit,'store','init','--store',store,'--workspace',inputV3).revision,0);
  assert.equal(ok(edit,'store','preview','--store',store,'--expect-revision','0','--operations',ops).changes.length,4);
  assert.match(run(edit,'store','preview','--store',store,'--expect-revision','0','--operations',duplicateOps).error,/duplicate JSON key/);
  if(process.env.MAILUO_PREV_EDIT){
    const previousEdit=resolve(process.env.MAILUO_PREV_EDIT),oldOutput=join(temp,'old-cannot-write.json');
    assert.match(run(previousEdit,'preview','--workspace',input,'--operations',ops).error,/unsupported package/);
    assert.match(run(previousEdit,'apply','--workspace',input,'--operations',ops,'--output',oldOutput).error,/unsupported package/);
    assert.match(run(previousEdit,'store','apply','--store',store,'--expect-revision','0','--request-id','old','--operations',ops).error,/unsupported package/);
    assert.equal(await exists(oldOutput),false);assert.equal((await readdir(store)).length,1);
    // The legacy checkpoint command copies a generation without importing it.
    // It can append metadata to a V2 store while leaving the workspace value unchanged.
    const compatibilityStore=join(temp,'old-checkpoint-store');
    ok(edit,'store','init','--store',compatibilityStore,'--workspace',input);
    const checkpoint=run(previousEdit,'store','checkpoint','--store',compatibilityStore,'--expect-revision','0','--request-id','old-checkpoint','--name','before');
    assert.equal(checkpoint.status,0,JSON.stringify(checkpoint));
    assert.deepEqual((await readWorkspaceStore(compatibilityStore)).workspace,base);
    assert.match(run(previousEdit,'store','restore','--store',compatibilityStore,'--expect-revision','1','--request-id','old-restore','--name','before').error,/unsupported package/);
    console.log('PASS legacy editor rejects V2 edits; legacy checkpoint can append unchanged V2 workspace');
  }
  const committed=ok(edit,'store','apply','--store',store,'--expect-revision','0','--request-id','first','--operations',ops);
  assert.equal(committed.revision,1);assert.deepEqual((await readHistory(store)).workspace,savedV3);
  assert.equal(ok(edit,'store','apply','--store',store,'--expect-revision','0','--request-id','first','--operations',ops).replayed,true);
  assert.match(run(edit,'store','preview','--store',store,'--expect-revision','0','--operations',ops).error,/workspace changed|history preview is stale/);
  assert.equal(ok(edit,'store','checkpoint','--store',store,'--expect-revision','1','--request-id','checkpoint','--name','saved').revision,1);
  const generation=join(store,'0000000000000002.json'),generationBytes=await readFile(generation),tampered=JSON.parse(generationBytes);
  const tamperedState=JSON.parse(tampered.serialized);mapWorkspaces(tamperedState.state,workspace=>{if(workspace.exchange?.origin?.files?.[1])workspace.exchange.origin.files[1].base64='AA==';});tampered.serialized=JSON.stringify(reseal(tamperedState));await writeFile(generation,JSON.stringify(tampered));
  assert.match(run(edit,'store','show','--store',store).error,/size mismatch: evidence\/letter.bin/);
  assert.match(run(edit,'store','apply','--store',store,'--expect-revision','1','--request-id','bad','--operations',ops).error,/size mismatch/);
  assert.equal((await readdir(store)).length,3);await writeFile(generation,generationBytes);
  const wrongVersion=JSON.parse(generationBytes),wrongState=JSON.parse(wrongVersion.serialized);mapWorkspaces(wrongState.state,workspace=>{workspace.formatVersion='0.4.0';});wrongVersion.serialized=JSON.stringify(reseal(wrongState));await writeFile(generation,JSON.stringify(wrongVersion));
  assert.match(run(edit,'store','show','--store',store).error,/generation version mismatch|unsupported|formatVersion|0\.4/);await writeFile(generation,generationBytes);
  assert.equal(ok(edit,'store','restore','--store',store,'--expect-revision','1','--request-id','restore','--name','saved').revision,1);
  assert.deepEqual((await readHistory(store)).workspace,savedV3);
  const invalidValue=structuredClone(baseV3);invalidValue.opaqueRoot.missing=undefined;
  await assert.rejects(()=>createWorkspaceStore(join(temp,'undefined-store'),invalidValue),/cannot be preserved|not a JSON value/);
  assert.equal(await exists(join(temp,'undefined-store')),false);

  const concurrent=join(temp,'concurrent'),concurrentInput=join(temp,'concurrent.json');await writeFile(concurrentInput,JSON.stringify(baseV3));ok(edit,'store','init','--store',concurrent,'--workspace',concurrentInput);
  const opA=[{type:'record.upsert',expectedRevision:1,value:{...base.records[0],fields:{name:'A'}}}];
  const opB=[{type:'record.upsert',expectedRevision:1,value:{...base.records[1],fields:{name:'B'}}}];
  const opAFile=join(temp,'race-a.json'),opBFile=join(temp,'race-b.json');await writeFile(opAFile,JSON.stringify(opA));await writeFile(opBFile,JSON.stringify(opB));
  const race=(id,file)=>exec(process.execPath,[edit,'store','apply','--store',concurrent,'--expect-revision','0','--request-id',id,'--operations',file],{cwd:root});
  const races=await Promise.allSettled([race('a',opAFile),race('b',opBFile)]);
  assert.equal(races.filter(item=>item.status==='fulfilled').length,1);assert.equal(races.filter(item=>item.status==='rejected').length,1);
  assert.equal((await readHistory(concurrent)).revision,1);
  assert.equal((await readdir(concurrent)).length,2);
  console.log('PASS V2 preview/apply, opaque and citation retention, source integrity, CAS, replay and checkpoint');

  for(const name of ['history-of-science','history-seed']){
    const source=join(root,'domain-packs',name),before=await tree(source),workspace=join(temp,`${name}.json`),out=join(temp,`${name}-edited.json`),restored=join(temp,`${name}-restored`),file=join(temp,`${name}-ops.json`);
    ok(pack,'convert','--input',source,'--to','workspace','--output',workspace);
    const current=await json(workspace),record=current.records.find(item=>typeof item.fields?.name==='string');
    assert.ok(record,`${name}: suitable real record`);
    const positionView=current.views[0],positionId=Object.keys(positionView.positions)[0],position=positionView.positions[positionId];
    const operation=[{type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:{...record.fields,name:record.fields.name+'（测试副本）'}}},
      {type:'view.edit',viewId:positionView.id,operations:[{type:'position.set',id:positionId,x:position.x+1,y:position.y}]}];
    await writeFile(file,JSON.stringify(operation));
    ok(edit,'preview','--workspace',workspace,'--operations',file);
    ok(edit,'apply','--workspace',workspace,'--operations',file,'--output',out);
    const realStore=join(temp,`${name}-store`),workspaceV3=join(temp,`${name}-v3.json`);
    await writeFile(workspaceV3,JSON.stringify(await migrateWorkspaceV2ToV3(current)));
    ok(edit,'store','init','--store',realStore,'--workspace',workspaceV3);
    ok(edit,'store','apply','--store',realStore,'--expect-revision','0','--request-id','real-edit','--operations',file);
    const edited=await json(out);assert.equal(edited.records.find(item=>item.id===record.id).fields.name,record.fields.name+'（测试副本）');
    assert.deepEqual((await readHistory(realStore)).workspace,await migrateWorkspaceV2ToV3(edited));
    for(const key of ['exchange','relations','sources','schema','contexts','contextVersions','sourceVersions','citations'])assert.deepEqual(edited[key],current[key],`${name}: ${key}`);
    assert.deepEqual(edited.views.map(item=>item.id),current.views.map(item=>item.id));
    ok(pack,'restore-original','--input',out,'--output',restored);assert.deepEqual(await tree(restored),before);
    assert.deepEqual(await tree(source),before);
    console.log(`PASS ${name}: V2 record/view edit and complete source restoration`);
  }
}finally{await rm(actualTemp,{recursive:true,force:true});}
