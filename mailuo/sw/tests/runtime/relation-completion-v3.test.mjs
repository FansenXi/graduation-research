import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import * as io from '../../dist/package-io/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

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
    missing:[{role:'recipient',minimum:1,actual:0}],removedRecordIds:['person:b']});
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
    x=>{x.relations[0].mailuoRelationCompletion.removedRecordIds=['person:a'];},
    x=>{x.relations[0].mailuoRelationCompletion.extra='unrecognized';},
    x=>{x.relations[0].roles.carrier=['missing'];},
    x=>{x.relations[0].roles.fake=['person:a'];},
  ];
  for(const mutate of mutations){const bad=structuredClone(pending);mutate(bad);await assert.rejects(io.decodeWorkspaceV3(JSON.stringify(bad)));}
  const forged=structuredClone(w);forged.relations[0].mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,
    status:'incomplete',missing:[{role:'recipient',minimum:1,actual:0}],removedRecordIds:['person:b']};
  await assert.rejects(io.decodeWorkspaceV3(JSON.stringify(forged)));
});

test('edit the remaining relation and clear completion only after its required role is repaired',async()=>{
  const w=await io.migrateWorkspaceV2ToV3(workspace());
  const plan=await commands.previewNodeDeletionV3(w,deletion),pending=(await commands.stageNodeDeletionV3(w,plan)).workspace;
  const edit={type:'relation.pending.update',id:'relation:letter',expectedRevision:1,
    fields:{alias:'修订关系',source_id:'source:letter'}};
  const changed=await commands.updatePendingRelationV3(pending,edit);
  assert.equal(changed.workspace.relations[0].fields.alias,'修订关系');
  assert.equal(changed.workspace.relations[0].mailuoRelationCompletion.status,'incomplete');
  const roles={sender:['person:a'],recipient:['person:c'],author:['person:a'],carrier:['person:c']};
  const fixed=await commands.updatePendingRelationV3(changed.workspace,{type:'relation.pending.update',id:'relation:letter',expectedRevision:2,roles});
  assert.deepEqual(fixed.workspace.relations[0].roles,roles);
  assert.equal(Object.hasOwn(fixed.workspace.relations[0],'mailuoRelationCompletion'),false);
  assert.deepEqual(fixed.workspace.citations,pending.citations);assert.deepEqual(fixed.workspace.sources,pending.sources);
  assert.equal((await io.migrateWorkspaceV3ToV2(fixed.workspace)).formatVersion,'0.5.2');
  await assert.rejects(io.migrateWorkspaceV3ToV2(pending),/incomplete/i);
});

test('new archive survives a new process while old readers reject it',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-completion-v3-'));
  try{
    const base=await io.migrateWorkspaceV2ToV3(workspace());
    const pending=(await commands.stageNodeDeletionV3(base,await commands.previewNodeDeletionV3(base,deletion))).workspace;
    const bytes=await io.encodePackArchiveV3(pending),file=join(temp,'project.zip');
    await writeFile(file,bytes,{flag:'wx'});
    await assert.rejects(io.decodePackArchiveV2(bytes),/unsupported V2 archive/);
    const script="import {readFile} from 'node:fs/promises';import {decodePackArchiveV3} from './dist/package-io/src/index.js';const p=(await decodePackArchiveV3(await readFile(process.argv[1]))).raw;console.log(JSON.stringify(p));";
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,file],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),pending);
  }finally{await cleanup(temp);}
});

test('other strong or unknown references still prevent an incomplete deletion',async()=>{
  const v2=workspace();v2.extension={custom:{'person:b':true}};
  const w=await io.migrateWorkspaceV2ToV3(v2),plan=await commands.previewNodeDeletionV3(w,deletion);
  assert.equal(plan.canCommit,false);
  assert.ok(plan.blockers.some(item=>item.kind==='opaque-resource'&&item.resource.startsWith('workspace.extension')));
  await assert.rejects(commands.stageNodeDeletionV3(w,plan),/unresolved/);
  assert.deepEqual(v2.records.map(item=>item.id),['person:a','person:b','person:c']);
});
