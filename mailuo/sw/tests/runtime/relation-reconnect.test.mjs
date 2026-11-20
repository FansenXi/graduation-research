import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,realpath,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceStore,previewWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const request={type:'relation.branch.reconnect',viewId:'view:layers',displayId:'display:letter:letters',branchId:'recipient',
  targetNodeDisplayId:'node:b:alternate',expectedRelationRevision:0};
const split={relationId:'relation:reconnected',citationIds:[{oldId:'citation:r',newId:'citation:new'}]};
function workspace(){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  const config=w.views[0].authoredDisplay;
  config.nodeDisplays.push({id:'node:b:alternate',entityId:'person:b',layerId:'layer:letters',position:{x:350,y:30},custom:'preserve'});
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:450,y:30}});
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'证据'}]}];
  w.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'证据'},status:'unverified',vendor:{keep:true}}];
  w.extension={keep:['opaque',null]};return w;
}
async function cleanup(temp){const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-reconnect-'));await rm(actual,{recursive:true,force:true});}
const changedBranch=(w)=>w.views[0].authoredDisplay.relationDisplays[0].branches.find(b=>b.id==='recipient');

test('the same object at another display changes only the selected visual branch',async()=>{
  const before=workspace(),copy=structuredClone(before),plan=await commands.previewRelationReconnect(before,request);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'display-only');
  assert.deepEqual([plan.role,plan.from.entityId,plan.to.entityId],['recipient','person:b','person:b']);
  assert.deepEqual([plan.from.nodeDisplayId,plan.to.nodeDisplayId],['node:b:letters','node:b:alternate']);
  const staged=await commands.stageRelationReconnect(before,plan),expected=structuredClone(before);
  changedBranch(expected).nodeDisplayId='node:b:alternate';
  assert.deepEqual(staged.workspace,expected);assert.deepEqual(before,copy);
  assert.deepEqual(commands.undoRelationReconnect(staged.workspace,JSON.parse(JSON.stringify(staged.history))),before);
  assert.deepEqual(commands.redoRelationReconnect(before,staged.history),expected);
  const stale=structuredClone(before);stale.views[0].label='并发修改';
  await assert.rejects(commands.stageRelationReconnect(stale,plan),/stale|changed/i);
});

test('a shared relation is explicitly split for one display and copies its citation',async()=>{
  const before=workspace(),operation={...request,targetNodeDisplayId:'node:c:letters'};
  const pending=await commands.previewRelationReconnect(before,operation);
  assert.equal(pending.mode,'split');assert.equal(pending.canCommit,false);
  assert.ok(pending.blockers.some(item=>item.kind==='split-required'));
  assert.deepEqual(pending.citations.map(item=>item.oldId),['citation:r']);
  const plan=await commands.previewRelationReconnect(before,{...operation,split});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'split');
  assert.deepEqual([plan.role,plan.from.entityId,plan.to.entityId],['recipient','person:b','person:c']);
  const result=await commands.stageRelationReconnect(before,plan),after=result.workspace;
  assert.deepEqual(after.relations[0],before.relations[0]);
  assert.deepEqual(after.relations[1],{...before.relations[0],id:'relation:reconnected',revision:1,
    roles:{sender:['person:a'],recipient:['person:c'],author:['person:a']}});
  assert.deepEqual(after.citations[0],before.citations[0]);
  assert.deepEqual(after.citations[1],{...before.citations[0],id:'citation:new',target:{kind:'relation',id:'relation:reconnected'}});
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
  assert.deepEqual(after.views[0].authoredDisplay.relationDisplays[1],before.views[0].authoredDisplay.relationDisplays[1]);
  assert.deepEqual(after.views[1],before.views[1]);assert.deepEqual(after.records,before.records);assert.deepEqual(after.extension,before.extension);
  assert.equal(after.views[0].authoredDisplay.relationDisplays[0].relationId,'relation:reconnected');
  assert.deepEqual(changedBranch(after),{id:'recipient',role:'recipient',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  assert.deepEqual(commands.undoRelationReconnect(after,result.history),before);
  assert.deepEqual(commands.redoRelationReconnect(before,result.history),after);
});

test('an unshared relation changes its role in place while its citation identity is retained',async()=>{
  const before=workspace();before.views[0].authoredDisplay.relationDisplays.pop();
  const operation={...request,targetNodeDisplayId:'node:c:letters'},plan=await commands.previewRelationReconnect(before,operation);
  assert.equal(plan.mode,'in-place');assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const after=(await commands.stageRelationReconnect(before,plan)).workspace;
  assert.equal(after.relations.length,1);assert.equal(after.relations[0].id,'relation:letter');
  assert.deepEqual(after.relations[0].roles.recipient,['person:c']);assert.equal(after.relations[0].revision,1);
  assert.deepEqual(after.citations,before.citations);assert.deepEqual(after.sources,before.sources);
  assert.equal(after.views[0].authoredDisplay.relationDisplays[0].relationId,'relation:letter');
});

test('illegal, stale, ambiguous and unsupported targets cannot partially change a workspace',async()=>{
  const cases=[
    [{...request,targetNodeDisplayId:'missing'},'target'],
    [{...request,targetNodeDisplayId:'node:b:people'},'layer'],
    [{...request,expectedRelationRevision:5},'revision'],
    [{...request,targetNodeDisplayId:'node:c:letters',split:{relationId:'relation:letter',citationIds:split.citationIds}},'relation'],
    [{...request,targetNodeDisplayId:'node:c:letters',split:{relationId:'relation:new',citationIds:[{oldId:'citation:r',newId:'citation:r'}]}},'citation'],
  ];
  for(const [op,kind] of cases){
    const before=workspace(),original=structuredClone(before);
    const plan=await commands.previewRelationReconnect(before,op);
    assert.equal(plan.canCommit,false,JSON.stringify(plan));assert.ok(JSON.stringify(plan.blockers).toLowerCase().includes(kind),JSON.stringify(plan));
    await assert.rejects(commands.stageRelationReconnect(before,plan),/unresolved|blocked/i);assert.deepEqual(before,original);
  }
  const before=workspace(),plan=await commands.previewRelationReconnect(before,request),altered=structuredClone(plan);
  altered.to.entityId='person:c';await assert.rejects(commands.stageRelationReconnect(before,altered),/preview|changed/i);
});

test('reconnect a branch of a valid V3 pending relation without losing its missing role',async()=>{
  const old=workspace();old.schema.relationTypes[0].roles.recipient={min:1,max:1};
  old.relations[0].roles.recipient=[];
  for(const display of old.views[0].authoredDisplay.relationDisplays)display.branches=display.branches.filter(item=>item.role!=='recipient');
  // Build the V3 marker through the existing explicit deletion transaction.
  const complete=workspace();complete.schema.relationTypes[0].roles.recipient={min:1,max:1};
  const v3=await migrateWorkspaceV2ToV3(complete);
  const deletion={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const pending=(await commands.stageNodeDeletionV3(v3,await commands.previewNodeDeletionV3(v3,deletion))).workspace;
  const op={type:'relation.branch.reconnect',viewId:'view:layers',displayId:'display:letter:letters',branchId:'sender',
    targetNodeDisplayId:'node:c:letters',expectedRelationRevision:1,split};
  const plan=await commands.previewRelationReconnect(pending,op);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const after=(await commands.stageRelationReconnect(pending,plan)).workspace;
  assert.equal(after.relations[1].mailuoRelationCompletion.status,'incomplete');
  assert.deepEqual(after.relations[1].mailuoRelationCompletion.missing,[{role:'recipient',minimum:1,actual:0}]);
  assert.deepEqual(after.relations[1].roles.sender,['person:c']);assert.deepEqual(after.relations[1].roles.author,['person:a']);
});

test('CLI and store share the preview, atomic commit, stale checks and request replay',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-reconnect-'));
  try{
    const before=workspace(),source=join(temp,'before.json'),ops=join(temp,'ops.json'),out=join(temp,'after.json');
    const operation={...request,targetNodeDisplayId:'node:c:letters',split};
    const original=Buffer.from(JSON.stringify(before));await writeFile(source,original);await writeFile(ops,JSON.stringify([operation]));
    const run=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
    const discover=run('operations','describe','relation.branch.reconnect','--json','--version','2');assert.equal(discover.status,0,discover.stderr);
    const preview=run('preview','--workspace',source,'--operations',ops);assert.equal(preview.status,0,preview.stderr);
    assert.equal(JSON.parse(preview.stdout).reconnectPreviews[0].mode,'split');
    const apply=run('apply','--workspace',source,'--operations',ops,'--output',out);assert.equal(apply.status,0,apply.stderr);
    assert.deepEqual(await readFile(source),original);const saved=JSON.parse(await readFile(out,'utf8'));
    assert.equal(saved.relations[1].roles.recipient[0],'person:c');
    const store=join(temp,'store');await createWorkspaceStore(store,before);
    const p=await previewWorkspaceStore(store,{expectedRevision:0,operations:[operation]});assert.equal(p.reconnectPreviews[0].canCommit,true);
    const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'reconnect',operations:[operation]});
    const retry=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'reconnect',operations:[operation]});
    assert.equal(first.replayed,false);assert.equal(retry.replayed,true);assert.deepEqual((await readWorkspaceStore(store)).workspace,saved);
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'other',operations:[operation]}),/expected revision 0, actual revision 1/);
    const broken=join(temp,'bad.json'),noOutput=join(temp,'must-not-exist.json');
    await writeFile(broken,JSON.stringify([{...request,targetNodeDisplayId:'missing'}]));
    const failed=run('apply','--workspace',source,'--operations',broken,'--output',noOutput);
    assert.notEqual(failed.status,0);await assert.rejects(access(noOutput));assert.deepEqual(await readFile(source),original);
  }finally{await cleanup(temp);}
});
