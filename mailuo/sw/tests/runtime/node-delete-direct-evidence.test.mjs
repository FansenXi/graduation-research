import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {decodeProject,convertWorkspaceToProject} from '../../dist/project-files/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {createWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const operation={type:'record.delete-linked',id:'person:b',expectedRevision:0};
const cite=(id,kind,target)=>({id,target:{kind,id:target},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p12',range:{start:0,end:2},excerpt:'证据'},status:'unverified',custom:{preserve:'payload'}});
function workspace({binary=false}={}){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.schema.recordTypes[0].fields.push({id:'friend',dataType:'record-reference',required:false});w.records[0].fields.friend='person:b';
  w.schema.relationTypes[0].fields.push({id:'witness',dataType:'record-reference',required:false});w.relations[0].fields.witness='person:b';
  w.schema.relationTypes[0].roles.recipient={min:1,max:1};
  if(binary){
    delete w.schema.relationTypes[0].roles.author;delete w.relations[0].roles.author;
    for(const view of w.views)if(view.authoredDisplay?.relationDisplays)view.authoredDisplay.relationDisplays.forEach(display=>{display.branches=display.branches.filter(item=>item.role!=='author');});
  }else{
    w.schema.relationTypes[0].roles.carrier={min:1,max:1};
    w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
    w.relations[0].roles.carrier=['person:c'];
    const config=w.views[0].authoredDisplay;
    config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
    config.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  }
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p12',text:'证据'}]}];
  w.citations=[cite('cite:b','record','person:b'),cite('cite:relation','relation','relation:letter'),cite('cite:a','record','person:a')];
  w.extension={ordinary:{preserve:true}};return w;
}
async function cleanup(temp){const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-delete-evidence-'));await rm(actual,{recursive:true,force:true});}

test('preview and atomically remove only direct node evidence and optional references',async()=>{
  const original=workspace(),before=await migrateWorkspaceV2ToV3(original),saved=structuredClone(before);
  const plan=await commands.previewNodeDeletionV3(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.citations.map(item=>[item.citationId,item.target.kind,item.target.id,item.sourceIds]),[['cite:b','record','person:b',['source:letter']]]);
  assert.deepEqual(plan.preservedSources,[{id:'source:letter',label:'通信来源'}]);
  assert.deepEqual(plan.fieldReferences.map(item=>[item.ownerKind,item.ownerId,item.fieldId]),
    [['record','person:a','friend'],['relation','relation:letter','witness']]);
  const result=await commands.stageNodeDeletionV3(before,plan),after=result.workspace;
  const citationChange=result.changes.find(item=>item.kind==='citation'&&item.id==='cite:b');
  assert.deepEqual(citationChange.before,{present:true,value:before.citations[0]});assert.deepEqual(citationChange.after,{present:false});
  assert.deepEqual(after.citations.map(item=>item.id),['cite:relation','cite:a']);
  assert.equal(Object.hasOwn(after.records[0].fields,'friend'),false);
  assert.equal(Object.hasOwn(after.relations[0].fields,'witness'),false);
  assert.equal(after.relations[0].mailuoRelationCompletion.status,'incomplete');
  assert.deepEqual(after.relations[0].roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:['person:c']});
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
  assert.deepEqual(after.citations[0],before.citations[1]);assert.deepEqual(after.extension,before.extension);assert.deepEqual(before,saved);
  assert.deepEqual(commands.undoNodeDeletion(after,JSON.parse(JSON.stringify(result.history))),before);
  assert.deepEqual(commands.redoNodeDeletion(before,result.history),after);
});

test('preview lists every source named by a direct citation locator history',async()=>{
  const input=workspace();input.sources.push({id:'source:other',title:'第二来源'});
  input.citations[0].history=[{sourceId:'source:other',versionId:'v1',pageId:'p',range:{start:0,end:2},excerpt:'旧证'}];
  const before=await migrateWorkspaceV2ToV3(input),plan=await commands.previewNodeDeletionV3(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.citations[0].sourceIds,['source:letter','source:other']);
  assert.deepEqual(plan.preservedSources,[{id:'source:letter',label:'通信来源'},{id:'source:other',label:'第二来源'}]);
  const after=(await commands.stageNodeDeletionV3(before,plan)).workspace;
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
});

test('a missing legacy citation source is not described as a preserved source',async()=>{
  const input=workspace();input.citations[0].locator.sourceId='source:missing';
  const before=await migrateWorkspaceV2ToV3(input),plan=await commands.previewNodeDeletionV3(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.citations[0].sourceIds,['source:missing']);
  assert.deepEqual(plan.preservedSources,[{id:'source:letter',label:'通信来源'}]);
  assert.deepEqual(plan.missingSourceIds,['source:missing']);
});

test('single and batch previews distinguish all current, original and historical missing sources',async()=>{
  const input=workspace();input.citations[0].locator.sourceId='source:missing-current';
  input.citations[0].originalLocator={...input.citations[0].locator,sourceId:'source:letter'};
  input.citations[0].history=[{...input.citations[0].locator,sourceId:'source:missing-old'}];
  const before=await migrateWorkspaceV2ToV3(input),saved=structuredClone(before);
  const single=await commands.previewNodeDeletionV3(before,operation);
  assert.deepEqual(single.preservedSources,[{id:'source:letter',label:'通信来源'}]);
  assert.deepEqual(single.missingSourceIds,['source:missing-current','source:missing-old']);
  const batch=await commands.previewNodeDeletionBatchV3(before,{type:'record.delete-linked.batch',items:[{id:'person:b'},{id:'person:c'}]});
  const item=[...batch.deletions,...batch.blockedDeletions].find(value=>value.recordId==='person:b');
  assert.ok(item);assert.deepEqual(item.missingSourceIds,single.missingSourceIds);assert.deepEqual(before,saved);
});

test('preview includes the declared source_ids array on both retained and deleted relations',async()=>{
  for(const binary of [false,true]){
    const input=workspace({binary});
    input.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'source-reference-list'},{id:'tags',dataType:'array'});
    input.relations[0].fields.source_ids=['source:letter','source:extra'];
    input.relations[0].fields.tags=['source:unrelated-tag'];
    input.sources.push({id:'source:extra',title:'补充档案'},{id:'source:unrelated-tag',title:'不相关'});
    const before=await migrateWorkspaceV2ToV3(input),plan=await commands.previewNodeDeletionV3(before,operation);
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
    assert.deepEqual(plan.preservedSources,[{id:'source:letter',label:'通信来源'},{id:'source:extra',label:'补充档案'}]);
    const after=(await commands.stageNodeDeletionV3(before,plan)).workspace;
    assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
    if(!binary)assert.deepEqual(after.relations[0].fields.source_ids,['source:letter','source:extra']);
  }
});

test('binary relation deletion clears its own citations but retains other evidence and endpoints in V2',async()=>{
  const before=workspace({binary:true}),plan=await commands.previewNodeDeletionV2(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.citations.map(item=>item.citationId),['cite:b','cite:relation']);
  const after=(await commands.stageNodeDeletionV2(before,plan)).workspace;
  assert.deepEqual(after.records.map(item=>item.id),['person:a']);assert.deepEqual(after.relations,[]);
  assert.deepEqual(after.citations.map(item=>item.id),['cite:a']);
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
  const prepared=await prepareAnyWorkspaceBatch(before,[operation]);
  assert.deepEqual(prepared.workspace,after);
  assert.deepEqual(commands.undoNodeDeletion(prepared.workspace,prepared.history),before);
  assert.deepEqual(commands.redoNodeDeletion(before,prepared.history),after);
});

test('required references, ambiguous citations and unknown references block without changing input',async()=>{
  const variants=[
    w=>{w.schema.recordTypes[0].fields.find(field=>field.id==='friend').required=true;w.records[1].fields.friend='person:a';w.records[2].fields.friend='person:a';},
    w=>{w.schema.relationTypes[0].fields.find(field=>field.id==='witness').required=true;},
    w=>{w.citations.push({...cite('cite:b','record','person:a')});},
    w=>{delete w.citations[0].id;},
    w=>{w.extension={custom:{'cite:b':true}};},
    w=>{w.sources[0].custom={direct:'cite:b'};},
    w=>{w.views[0].custom={direct:'cite:b'};},
  ];
  for(const mutate of variants){const input=workspace();mutate(input);const before=structuredClone(input),v3=await migrateWorkspaceV2ToV3(input);
    const plan=await commands.previewNodeDeletionV3(v3,operation);assert.equal(plan.canCommit,false,JSON.stringify(plan));
    await assert.rejects(commands.stageNodeDeletionV3(v3,plan),/unresolved/);assert.deepEqual(input,before);}
});

test('citation identities remain distinct from equally named live record or source identities',async()=>{
  for(const sameId of ['person:a','source:letter']){
    const input=workspace();input.citations[0].id=sameId;
    const v3=await migrateWorkspaceV2ToV3(input),plan=await commands.previewNodeDeletionV3(v3,operation);
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
    const after=(await commands.stageNodeDeletionV3(v3,plan)).workspace;
    assert.ok(after.records.some(item=>item.id==='person:a'));assert.ok(after.sources.some(item=>item.id==='source:letter'));
  }
});

test('a declared source_ids item is a source even when its ID matches the removed citation',async()=>{
  const input=workspace();input.citations[0].id='source:letter';
  input.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'source-reference-list'},{id:'tags',dataType:'array'});
  input.relations[0].fields.source_ids=['source:letter'];
  const before=await migrateWorkspaceV2ToV3(input),plan=await commands.previewNodeDeletionV3(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const after=(await commands.stageNodeDeletionV3(before,plan)).workspace;
  assert.deepEqual(after.relations[0].fields.source_ids,['source:letter']);assert.deepEqual(after.sources,before.sources);
  assert.deepEqual(commands.undoNodeDeletion(after,(await commands.stageNodeDeletionV3(before,plan)).history),before);
  const ordinary=structuredClone(input);ordinary.relations[0].fields.tags=['source:letter'];
  const ordinaryPlan=await commands.previewNodeDeletionV3(await migrateWorkspaceV2ToV3(ordinary),operation);
  assert.equal(ordinaryPlan.canCommit,true,JSON.stringify(ordinaryPlan.blockers));
  const opaque=structuredClone(input);opaque.relations[0].fields.tags=[{unknown:'source:letter'}];
  const blocked=await commands.previewNodeDeletionV3(await migrateWorkspaceV2ToV3(opaque),operation);
  assert.equal(blocked.canCommit,false);assert.ok(blocked.blockers.some(item=>item.kind==='opaque-resource'&&item.resource.includes('fields.tags')));
});

test('direct citation removal never coerces or deletes an unrelated opaque identity',async()=>{
  const input=workspace();input.citations[0].id='1';
  const opaque={id:1,target:{kind:'record',id:'person:a'},unrecognized:true};input.citations.push(opaque);
  const v3=await migrateWorkspaceV2ToV3(input),plan=await commands.previewNodeDeletionV3(v3,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const after=(await commands.stageNodeDeletionV3(v3,plan)).workspace;
  assert.deepEqual(after.citations.at(-1),opaque);
});

test('mixed evidence creation and direct cleanup remain one undoable transaction',async()=>{
  const before=await migrateWorkspaceV2ToV3(workspace());
  const operations=[operation,{type:'source.version.upsert',value:{sourceId:'source:letter',versionId:'v2',pages:[{pageId:'p12',text:'新版证据'}]}}];
  const prepared=await prepareAnyWorkspaceBatch(before,operations);
  assert.deepEqual(prepared.workspace.citations.map(item=>item.id),['cite:relation','cite:a']);
  assert.deepEqual(prepared.workspace.sourceVersions.map(item=>item.versionId),['v1','v2']);
  assert.deepEqual(commands.undoNodeDeletion(prepared.workspace,prepared.history),before);
  assert.deepEqual(commands.redoNodeDeletion(before,prepared.history),prepared.workspace);
});

test('ordinary labels matching removed citation IDs stay editable',async()=>{
  const input=workspace();input.records[0].fields.name='cite:b';input.sources[0].title='cite:b';
  const v3=await migrateWorkspaceV2ToV3(input),plan=await commands.previewNodeDeletionV3(v3,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const after=(await commands.stageNodeDeletionV3(v3,plan)).workspace;
  assert.equal(after.records[0].fields.name,'cite:b');assert.equal(after.sources[0].title,'cite:b');
});

test('CLI, store and actual project file share the direct cleanup transaction',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-delete-evidence-'));
  try{
    const v3=await migrateWorkspaceV2ToV3(workspace()),source=join(temp,'input.json'),ops=join(temp,'ops.json');
    const sourceBytes=Buffer.from(JSON.stringify(v3));await writeFile(source,sourceBytes);await writeFile(ops,JSON.stringify([operation]));
    const run=(tool,...args)=>spawnSync(process.execPath,[tool,...args],{encoding:'utf8'});
    const preview=run('tools/workspace-edit.mjs','preview','--workspace',source,'--operations',ops);
    assert.equal(preview.status,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).deletionPreviews[0].citations[0].citationId,'cite:b');
    assert.deepEqual(JSON.parse(preview.stdout).deletionPreviews[0].preservedSources,[{id:'source:letter',label:'通信来源'}]);
    const out=join(temp,'out.json'),apply=run('tools/workspace-edit.mjs','apply','--workspace',source,'--operations',ops,'--output',out);
    assert.equal(apply.status,0,apply.stderr);const saved=JSON.parse(await readFile(out,'utf8'));
    assert.deepEqual(saved.citations.map(item=>item.id),['cite:relation','cite:a']);assert.deepEqual(await readFile(source),sourceBytes);
    const store=join(temp,'store');await createWorkspaceStore(store,v3);
    const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete-b',operations:[operation]});
    const retry=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete-b',operations:[operation]});
    assert.equal(first.replayed,false);assert.equal(retry.replayed,true);assert.deepEqual((await readWorkspaceStore(store)).workspace,saved);
    const project=await convertWorkspaceToProject(sourceBytes,{name:'测试',sourceName:'input.json'}),projectFile=join(temp,'source.mlproj'),projectOut=join(temp,'out.mlproj');
    await writeFile(projectFile,project,{flag:'wx'});
    const pp=run('tools/project-file.mjs','preview','--input',projectFile,'--operations',ops);
    assert.equal(pp.status,0,pp.stderr);assert.equal(JSON.parse(pp.stdout).deletionPreviews[0].citations[0].citationId,'cite:b');
    assert.deepEqual(JSON.parse(pp.stdout).deletionPreviews[0].preservedSources,[{id:'source:letter',label:'通信来源'}]);
    const pa=run('tools/project-file.mjs','apply','--input',projectFile,'--operations',ops,'--output',projectOut);
    assert.equal(pa.status,0,pa.stderr);const reopened=await decodeProject(await readFile(projectOut));
    assert.deepEqual(reopened.workspace,saved);assert.deepEqual(await readFile(projectFile),Buffer.from(project));
  }finally{await cleanup(temp);}
});
