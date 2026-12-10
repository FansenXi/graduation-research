import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {decodeWorkspaceV2,decodePackArchiveV2,importPack,importPackArchive,migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {parseCitation,parseSourceVersions,prepareCitationBatchV2,resolveCitationEvidence,sourceVersionKey} from '../../dist/citation-engine/src/index.js';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),edit=join(root,'tools/workspace-edit.mjs'),pack=join(root,'tools/workspace-pack.mjs');
const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-citation-v2-')),actual=await realpath(temp);
assert.equal(dirname(actual),tempBase);assert.ok(basename(actual).startsWith('mailuo-citation-v2-'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const original=Buffer.from('{"synthetic":"original"}\n');
const base={format:'mailuo-workspace',formatVersion:'0.5.2',id:'synthetic:citation',
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string'}]}],relationTypes:[{id:'letter',version:1,roles:{sender:{min:1},recipient:{min:1}},fields:[]}]},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'甲'}},{id:'b',typeId:'person',schemaVersion:1,fields:{name:'乙'}}],
  relations:[{id:'r1',typeId:'letter',schemaVersion:1,roles:{sender:['a'],recipient:['b']},fields:{}}],
  sources:[{id:'s1',title:'合成来源',evidence_level:'unverified'},{id:'s@v',title:'合成来源二'},{id:'s',title:'合成来源三'}],
  views:[],opaque:{keep:true},exchange:{format:'mailuo-exchange',version:1,origin:{kind:'workspace',name:'original.json',size:original.length,sha256:hash(original),base64:original.toString('base64')}}};
const v1={sourceId:'s1',versionId:'v1',label:'旧版',pages:[{pageId:'p77',text:'甲段\n乙段'}],opaqueVersion:{keep:true}};
const v2={sourceId:'s1',versionId:'v2',label:'换序版',pages:[{pageId:'p77',text:'乙段\n甲段'}]};
const locator=(extra={})=>({sourceId:'s1',versionId:'v1',pageId:'p77',range:{start:0,end:2,opaqueRange:'keep'},excerpt:'甲段',...extra});
const citation={id:'c1',target:{kind:'relation',id:'r1'},locator:locator(),status:'unverified',opaqueCitation:{keep:true}};
function run(command,...args){
  const result=spawnSync(process.execPath,[command,...args],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024});
  let body;try{body=JSON.parse(result.status===0?result.stdout:result.stderr);}catch{throw Error(`CLI ${result.status}: ${result.stdout} ${result.stderr}`);}
  return {status:result.status,...body};
}
function ok(command,...args){const result=run(command,...args);assert.equal(result.status,0,JSON.stringify(result));return result;}
const readJson=async path=>JSON.parse(await readFile(path,'utf8'));
const exists=async path=>{try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};

try{
  await decodeWorkspaceV2(JSON.stringify(base));
  assert.notEqual(sourceVersionKey('s@v','1'),sourceVersionKey('s','v@1'));
  assert.throws(()=>parseSourceVersions([{sourceId:'s1',versionId:'v1'},{sourceId:'s1',versionId:'v1'}]),/duplicate source version/);
  assert.throws(()=>parseSourceVersions([{sourceId:'s1',versionId:'v1',pages:[{pageId:'p',text:'a'},{pageId:'p',text:'b'}]}]),/duplicate page ID/);
  assert.equal(parseCitation(citation).locator.range.opaqueRange,'keep');
  assert.throws(()=>prepareCitationBatchV2({...base,formatVersion:'0.5.1'},[{type:'source.version.upsert',value:v1}]),/require a validated 0.5.2/);
  assert.throws(()=>prepareCitationBatchV2(base,[{type:'citation.set',value:{...citation,status:'verified'}},{type:'source.version.upsert',value:v1}]),/requires an unverified/);

  const first=prepareCitationBatchV2(base,[{type:'source.version.upsert',value:v1},{type:'citation.set',value:citation}]);
  assert.deepEqual(first.changes.map(item=>item.kind),['source-version','citation']);
  assert.deepEqual(base.sourceVersions,undefined);assert.deepEqual(base.citations,undefined);
  assert.equal(first.workspace.citations[0].status,'unverified');
  assert.deepEqual(first.workspace.citations[0].originalLocator,locator());
  assert.throws(()=>prepareCitationBatchV2(first.workspace,[{type:'citation.set',value:citation}]),/already exists/);
  assert.throws(()=>prepareCitationBatchV2(first.workspace,[{type:'source.version.upsert',value:{...v1,pages:[{pageId:'p77',text:'改写'}]}}]),/already has different text/);
  const labelled=prepareCitationBatchV2(first.workspace,[{type:'source.version.upsert',value:{sourceId:'s1',versionId:'v1',label:'备注更新',pages:v1.pages}}]);
  assert.deepEqual(labelled.workspace.sourceVersions[0].opaqueVersion,{keep:true});
  const withV2=prepareCitationBatchV2(first.workspace,[{type:'source.version.upsert',value:v2}]).workspace;
  const before=structuredClone(withV2),evidence=resolveCitationEvidence(withV2.citations[0],withV2.sourceVersions);
  assert.equal(evidence.originalVersion.versionId,'v1');assert.equal(evidence.targetVersionId,'v2');
  assert.equal(evidence.state,'needs-relocation');assert.equal(evidence.check.target.highlight,null);
  assert.deepEqual(evidence.check.target.candidates.ranges,[{start:3,end:5}]);assert.deepEqual(withV2,before,'candidates do not change binding');
  const ambiguous=prepareCitationBatchV2(withV2,[{type:'source.version.upsert',value:{sourceId:'s1',versionId:'v3',pages:[{pageId:'p77',text:'甲段\n乙段\n甲段'}]}}]).workspace;
  const multiple=resolveCitationEvidence(ambiguous.citations[0],ambiguous.sourceVersions);
  assert.equal(multiple.check.target.highlight,null);assert.equal(multiple.check.target.candidates.state,'multiple');
  const chosen=prepareCitationBatchV2(ambiguous,[{type:'citation.reverify',id:'c1',expectedVersionId:'v1',locator:locator({versionId:'v3',range:{start:6,end:8}})}]).workspace;
  assert.deepEqual(resolveCitationEvidence(chosen.citations[0],chosen.sourceVersions).check.target.highlight,{start:6,end:8},'a human-confirmed range remains identifiable even when the excerpt repeats');
  const newLocator=locator({versionId:'v2',range:{start:3,end:5}});
  assert.throws(()=>prepareCitationBatchV2(withV2,[{type:'citation.reverify',id:'c1',expectedVersionId:'v0',locator:newLocator}]),/stale citation version/);
  assert.throws(()=>prepareCitationBatchV2(withV2,[{type:'citation.reverify',id:'c1',expectedVersionId:'v1',locator:locator({versionId:'v2',range:{start:0,end:2}})}]),/does not match/);
  assert.throws(()=>prepareCitationBatchV2(withV2,[{type:'citation.reverify',id:'c1',expectedVersionId:'v1',locator:locator({versionId:'v2',range:{start:3,end:5},excerpt:'乙段'})}]),/excerpt must stay unchanged/);
  const confirmed=prepareCitationBatchV2(withV2,[{type:'citation.reverify',id:'c1',expectedVersionId:'v1',locator:newLocator}]).workspace;
  assert.equal(confirmed.citations[0].status,'verified');assert.equal(confirmed.citations[0].locator.versionId,'v2');
  assert.equal(confirmed.citations[0].originalLocator.versionId,'v1');assert.equal(confirmed.citations[0].history[0].versionId,'v1');
  assert.deepEqual(confirmed.citations[0].history[0].range,locator().range);
  assert.equal(resolveCitationEvidence(confirmed.citations[0],confirmed.sourceVersions).state,'verified');
  assert.throws(()=>prepareCitationBatchV2(confirmed,[{type:'citation.reverify',id:'c1',expectedVersionId:'v2',locator:newLocator}]),/requires expectedLocator/);
  assert.throws(()=>prepareCitationBatchV2(confirmed,[{type:'citation.reverify',id:'c1',expectedVersionId:'v2',expectedLocator:locator(),locator:newLocator}]),/stale citation locator/);
  const misplaced=locator({range:{start:3,end:5}});
  const needsCorrection=prepareCitationBatchV2(base,[{type:'source.version.upsert',value:v1},{type:'citation.set',value:{...citation,locator:misplaced}}]).workspace;
  const correctionEvidence=resolveCitationEvidence(needsCorrection.citations[0],needsCorrection.sourceVersions);
  assert.equal(correctionEvidence.check.target.highlight,null);assert.deepEqual(correctionEvidence.check.target.candidates.ranges,[{start:0,end:2}]);
  const corrected=prepareCitationBatchV2(needsCorrection,[{type:'citation.reverify',id:'c1',expectedVersionId:'v1',expectedLocator:misplaced,locator:locator()}]).workspace;
  assert.deepEqual(corrected.citations[0].history[0].range,misplaced.range);assert.deepEqual(corrected.citations[0].locator.range,locator().range);

  const noText=prepareCitationBatchV2(base,[
    {type:'source.version.upsert',value:{sourceId:'s1',versionId:'v1'}},
    {type:'source.version.upsert',value:{sourceId:'s1',versionId:'v2',pages:[{pageId:'p77',text:'甲段'}]}},
    {type:'citation.set',value:citation},
  ]).workspace;
  const unavailable=resolveCitationEvidence(noText.citations[0],noText.sourceVersions);
  assert.equal(unavailable.check.original.availability,'text-unavailable');assert.equal(unavailable.state,'unavailable');assert.equal(unavailable.check.target.highlight,null);
  assert.throws(()=>prepareCitationBatchV2(noText,[{type:'citation.reverify',id:'c1',expectedVersionId:'v1',locator:locator({versionId:'v2'})}]),/original version text is unavailable/);
  const unicode=prepareCitationBatchV2(base,[
    {type:'source.version.upsert',value:{sourceId:'s1',versionId:'u1',pages:[{pageId:'p9',text:'A😀e\u0301\uFE0F甲段B'}]}},
    {type:'citation.set',value:{...citation,id:'unicode',locator:locator({versionId:'u1',pageId:'p9',range:{start:5,end:7}})}},
  ]).workspace;
  assert.deepEqual(resolveCitationEvidence(unicode.citations[0],unicode.sourceVersions).check.target.highlight,{start:5,end:7});

  const v1Input={...base,formatVersion:'0.5.1'};delete v1Input.exchange;
  await assert.rejects(()=>prepareAnyWorkspaceBatch(v1Input,[{type:'source.version.upsert',value:v1}]),/not supported/);
  const legacyInput=join(temp,'legacy.json'),legacyOps=join(temp,'legacy-ops.json'),legacyOut=join(temp,'legacy-out.json');
  const legacyBytes=Buffer.from(JSON.stringify(v1Input));await writeFile(legacyInput,legacyBytes);
  await writeFile(legacyOps,JSON.stringify([{type:'source.version.upsert',value:v1}]));
  assert.match(run(edit,'apply','--workspace',legacyInput,'--operations',legacyOps,'--output',legacyOut).error,/not supported/);
  assert.equal(await exists(legacyOut),false);assert.deepEqual(await readFile(legacyInput),legacyBytes);
  assert.throws(()=>importPack(confirmed),/unsupported package/);
  const graphEdit={type:'record.upsert',value:{...base.records[0],fields:{name:'甲改'}}};
  const mixed=await prepareAnyWorkspaceBatch(base,[graphEdit,{type:'source.version.upsert',value:v1},{type:'citation.set',value:citation}]);
  assert.deepEqual(mixed.changes.map(item=>item.kind),['record','source-version','citation']);
  assert.equal(mixed.workspace.records[0].fields.name,'甲改');assert.deepEqual(mixed.workspace.exchange,base.exchange);
  await assert.rejects(()=>prepareAnyWorkspaceBatch(base,[graphEdit,{type:'citation.set',value:{...citation,target:{kind:'relation',id:'missing'}}}]),/missing relation/);
  assert.equal(base.records[0].fields.name,'甲');
  const previouslyOpaque=structuredClone(base);
  previouslyOpaque.citations=[{id:'old-opaque',target:{kind:'record',id:'a'},locator:{some:'unrecognized'},originalLocator:{noExcerpt:true}}];
  const retained=await prepareAnyWorkspaceBatch(previouslyOpaque,[graphEdit]);
  assert.deepEqual(retained.workspace.citations,previouslyOpaque.citations,'unrelated V2 edits retain pre-existing opaque resources');
  await assert.rejects(()=>prepareAnyWorkspaceBatch(previouslyOpaque,[{type:'source.version.upsert',value:v1}]),/citation/);

  const source=join(temp,'source.json'),ops=join(temp,'operations.json'),output=join(temp,'edited.json'),zip=join(temp,'edited.zip'),dir=join(temp,'pack'),round=join(temp,'round.json'),restored=join(temp,'original.json');
  const sourceBytes=Buffer.from(JSON.stringify(base));await writeFile(source,sourceBytes);
  const initialOps=[graphEdit,{type:'source.version.upsert',value:v1},{type:'citation.set',value:citation},{type:'source.version.upsert',value:v2},
    {type:'source.version.upsert',value:{sourceId:'s@v',versionId:'1',pages:[{pageId:'p',text:'x'}]}},
    {type:'source.version.upsert',value:{sourceId:'s',versionId:'v@1',pages:[{pageId:'p',text:'y'}]}}];
  await writeFile(ops,JSON.stringify(initialOps));
  const oldCommands=ok(edit,'operations','list','--json').operations.map(item=>item.type);
  const newCommands=ok(edit,'operations','list','--json','--version','2').operations.map(item=>item.type);
  assert.ok(!oldCommands.includes('citation.set'));assert.ok(newCommands.includes('citation.set'));assert.ok(newCommands.includes('citation.reverify'));
  const description=ok(edit,'operations','describe','citation.reverify','--json','--version','2').operation;
  assert.deepEqual(description.input.required,['type','id','expectedVersionId','locator']);
  assert.deepEqual(description.input.properties.locator.required,['sourceId','versionId','pageId','range','excerpt']);
  assert.equal(ok(edit,'preview','--workspace',source,'--operations',ops).changes.length,6);
  ok(edit,'apply','--workspace',source,'--operations',ops,'--output',output);assert.deepEqual(await readFile(source),sourceBytes);
  const saved=await readJson(output);assert.equal(saved.sourceVersions.length,4);assert.equal(saved.citations[0].locator.versionId,'v1');
  const confirmOps=join(temp,'confirm-ops.json'),confirmedFile=join(temp,'confirmed.json');
  await writeFile(confirmOps,JSON.stringify([{type:'citation.reverify',id:'c1',expectedVersionId:'v1',locator:newLocator}]));
  ok(edit,'apply','--workspace',output,'--operations',confirmOps,'--output',confirmedFile);
  const savedConfirmed=await readJson(confirmedFile);
  assert.equal(savedConfirmed.citations[0].locator.versionId,'v2');assert.equal(savedConfirmed.citations[0].history[0].versionId,'v1');
  ok(pack,'convert','--input',confirmedFile,'--to','archive','--output',zip);
  const zipBytes=await readFile(zip);assert.throws(()=>importPackArchive(zipBytes),/invalid archive|unsupported/);
  assert.deepEqual((await decodePackArchiveV2(zipBytes)).raw.citations,savedConfirmed.citations);
  ok(pack,'convert','--input',zip,'--to','pack','--output',dir);
  ok(pack,'convert','--input',dir,'--to','workspace','--output',round);
  const result=await readJson(round);assert.deepEqual(result.citations,savedConfirmed.citations);assert.deepEqual(result.sourceVersions,savedConfirmed.sourceVersions);
  assert.deepEqual(result.schema,base.schema);assert.deepEqual(result.sources,base.sources);assert.deepEqual(result.opaque,base.opaque);
  assert.equal(result.records[0].fields.name,'甲改');assert.deepEqual(result.exchange.origin,base.exchange.origin);
  ok(pack,'restore-original','--input',round,'--output',restored);assert.deepEqual(await readFile(restored),original);

  const current=await migrateWorkspaceV2ToV3(base),currentFile=join(temp,'current.json');
  await writeFile(currentFile,JSON.stringify(current));
  const store=join(temp,'store');
  assert.equal(ok(edit,'store','init','--store',store,'--workspace',currentFile).revision,0);
  assert.equal(ok(edit,'store','apply','--store',store,'--expect-revision','0','--request-id','create','--operations',ops).revision,1);
  const badOps=join(temp,'bad-ops.json');await writeFile(badOps,JSON.stringify([{type:'citation.reverify',id:'c1',expectedVersionId:'v1',locator:locator({versionId:'v2',range:{start:0,end:2}})}]));
  assert.match(run(edit,'store','apply','--store',store,'--expect-revision','1','--request-id','bad','--operations',badOps).error,/does not match/);
  assert.equal((await readdir(store)).length,2);
  assert.equal(ok(edit,'store','apply','--store',store,'--expect-revision','1','--request-id','confirm','--operations',confirmOps).revision,2);
  const stored=ok(edit,'store','show','--store',store).workspace;
  assert.equal(stored.citations[0].locator.versionId,'v2');assert.equal(stored.citations[0].history[0].versionId,'v1');
  assert.deepEqual(stored.exchange,base.exchange);assert.equal(await exists(join(store,'0000000000000002.json')),true);
  console.log('PASS V2 citation contract, explicit confirmation, conservative lookup, Unicode, immutable versions, CLI/store and three-format exchange');
}finally{await rm(actual,{recursive:true,force:true});}
