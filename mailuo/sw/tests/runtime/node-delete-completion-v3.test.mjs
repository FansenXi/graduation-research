import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,realpath,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import * as io from '../../dist/package-io/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {WorkspaceEditor} from '../../dist/command-engine/src/index.js';
import {createWorkspaceStore,previewWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const deletion={type:'record.delete-linked',id:'person:b',expectedRevision:0};
async function cleanup(temp){
  const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-completion-v3-'));
  await rm(actual,{recursive:true,force:true});
}
function workspace(){
  const w=structuredClone(fixture);
  w.formatVersion='0.5.2';
  w.schema.relationTypes[0].roles.recipient={min:1,max:1};
  w.schema.relationTypes[0].roles.carrier={min:1,max:1};
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.relations[0].roles.carrier=['person:c'];
  const config=w.views[0].authoredDisplay;
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:220,y:20}});
  config.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  w.citations=[{id:'cite:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}}];
  const entry=(path,bytes)=>({path,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')});
  const manifest=entry('manifest.json',Buffer.from('{"synthetic":true}'));
  const attachment=entry('evidence/letter.bin',Buffer.from([0,1,2,253,254,255]));
  w.exchange={format:'mailuo-exchange',version:1,directory:{kind:'directory',directories:['evidence'],files:[manifest,attachment],manifestSha256:manifest.sha256}};
  w.extension={opaque:{keep:[null,3]}};
  return w;
}

test('migration copies a validated V2 workspace and rejects old codecs and colliding markers',async()=>{
  const before=workspace(),original=structuredClone(before);
  assert.equal(typeof io.migrateWorkspaceV2ToV3,'function');
  const migrated=await io.migrateWorkspaceV2ToV3(before);
  assert.equal(migrated.formatVersion,'0.5.3');
  assert.deepEqual({...migrated,formatVersion:'0.5.2'},before);
  assert.deepEqual(before,original);
  await assert.rejects(io.decodeWorkspaceV2(JSON.stringify(migrated)),/unsupported V2 workspace/);
  assert.throws(()=>io.importPack(migrated),/unsupported package/);
  const collision=structuredClone(before);collision.relations[0].mailuoRelationCompletion={foreign:'preserve'};
  await assert.rejects(io.migrateWorkspaceV2ToV3(collision),/completion.*occupied/i);
  assert.deepEqual(collision.relations[0].mailuoRelationCompletion,{foreign:'preserve'});
  const snapshot=structuredClone(before);snapshot.mailuoLocalSnapshot={format:'mailuo-local-snapshot-session',version:99};
  await assert.rejects(io.migrateWorkspaceV2ToV3(snapshot),/named snapshot/);
});

test('delete the required participant and preserve the remaining relation and evidence as incomplete',async()=>{
  const v2=workspace(),v3=await io.migrateWorkspaceV2ToV3(v2),original=structuredClone(v3);
  const plan=await commands.previewNodeDeletionV3(v3,deletion);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.relations.map(item=>[item.relationId,item.action,item.removedRoles]),[['relation:letter','update',['recipient']]]);
  const staged=await commands.stageNodeDeletionV3(v3,plan),out=staged.workspace;
  assert.deepEqual(out.records.map(item=>item.id),['person:a','person:c']);
  const relation=out.relations[0];
  assert.equal(relation.id,'relation:letter');
  assert.deepEqual(relation.roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:['person:c']});
  assert.deepEqual(relation.fields,v2.relations[0].fields);
  assert.deepEqual(relation.mailuoRelationCompletion,{format:'mailuo-relation-completion',version:1,status:'incomplete',
    missing:[{role:'recipient',minimum:1,actual:0}]});
  assert.deepEqual(out.sources,v2.sources);assert.deepEqual(out.citations,v2.citations);
  assert.deepEqual(out.exchange,v2.exchange);assert.deepEqual(out.extension,v2.extension);
  assert.equal(out.views[0].authoredDisplay.nodeDisplays.some(item=>item.entityId==='person:b'),false);
  assert.deepEqual(out.views[0].authoredDisplay.relationDisplays[0].branches.map(item=>[item.role,item.participantId]),
    [['sender','person:a'],['author','person:a'],['carrier','person:c']]);
  assert.deepEqual(out.views[1],v2.views[1]);assert.deepEqual(v3,original);
  assert.deepEqual(commands.undoNodeDeletion(out,JSON.parse(JSON.stringify(staged.history))),v3);
  assert.deepEqual(commands.redoNodeDeletion(v3,staged.history),out);
  const competing=structuredClone(v3);competing.views[0].label='并发修改';
  await assert.rejects(commands.stageNodeDeletionV3(competing,plan),/changed/);
});

test('two people in three roles stay a multi-role relation; sufficient remaining roles stay complete',async()=>{
  const two=workspace();delete two.schema.relationTypes[0].roles.carrier;delete two.relations[0].roles.carrier;
  two.records=two.records.filter(item=>item.id!=='person:c');
  two.views[0].authoredDisplay.nodeDisplays=two.views[0].authoredDisplay.nodeDisplays.filter(item=>item.entityId!=='person:c');
  two.views[0].authoredDisplay.relationDisplays[0].branches=two.views[0].authoredDisplay.relationDisplays[0].branches.filter(item=>item.role!=='carrier');
  const a=await io.migrateWorkspaceV2ToV3(two),pa=await commands.previewNodeDeletionV3(a,deletion);
  assert.equal(pa.relations[0].action,'update');const resultA=(await commands.stageNodeDeletionV3(a,pa)).workspace;
  assert.deepEqual(resultA.relations[0].roles,{sender:['person:a'],recipient:[],author:['person:a']});
  assert.equal(resultA.relations[0].mailuoRelationCompletion.status,'incomplete');
  const enough=workspace();enough.schema.relationTypes[0].roles.recipient={min:1,max:2};
  enough.relations[0].roles.recipient=['person:b','person:c'];
  const b=await io.migrateWorkspaceV2ToV3(enough),pb=await commands.previewNodeDeletionV3(b,deletion);
  const resultB=(await commands.stageNodeDeletionV3(b,pb)).workspace;
  assert.deepEqual(resultB.relations[0].roles.recipient,['person:c']);
  assert.equal(Object.hasOwn(resultB.relations[0],'mailuoRelationCompletion'),false);
});

test('reject fabricated completion markers and any other dangling or invalid relation references',async()=>{
  const w=await io.migrateWorkspaceV2ToV3(workspace());
  const plan=await commands.previewNodeDeletionV3(w,deletion),pending=(await commands.stageNodeDeletionV3(w,plan)).workspace;
  const mutations=[
    x=>{x.relations[0].mailuoRelationCompletion.missing[0].minimum=99;},
    x=>{x.relations[0].mailuoRelationCompletion.missing[0].role='sender';},
    x=>{x.relations[0].mailuoRelationCompletion.status='complete';},
    x=>{x.relations[0].mailuoRelationCompletion.extra='unrecognized';},
    x=>{x.relations[0].roles.carrier=['missing'];},
    x=>{x.relations[0].roles.fake=['person:a'];},
    x=>{x.relations[0].mailuoRelationCompletion.missing.push({role:'sender',minimum:1,actual:1});},
    x=>{x.relations[0].mailuoRelationCompletion.missing[0].actual=1;},
    x=>{x.relations[0].fields.alias=123;},
  ];
  for(const mutate of mutations){const bad=structuredClone(pending);mutate(bad);await assert.rejects(io.decodeWorkspaceV3(JSON.stringify(bad)));}
  const forged=structuredClone(w);forged.relations[0].mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,
    status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}]};
  await assert.rejects(io.decodeWorkspaceV3(JSON.stringify(forged)));
});

test('edit the remaining relation and clear completion only after its required role is repaired',async()=>{
  const w=await io.migrateWorkspaceV2ToV3(workspace());
  const plan=await commands.previewNodeDeletionV3(w,deletion),pending=(await commands.stageNodeDeletionV3(w,plan)).workspace;
  const edit={type:'relation.pending.update',id:'relation:letter',expectedRevision:1,
    fields:{alias:'修订关系'}};
  const changed=await commands.updatePendingRelationV3(pending,edit);
  assert.equal(changed.workspace.relations[0].fields.alias,'修订关系');
  assert.equal(changed.workspace.relations[0].fields.source_id,'source:letter');
  assert.equal(changed.workspace.relations[0].mailuoRelationCompletion.status,'incomplete');
  assert.deepEqual(commands.undoNodeDeletion(changed.workspace,changed.history),pending);
  await assert.rejects(commands.updatePendingRelationV3(changed.workspace,{type:'relation.pending.update',id:'relation:letter',expectedRevision:1,
    fields:{alias:'stale',source_id:'source:letter'}}),/stale relation revision/);
  await assert.rejects(commands.updatePendingRelationV3(changed.workspace,{type:'relation.pending.update',id:'relation:letter',expectedRevision:2,
    roles:{sender:[],recipient:[],author:['person:a'],carrier:['person:c']}}),/additional missing roles/);
  const roles={sender:['person:a'],recipient:['person:c'],author:['person:a'],carrier:['person:c']};
  const fixed=await commands.updatePendingRelationV3(changed.workspace,{type:'relation.pending.update',id:'relation:letter',expectedRevision:2,roles:{recipient:['person:c']}});
  assert.deepEqual(fixed.workspace.relations[0].roles,roles);
  assert.equal(Object.hasOwn(fixed.workspace.relations[0],'mailuoRelationCompletion'),false);
  assert.deepEqual(fixed.workspace.citations,pending.citations);assert.deepEqual(fixed.workspace.sources,pending.sources);
  assert.equal((await io.migrateWorkspaceV3ToV2(fixed.workspace)).formatVersion,'0.5.2');
  await assert.rejects(io.migrateWorkspaceV3ToV2(pending),/incomplete/i);
});

test('ordinary transactions cannot forge an incomplete relation or drop a participant',async()=>{
  const original=await io.migrateWorkspaceV2ToV3(workspace());
  const fake=structuredClone(original.relations[0]);fake.roles.recipient=[];
  fake.mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}]};
  await assert.rejects(commands.prepareWorkspaceBatchV3(original,[{type:'relation.upsert',value:fake}]),/requires deletion/);
  const altered=structuredClone(fake);altered.fields.alias='changed';
  await assert.rejects(commands.prepareWorkspaceBatchV3(original,[{type:'relation.upsert',value:altered},
    {type:'record.delete',id:'person:b'}]),/may only remove/);
  assert.deepEqual(original.relations[0].roles.recipient,['person:b']);
});

test('V3 graph history serializes and restores both sides of deletion',async()=>{
  const before=await io.migrateWorkspaceV2ToV3(workspace()),plan=await commands.previewNodeDeletionV3(before,deletion);
  const editor=(await io.decodeWorkspaceV3(JSON.stringify(before))).editor;
  editor.transact(plan.operations.filter(op=>op.type==='relation.upsert'||op.type==='record.delete'));
  const stored=JSON.parse(JSON.stringify(editor.exportSession()));
  assert.equal(stored.formatVersion,2);
  const reopened=WorkspaceEditor.restoreSession(stored);
  assert.equal(reopened.snapshot.records.has('person:b'),false);
  assert.equal(reopened.snapshot.relations.get('relation:letter').mailuoRelationCompletion.status,'incomplete');
  assert.equal(reopened.undo(),true);
  assert.equal(reopened.snapshot.records.has('person:b'),true);
  assert.equal(Object.hasOwn(reopened.snapshot.relations.get('relation:letter'),'mailuoRelationCompletion'),false);
  assert.equal(reopened.redo(),true);
  assert.equal(reopened.snapshot.relations.get('relation:letter').mailuoRelationCompletion.status,'incomplete');
});

test('source-version and citation edits preserve a pending V3 relation',async()=>{
  const original=workspace();original.citations=[];
  const before=await io.migrateWorkspaceV2ToV3(original);
  const pending=(await commands.stageNodeDeletionV3(before,await commands.previewNodeDeletionV3(before,deletion))).workspace;
  const ops=[{type:'source.version.upsert',value:{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p12',text:'证据'}]}},
    {type:'citation.set',value:{id:'cite:new',target:{kind:'relation',id:'relation:letter'},
      locator:{sourceId:'source:letter',versionId:'v1',pageId:'p12',range:{start:0,end:2},excerpt:'证据'},status:'unverified'}}];
  const result=(await prepareAnyWorkspaceBatch(pending,ops)).workspace;
  assert.equal(result.formatVersion,'0.5.3');
  assert.deepEqual(result.relations,pending.relations);
  assert.equal(result.citations[0].target.id,'relation:letter');
  assert.deepEqual(result.exchange,pending.exchange);
  await io.decodeWorkspaceV3(JSON.stringify(result));
  assert.deepEqual(pending.citations,[]);
});

test('a mixed deletion and source edit has one complete undo and redo boundary',async()=>{
  const original=workspace();original.citations=[];
  const before=await io.migrateWorkspaceV2ToV3(original);
  const operations=[deletion,{type:'source.version.upsert',value:{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p12',text:'证据'}]}}];
  const result=await prepareAnyWorkspaceBatch(before,operations);
  assert.equal(result.workspace.sourceVersions[0].versionId,'v1');
  assert.deepEqual(result.history.after,result.workspace);
  assert.deepEqual(commands.undoNodeDeletion(result.workspace,result.history),before);
  assert.deepEqual(commands.redoNodeDeletion(before,result.history),result.workspace);
});

test('V3 position edits preserve unrelated position metadata',async()=>{
  const original=workspace();original.views[0].positions['person:a'].vendor={keep:'opaque'};
  const before=await io.migrateWorkspaceV2ToV3(original);
  const result=await prepareAnyWorkspaceBatch(before,[{type:'view.edit',viewId:'view:layers',
    operations:[{type:'position.set',id:'person:a',x:80,y:90}]}]);
  assert.deepEqual(result.workspace.views[0].positions['person:a'],{x:80,y:90,vendor:{keep:'opaque'}});
  assert.deepEqual(before.views[0].positions['person:a'],{x:7,y:8,vendor:{keep:'opaque'}});
});

test('new archive survives a new process while old readers reject it',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-completion-v3-'));
  try{
    const base=await io.migrateWorkspaceV2ToV3(workspace());
    const staged=await commands.stageNodeDeletionV3(base,await commands.previewNodeDeletionV3(base,deletion)),pending=staged.workspace;
    const bytes=await io.encodePackArchiveV3(pending),file=join(temp,'project.zip'),historyFile=join(temp,'history.json');
    await writeFile(file,bytes,{flag:'wx'});
    await writeFile(historyFile,JSON.stringify(staged.history),{flag:'wx'});
    await assert.rejects(io.decodePackArchiveV2(bytes),/unsupported V2 archive/);
    const script="import {readFile} from 'node:fs/promises';import {decodePackArchiveVersioned} from './dist/package-io/src/index.js';import {undoNodeDeletion,redoNodeDeletion} from './dist/workspace-commands/src/index.js';const p=(await decodePackArchiveVersioned(await readFile(process.argv[1]))).raw;const h=JSON.parse(await readFile(process.argv[2],'utf8'));const before=undoNodeDeletion(p,h);console.log(JSON.stringify({pending:p,before,again:redoNodeDeletion(before,h)}));";
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,file,historyFile],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);const reopened=JSON.parse(child.stdout);
    assert.deepEqual(reopened.pending,pending);assert.deepEqual(reopened.before,base);assert.deepEqual(reopened.again,pending);
  }finally{await cleanup(temp);}
});

test('versioned CLI migrates to a new copy, previews and repairs through the shared command',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-completion-v3-'));
  try{
    const old=workspace(),source=join(temp,'v2.json'),v3=join(temp,'v3.json'),ops=join(temp,'ops.json'),out=join(temp,'out.json');
    const bytes=Buffer.from(JSON.stringify(old));await writeFile(source,bytes);await writeFile(ops,JSON.stringify([deletion]));
    const run=(program,...args)=>spawnSync(process.execPath,[program,...args],{encoding:'utf8'});
    const converted=run('tools/workspace-pack.mjs','convert','--input',source,'--to','workspace','--version','3','--output',v3);
    assert.equal(converted.status,0,converted.stderr);assert.deepEqual(await readFile(source),bytes);
    const check=run('tools/workspace-edit.mjs','operations','describe','relation.pending.update','--json','--version','3');
    assert.equal(check.status,0,check.stderr);
    const preview=run('tools/workspace-edit.mjs','preview','--workspace',v3,'--operations',ops);
    assert.equal(preview.status,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).deletionPreviews[0].canCommit,true);
    const applied=run('tools/workspace-edit.mjs','apply','--workspace',v3,'--operations',ops,'--output',out);
    assert.equal(applied.status,0,applied.stderr);
    const saved=JSON.parse(await readFile(out,'utf8'));assert.equal(saved.relations[0].mailuoRelationCompletion.status,'incomplete');
    const fixedPath=join(temp,'fixed.json'),fix=join(temp,'fix.json');
    await writeFile(fix,JSON.stringify([{type:'relation.pending.update',id:'relation:letter',expectedRevision:1,
      roles:{sender:['person:a'],recipient:['person:c'],author:['person:a'],carrier:['person:c']}}]));
    const fixed=run('tools/workspace-edit.mjs','apply','--workspace',out,'--operations',fix,'--output',fixedPath);
    assert.equal(fixed.status,0,fixed.stderr);
    assert.equal(Object.hasOwn(JSON.parse(await readFile(fixedPath,'utf8')).relations[0],'mailuoRelationCompletion'),false);
    const archive=join(temp,'v3.zip');const zipped=run('tools/workspace-pack.mjs','convert','--input',out,'--to','archive','--version','3','--output',archive);
    assert.equal(zipped.status,0,zipped.stderr);
    assert.deepEqual((await io.decodePackArchiveV3(await readFile(archive))).raw,saved);
    const oldOutput=join(temp,'illegal-v2.json');
    const oldReader=run('tools/workspace-pack.mjs','convert','--input',out,'--to','workspace','--version','2','--output',oldOutput);
    assert.notEqual(oldReader.status,0);await assert.rejects(access(oldOutput));
    const directoryOutput=join(temp,'unsupported-pack');
    const unsupported=run('tools/workspace-pack.mjs','convert','--input',out,'--to','pack','--version','3','--output',directoryOutput);
    assert.notEqual(unsupported.status,0);assert.match(unsupported.stderr,/not supported/);await assert.rejects(access(directoryOutput));
    assert.deepEqual(await readFile(source),bytes);
  }finally{await cleanup(temp);}
});

test('V3 workspace store preserves revision conflicts and request replay',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-completion-v3-'));
  try{
    const w=await io.migrateWorkspaceV2ToV3(workspace()),store=join(temp,'store');
    await createWorkspaceStore(store,w);
    const preview=await previewWorkspaceStore(store,{expectedRevision:0,operations:[deletion]});
    assert.equal(preview.deletionPreviews[0].canCommit,true);
    const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete-b',operations:[deletion]});
    const retry=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete-b',operations:[deletion]});
    assert.equal(first.replayed,false);assert.equal(retry.replayed,true);
    assert.equal((await readWorkspaceStore(store)).workspace.relations[0].mailuoRelationCompletion.status,'incomplete');
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'other',operations:[deletion]}),/expected revision 0, actual revision 1/);
  }finally{await cleanup(temp);}
});

test('other strong or unknown references still prevent an incomplete deletion',async()=>{
  const mutations=[
    v=>{v.extension={custom:{'person:b':true}};},
    v=>{v.schema.recordTypes[0].fields.push({id:'friend',label:'Friend',dataType:'record-reference',required:true});
      v.records[0].fields.friend='person:b';v.records[1].fields.friend='person:a';v.records[2].fields.friend='person:a';},
  ];
  for(const mutate of mutations){
    const v2=workspace();mutate(v2);const original=structuredClone(v2);
    const w=await io.migrateWorkspaceV2ToV3(v2),plan=await commands.previewNodeDeletionV3(w,deletion);
    assert.equal(plan.canCommit,false,JSON.stringify(plan));
    await assert.rejects(commands.stageNodeDeletionV3(w,plan),/unresolved/);
    assert.deepEqual(v2,original);
  }
});
