import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,realpath,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToProject,decodeProject} from '../../dist/project-files/src/index.js';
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
  w.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  w.views[1].unrelated={keep:'unchanged'};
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
  assert.match(plan.workspaceSha256,/^[0-9a-f]{64}$/);assert.equal(plan.viewLabel,'两层观察');
  assert.deepEqual(plan.preservedSources,[{id:'source:letter',label:'通信来源'}]);
  assert.deepEqual([plan.role,plan.from.entityId,plan.to.entityId],['recipient','person:b','person:b']);
  assert.deepEqual([plan.from.nodeDisplayId,plan.to.nodeDisplayId],['node:b:letters','node:b:alternate']);
  const staged=await commands.stageRelationReconnect(before,plan),expected=structuredClone(before);
  changedBranch(expected).nodeDisplayId='node:b:alternate';
  assert.deepEqual(staged.workspace,expected);assert.deepEqual(before,copy);
  assert.deepEqual(await commands.undoRelationReconnect(staged.workspace,JSON.parse(JSON.stringify(staged.history))),before);
  assert.deepEqual(await commands.redoRelationReconnect(before,staged.history),expected);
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
  assert.deepEqual(await commands.undoRelationReconnect(after,result.history),before);
  assert.deepEqual(await commands.redoRelationReconnect(before,result.history),after);
});

test('split identities cannot bind pre-existing dangling displays or opaque citation references',async()=>{
  const cases=[
    w=>{const config=w.views[1].authoredDisplay;config.layers.push({id:'layer:orphan',name:'其他',visible:true});
      config.relationDisplays.push({id:'display:orphan',relationId:'relation:reconnected',layerId:'layer:orphan',branches:[]});},
    w=>{w.extension={futureReference:'citation:new'};},
    w=>{w.extension={'citation:new':{unknown:true}};},
  ];
  for(const mutate of cases){
    const before=workspace();mutate(before);const snapshot=structuredClone(before);
    const plan=await commands.previewRelationReconnect(before,{...request,targetNodeDisplayId:'node:c:letters',split});
    assert.equal(plan.canCommit,false,JSON.stringify(plan));assert.ok(plan.blockers.some(item=>/reserved|conflict/.test(item.kind)));
    await assert.rejects(commands.stageRelationReconnect(before,plan),/unresolved/);assert.deepEqual(before,snapshot);
  }
  const collision=workspace(),op={...request,targetNodeDisplayId:'node:c:letters',
    split:{relationId:'new:shared',citationIds:[{oldId:'citation:r',newId:'new:shared'}]}};
  const plan=await commands.previewRelationReconnect(collision,op);
  assert.equal(plan.canCommit,false);assert.ok(plan.blockers.some(item=>/reserved|conflict/.test(item.kind)));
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

test('a different object is blocked while another view has unscoped graph projection',async()=>{
  const before=workspace();before.views[1].authoredDisplay={format:'user-extension',version:9,data:[]};
  const plan=await commands.previewRelationReconnect(before,{...request,targetNodeDisplayId:'node:c:letters',split});
  assert.equal(plan.canCommit,false);assert.ok(plan.blockers.some(item=>item.kind==='unscoped-view'));
  await assert.rejects(commands.stageRelationReconnect(before,plan),/unresolved/);
  const visualOnly=await commands.previewRelationReconnect(before,request);
  assert.equal(visualOnly.canCommit,true,JSON.stringify(visualOnly.blockers));
});

test('opaque direct metadata cannot silently keep the old endpoint during reconnection',async()=>{
  const cases=[
    w=>{w.relations[0].legacy={customTarget:'person:b'};},
    w=>{w.citations[0].vendor={oldRelation:'relation:letter'};},
    w=>{w.views[0].authoredDisplay.relationDisplays[0].branches[1].custom={oldDisplay:'node:b:letters'};},
  ];
  for(const mutate of cases){
    const before=workspace();mutate(before);const snapshot=structuredClone(before);
    const plan=await commands.previewRelationReconnect(before,{...request,targetNodeDisplayId:'node:c:letters',split});
    assert.equal(plan.canCommit,false,JSON.stringify(plan));assert.ok(plan.blockers.some(item=>item.kind.startsWith('opaque-')));
    await assert.rejects(commands.stageRelationReconnect(before,plan),/unresolved/);assert.deepEqual(before,snapshot);
  }
});

test('a role with another visual branch retains that participant and respects its maximum',async()=>{
  const before=workspace(),display=before.views[0].authoredDisplay.relationDisplays[0];
  display.branches.push({id:'recipient:other',role:'recipient',participantId:'person:b',nodeDisplayId:'node:b:alternate'});
  const operation={...request,targetNodeDisplayId:'node:c:letters',split};
  const blocked=await commands.previewRelationReconnect(before,operation);
  assert.equal(blocked.canCommit,false);assert.ok(blocked.blockers.some(item=>item.kind==='role-cardinality'));
  before.schema.relationTypes[0].roles.recipient.max=2;
  const plan=await commands.previewRelationReconnect(before,operation);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const after=(await commands.stageRelationReconnect(before,plan)).workspace;
  assert.deepEqual(after.relations[1].roles.recipient,['person:b','person:c']);
  assert.deepEqual(after.views[0].authoredDisplay.relationDisplays[0].branches.find(item=>item.id==='recipient:other'),display.branches.at(-1));
});

test('unrecognized references in other objects require an explicit split without treating labels as identities',async()=>{
  const mutations=[
    w=>{w.views[0].authoredDisplay.layers[0].vendor={relation:'relation:letter'};},
    w=>{w.schema.recordTypes[0].fields.push({id:'details',dataType:'object'});w.records[0].fields.details={relation:'relation:letter'};},
    w=>{w.citations.push({...structuredClone(w.citations[0]),id:'citation:other',target:{kind:'record',id:'person:a'},vendor:{relation:'relation:letter'}});},
    w=>{w.sources[0].fields={related:'relation:letter'};},
    w=>{w.sourceVersions[0].vendor={related:'relation:letter'};},
    w=>{w.schema.presentation={vendor:{related:'relation:letter'}};},
  ];
  for(const mutate of mutations){
    const before=workspace();before.views[0].authoredDisplay.relationDisplays.pop();mutate(before);
    const operation={...request,targetNodeDisplayId:'node:c:letters'},plan=await commands.previewRelationReconnect(before,operation);
    assert.equal(plan.mode,'split');assert.ok(plan.blockers.some(item=>item.kind==='split-required'));
    const resolved=await commands.previewRelationReconnect(before,{...operation,split});assert.equal(resolved.canCommit,true,JSON.stringify(resolved.blockers));
    const after=(await commands.stageRelationReconnect(before,resolved)).workspace;
    assert.deepEqual(after.relations[0],before.relations[0]);assert.deepEqual(after.records,before.records);
  }
  const plain=workspace();plain.views[0].authoredDisplay.relationDisplays.pop();plain.records[0].fields.name='relation:letter';
  plain.sources[0].title='relation:letter';plain.relations[0].fields.alias='person:b';
  const p=await commands.previewRelationReconnect(plain,{...request,targetNodeDisplayId:'node:c:letters'});
  assert.equal(p.mode,'in-place');assert.equal(p.canCommit,true,JSON.stringify(p.blockers));
});

test('version dispatch and input validation reject unknown versions and non-data properties',async()=>{
  const future=workspace();future.formatVersion='0.5.9';
  await assert.rejects(commands.previewRelationReconnect(future,request),/unsupported workspace version/);
  const accessors=workspace();let invoked=false;
  Object.defineProperty(accessors,'opaque',{enumerable:true,get(){invoked=true;return 'data';}});
  await assert.rejects(commands.previewRelationReconnect(accessors,request),/non-data property/);
  assert.equal(invoked,false);
  const sparse=workspace();sparse.extension.list=Array(1);
  await assert.rejects(commands.previewRelationReconnect(sparse,request),/array hole/);
});

test('invalid citation evidence, a disallowed target type and tampered history are rejected',async()=>{
  const badCitation=workspace();badCitation.citations[0].locator.sourceId='source:missing';
  const operation={...request,targetNodeDisplayId:'node:c:letters',split};
  const p=await commands.previewRelationReconnect(badCitation,operation);
  assert.equal(p.canCommit,false);assert.ok(p.blockers.some(item=>item.kind==='citation-invalid'));
  const badType=workspace();badType.schema.recordTypes.push({id:'fixture.asset',version:1,fields:[{id:'name',dataType:'string'}]});
  badType.records[2].typeId='fixture.asset';badType.schema.relationTypes[0].roles.recipient.allowedTypes=['fixture.person'];
  const q=await commands.previewRelationReconnect(badType,operation);
  assert.equal(q.canCommit,false);assert.ok(q.blockers.some(item=>item.kind==='target-type'));
  const before=workspace(),plan=await commands.previewRelationReconnect(before,operation),result=await commands.stageRelationReconnect(before,plan);
  const altered=structuredClone(result.history);altered.before.sources[0].title='伪造';
  await assert.rejects(commands.undoRelationReconnect(result.workspace,altered),/altered|changed|stale/i);
  const changed=structuredClone(result.workspace);changed.records[0].fields.name='并发修改';
  await assert.rejects(commands.undoRelationReconnect(changed,result.history),/stale|changed/i);
});

test('reconnect a branch of a valid V3 pending relation without losing its missing role',async()=>{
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
    const summary=JSON.parse(preview.stdout).reconnectPreviews[0];assert.equal(summary.mode,'split');
    const withoutDigest=run('apply','--workspace',source,'--operations',ops,'--output',out);
    assert.notEqual(withoutDigest.status,0);assert.match(withoutDigest.stderr,/digest/i);await assert.rejects(access(out));
    const committed={...operation,expectedWorkspaceSha256:summary.workspaceSha256};await writeFile(ops,JSON.stringify([committed]));
    const changed=structuredClone(before);changed.views[0].label='期间改变';const staleFile=join(temp,'stale.json'),staleOut=join(temp,'stale-output.json');
    await writeFile(staleFile,JSON.stringify(changed));const stale=run('apply','--workspace',staleFile,'--operations',ops,'--output',staleOut);
    assert.notEqual(stale.status,0);assert.match(stale.stderr,/stale-workspace/i);await assert.rejects(access(staleOut));
    const apply=run('apply','--workspace',source,'--operations',ops,'--output',out);assert.equal(apply.status,0,apply.stderr);
    const history=JSON.parse(apply.stdout).history;assert.equal(history.format,'mailuo-relation-reconnect-history');
    assert.deepEqual(await readFile(source),original);const saved=JSON.parse(await readFile(out,'utf8'));
    assert.equal(saved.relations[1].roles.recipient[0],'person:c');
    const undoOps=join(temp,'undo.json'),undone=join(temp,'undone.json'),redoOps=join(temp,'redo.json'),redone=join(temp,'redone.json');
    await writeFile(undoOps,JSON.stringify([{type:'relation.branch.restore',direction:'undo',history}]));
    const undo=run('apply','--workspace',out,'--operations',undoOps,'--output',undone);assert.equal(undo.status,0,undo.stderr);
    assert.deepEqual(JSON.parse(await readFile(undone,'utf8')),before);
    await writeFile(redoOps,JSON.stringify([{type:'relation.branch.restore',direction:'redo',history}]));
    const redo=run('apply','--workspace',undone,'--operations',redoOps,'--output',redone);assert.equal(redo.status,0,redo.stderr);
    assert.deepEqual(JSON.parse(await readFile(redone,'utf8')),saved);
    const store=join(temp,'store');await createWorkspaceStore(store,before);
    const p=await previewWorkspaceStore(store,{expectedRevision:0,operations:[operation]});assert.equal(p.reconnectPreviews[0].canCommit,true);
    const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'reconnect',operations:[committed]});
    const retry=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'reconnect',operations:[committed]});
    assert.equal(first.replayed,false);assert.equal(retry.replayed,true);assert.deepEqual((await readWorkspaceStore(store)).workspace,saved);
    assert.deepEqual(first.history,retry.history);
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'other',operations:[committed]}),/expected revision 0, actual revision 1/);
    await commitWorkspaceStore(store,{expectedRevision:1,requestId:'undo',operations:[{type:'relation.branch.restore',direction:'undo',history:first.history}]});
    assert.deepEqual((await readWorkspaceStore(store)).workspace,before);
    await commitWorkspaceStore(store,{expectedRevision:2,requestId:'redo',operations:[{type:'relation.branch.restore',direction:'redo',history:first.history}]});
    assert.deepEqual((await readWorkspaceStore(store)).workspace,saved);
    const broken=join(temp,'bad.json'),noOutput=join(temp,'must-not-exist.json');
    await writeFile(broken,JSON.stringify([{...request,targetNodeDisplayId:'missing'}]));
    const failed=run('apply','--workspace',source,'--operations',broken,'--output',noOutput);
    assert.notEqual(failed.status,0);await assert.rejects(access(noOutput));assert.deepEqual(await readFile(source),original);
  }finally{await cleanup(temp);}
});

test('a project file can preview, save a copy, reopen and undo the same reconnection',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-reconnect-'));
  try{
    const before=workspace(),oldBytes=await convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(before)),{name:'测试',sourceName:'input.json'});
    const source=join(temp,'source.mlproj'),target=join(temp,'target.mlproj'),restored=join(temp,'restored.mlproj'),ops=join(temp,'ops.json');
    const operation={...request,targetNodeDisplayId:'node:c:letters',split};
    await writeFile(source,oldBytes,{flag:'wx'});await writeFile(ops,JSON.stringify([operation]));
    const run=(...args)=>spawnSync(process.execPath,['tools/project-file.mjs',...args],{encoding:'utf8'});
    const preview=run('preview','--input',source,'--operations',ops);assert.equal(preview.status,0,preview.stderr);
    const token=JSON.parse(preview.stdout).reconnectPreviews[0].workspaceSha256;
    await writeFile(ops,JSON.stringify([{...operation,expectedWorkspaceSha256:token}]));
    const applied=run('apply','--input',source,'--operations',ops,'--output',target);assert.equal(applied.status,0,applied.stderr);
    const history=JSON.parse(applied.stdout).history;assert.equal(history.format,'mailuo-relation-reconnect-history');
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      "import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(JSON.stringify(p.workspace));",target],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);const reopened=JSON.parse(child.stdout);
    assert.equal(reopened.relations[1].roles.recipient[0],'person:c');assert.deepEqual(reopened.sources,before.sources);
    const undo=join(temp,'undo.json');await writeFile(undo,JSON.stringify([{type:'relation.branch.restore',direction:'undo',history}]));
    const restore=run('apply','--input',target,'--operations',undo,'--output',restored);assert.equal(restore.status,0,restore.stderr);
    assert.deepEqual((await decodeProject(await readFile(restored))).workspace,before);
    assert.deepEqual(await readFile(source),Buffer.from(oldBytes));
  }finally{await cleanup(temp);}
});

test('a V3 project retains its pending role across scoped reconnection and reopen',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-reconnect-'));
  try{
    const old=workspace();old.schema.relationTypes[0].roles.recipient={min:1,max:1};
    const v3=await migrateWorkspaceV2ToV3(old),deletion={type:'record.delete-linked',id:'person:b',expectedRevision:0};
    const pending=(await commands.stageNodeDeletionV3(v3,await commands.previewNodeDeletionV3(v3,deletion))).workspace;
    const project=await convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(pending)),{name:'待补全',sourceName:'pending.json'});
    const source=join(temp,'pending.mlproj'),target=join(temp,'edited.mlproj'),ops=join(temp,'ops.json');
    await writeFile(source,project,{flag:'wx'});
    const operation={type:'relation.branch.reconnect',viewId:'view:layers',displayId:'display:letter:letters',branchId:'sender',
      targetNodeDisplayId:'node:c:letters',expectedRelationRevision:1,split};
    await writeFile(ops,JSON.stringify([operation]));
    const run=(...args)=>spawnSync(process.execPath,['tools/project-file.mjs',...args],{encoding:'utf8'});
    const preview=run('preview','--input',source,'--operations',ops);assert.equal(preview.status,0,preview.stderr);
    const token=JSON.parse(preview.stdout).reconnectPreviews[0].workspaceSha256;
    await writeFile(ops,JSON.stringify([{...operation,expectedWorkspaceSha256:token}]));
    const result=run('apply','--input',source,'--operations',ops,'--output',target);assert.equal(result.status,0,result.stderr);
    const child=spawnSync(process.execPath,['--input-type=module','-e',
      "import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(JSON.stringify(p.workspace));",target],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);const reopened=JSON.parse(child.stdout);
    assert.deepEqual(reopened.relations[1].mailuoRelationCompletion.missing,[{role:'recipient',minimum:1,actual:0}]);
    assert.deepEqual(reopened.relations[1].roles.sender,['person:c']);assert.deepEqual(reopened.sources,pending.sources);
    assert.deepEqual(await readFile(source),Buffer.from(project));
  }finally{await cleanup(temp);}
});
