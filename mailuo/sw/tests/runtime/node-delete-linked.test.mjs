import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm, access} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {createWorkspaceStore,previewWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';

const fixture = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
const op = {type:'record.delete-linked', id:'person:b', expectedRevision:0};
function sample(){
  const w=structuredClone(fixture);
  w.schema.relationTypes[0].roles.recipient={min:1,max:3};
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.relations[0].roles.recipient=['person:b','person:c'];
  const main=w.views[0].authoredDisplay;
  main.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:210,y:20}});
  main.relationDisplays[0].branches.push({id:'recipient-c',role:'recipient',participantId:'person:c',nodeDisplayId:'node:c:letters'});
  main.transitions=[{id:'route:b',upperNodeDisplayId:'node:b:people',lowerNodeDisplayId:'node:b:letters'},
    {id:'route:a',upperNodeDisplayId:'node:a:people',lowerNodeDisplayId:'node:a:letters'}];
  w.views[0].positions['person:b']={x:90,y:90};
  w.views[1]={id:'view:another',label:'另一视图',positions:{'person:b':{x:3,y:4}},authoredDisplay:{
    format:'mailuo-authored-display',version:1,layers:[{id:'layer:other',name:'另一层',visible:true}],
    nodeDisplays:[{id:'node:b:other',entityId:'person:b',layerId:'layer:other'},{id:'node:c:other',entityId:'person:c',layerId:'layer:other'}],
    relationDisplays:[{id:'display:other',relationId:'relation:letter',layerId:'layer:other',branches:[
      {id:'other-b',role:'recipient',participantId:'person:b',nodeDisplayId:'node:b:other'},
      {id:'other-c',role:'recipient',participantId:'person:c',nodeDisplayId:'node:c:other'}]}]}};
  w.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',page:'12'}}];
  return w;
}
function binarySample(){
  const w=structuredClone(fixture);
  delete w.schema.relationTypes[0].roles.author;delete w.relations[0].roles.author;
  for(const display of w.views[0].authoredDisplay.relationDisplays)display.branches=display.branches.filter(branch=>branch.role!=='author');
  return w;
}
function expected(before){
  const out=structuredClone(before);
  out.records=out.records.filter(item=>item.id!=='person:b');
  out.relations[0].roles.recipient=['person:c'];
  out.relations[0].revision=1;
  for(const view of out.views){
    delete view.positions['person:b'];
    const display=view.authoredDisplay;
    display.nodeDisplays=display.nodeDisplays.filter(item=>item.entityId!=='person:b');
    display.relationDisplays=display.relationDisplays.map(item=>({...item,branches:item.branches.filter(branch=>branch.participantId!=='person:b')}));
    if(display.transitions)display.transitions=display.transitions.filter(item=>item.id!=='route:b');
  }
  return out;
}

test('preview and commit delete only the selected participant, its displays, direct branches and transitions',()=>{
  const before=sample(),snapshot=structuredClone(before);
  assert.equal(typeof commands.previewNodeDeletion,'function');
  const plan=commands.previewNodeDeletion(before,op);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.relations.map(item=>({id:item.relationId,action:item.action,roles:item.removedRoles,remaining:item.remainingParticipantIds})),[
    {id:'relation:letter',action:'update',roles:['recipient'],remaining:['person:a','person:c']}]);
  assert.deepEqual(plan.views.map(view=>({id:view.viewId,nodes:view.nodeDisplayIds,branches:view.branches.map(b=>[b.displayId,b.branchId]),transitions:view.transitionIds})),[
    {id:'view:layers',nodes:['node:b:letters','node:b:people'],branches:[['display:letter:letters','recipient'],['display:letter:people','recipient']],transitions:['route:b']},
    {id:'view:another',nodes:['node:b:other'],branches:[['display:other','other-b']],transitions:[]}]);
  assert.deepEqual(before,snapshot,'preview must leave every resource and history unchanged');
  const staged=commands.stageNodeDeletion(before,plan);
  assert.deepEqual(staged.workspace,expected(before));
  assert.deepEqual(staged.workspace.citations,before.citations,'the surviving relation retains its citation');
  assert.deepEqual(staged.workspace.sources,before.sources);
  assert.deepEqual(before,snapshot,'staging works on a copy');
  const reopenedHistory=JSON.parse(JSON.stringify(staged.history));
  assert.deepEqual(commands.undoNodeDeletion(staged.workspace,reopenedHistory),before);
  assert.deepEqual(commands.redoNodeDeletion(before,staged.history),staged.workspace);
  const changed=structuredClone(staged.workspace);changed.records[0].fields.name='并发改动';
  assert.throws(()=>commands.undoNodeDeletion(changed,staged.history),/changed/);
  const stale=structuredClone(before);stale.views[0].label='并发改动';
  assert.throws(()=>commands.stageNodeDeletion(stale,plan),/changed/);
});

test('required-role shortfall blocks without deleting unrelated participants or evidence',()=>{
  const before=sample();before.relations[0].roles.recipient=['person:b'];
  before.schema.relationTypes[0].roles.carrier={min:1,max:1};before.relations[0].roles.carrier=['person:c'];
  for(const view of before.views)view.authoredDisplay.relationDisplays.forEach(d=>{d.branches=d.branches.filter(b=>b.participantId!=='person:c');});
  const plan=commands.previewNodeDeletion(before,op);
  assert.equal(plan.canCommit,false);
  assert.ok(plan.blockers.some(b=>b.kind==='role-cardinality'&&b.relationId==='relation:letter'&&b.role==='recipient'&&b.minimum===1&&b.remaining===0));
  const snapshot=structuredClone(before);
  assert.throws(()=>commands.stageNodeDeletion(before,plan),/unresolved/);
  assert.deepEqual(before,snapshot);
});

test('record citations and typed field references are reported and preserved',()=>{
  const before=sample();
  before.citations.push({id:'citation:b',target:{kind:'record',id:'person:b'}});
  before.schema.recordTypes[0].fields.push({id:'mentor',dataType:'record-reference'});
  before.records[0].fields.mentor='person:b';
  const plan=commands.previewNodeDeletion(before,op);
  assert.ok(plan.blockers.some(b=>b.kind==='citation-target'&&b.citationId==='citation:b'));
  assert.ok(plan.blockers.some(b=>b.kind==='field-reference'&&b.ownerId==='person:a'&&b.fieldId==='mentor'));
  assert.equal(plan.canCommit,false);
  assert.throws(()=>commands.stageNodeDeletion(before,plan),/unresolved/);
});

test('research context references and opaque resources block without changing the workspace',()=>{
  const before=sample();
  before.contexts=[{format:'mailuo-research-context',formatVersion:'0.1',context:{id:'context:one',typeId:'test',label:'上下文',
    focusRecordIds:['person:b'],macroAnchorIds:['person:a','person:c'],status:'draft',author:'test',version:1,
    createdAt:'2026-01-01',updatedAt:'2026-01-01'},sections:[],memberships:[],claims:[],anchors:[],paths:[],views:[]}];
  const original=structuredClone(before),plan=commands.previewNodeDeletion(before,op);
  assert.ok(plan.blockers.some(b=>b.kind==='resource-reference'&&/研究语境/.test(b.message)),JSON.stringify(plan.blockers));
  assert.deepEqual(before,original);
  const opaque=sample();opaque.extra={customRefs:['person:b']};
  assert.ok(commands.previewNodeDeletion(opaque,op).blockers.some(b=>b.kind==='opaque-resource'&&b.resource==='workspace.extra'));
  const snapshot=sample();snapshot.mailuoLocalSnapshot={format:'mailuo-local-snapshot-session',version:1};
  assert.ok(commands.previewNodeDeletion(snapshot,op).blockers.some(b=>b.kind==='opaque-resource'&&b.resource==='mailuoLocalSnapshot'));
  before.citations.push({id:'citation:b',target:{kind:'record',id:'person:b'}});
  const combined=commands.previewNodeDeletion(before,op);
  assert.ok(combined.blockers.some(b=>b.kind==='resource-reference'&&/研究语境/.test(b.message)));
  assert.ok(combined.blockers.some(b=>b.kind==='citation-target'&&b.citationId==='citation:b'));
});

test('styles on removed displays are undone together, other styles stay unchanged',()=>{
  const before=sample();before.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{displays:[{nodeDisplayId:'node:b:letters',style:{fill:'#112233'}},{nodeDisplayId:'node:a:letters',style:{fill:'#223344'}}]},
    edge:{displays:[{displayId:'display:letter:letters',branches:[{branchId:'recipient',style:{line:'dashed'}},{branchId:'sender',style:{line:'solid'}}]}]}};
  const plan=commands.previewNodeDeletion(before,op);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const staged=commands.stageNodeDeletion(before,plan),styles=staged.workspace.views[0].authoredStyles;
  assert.deepEqual(styles.node.displays,[{nodeDisplayId:'node:a:letters',style:{fill:'#223344'}}]);
  assert.deepEqual(styles.edge.displays[0].branches,[{branchId:'sender',style:{line:'solid'}}]);
  assert.deepEqual(commands.undoNodeDeletion(staged.workspace,staged.history),before);
  const opaque=sample();opaque.views[0].authoredStyles={format:'unknown',version:9,target:'node:b:letters'};
  assert.ok(commands.previewNodeDeletion(opaque,op).blockers.some(b=>b.kind==='opaque-resource'&&/authoredStyles/.test(b.resource)));
});

test('removing one endpoint deletes a binary relation and its displays while preserving the other node and source',()=>{
  const before=binarySample(),original=structuredClone(before);
  before.views[1]={id:'view:legacy',label:'旧视图',positions:{'person:a':{x:50,y:60}}};
  const plan=commands.previewNodeDeletion(before,op);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(plan.relations.map(item=>[item.relationId,item.action,item.remainingParticipantIds]),[
    ['relation:letter','delete',['person:a']]]);
  const after=commands.stageNodeDeletion(before,plan);
  assert.deepEqual(after.workspace.records,[original.records[0]]);
  assert.deepEqual(after.workspace.relations,[]);
  assert.deepEqual(after.workspace.sources,original.sources);
  assert.deepEqual(after.workspace.views[0].authoredDisplay.nodeDisplays.map(node=>node.id),['node:a:letters','node:a:people']);
  assert.deepEqual(after.workspace.views[0].authoredDisplay.relationDisplays,[]);
  assert.deepEqual(commands.undoNodeDeletion(after.workspace,after.history),before);
});

test('a citation of a deleted binary relation blocks and preserves the whole input',()=>{
  const before=binarySample();before.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'}}];
  const original=structuredClone(before),plan=commands.previewNodeDeletion(before,op);
  assert.ok(plan.blockers.some(b=>b.kind==='citation-target'&&b.citationId==='citation:r'));
  assert.throws(()=>commands.stageNodeDeletion(before,plan),/unresolved/);
  assert.deepEqual(before,original);
});

test('two people in three roles are treated as a multi-role relation',()=>{
  const before=structuredClone(fixture),plan=commands.previewNodeDeletion(before,op);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.equal(plan.relations[0].action,'update');
  const after=commands.stageNodeDeletion(before,plan).workspace;
  assert.deepEqual(after.relations[0].roles,{sender:['person:a'],recipient:[],author:['person:a']});
  assert.equal(after.relations[0].id,'relation:letter');
  assert.deepEqual(after.sources,before.sources);
});

test('an ambiguous single-role relationship blocks rather than silently deleting it',()=>{
  const before=structuredClone(fixture);
  before.schema.relationTypes[0].roles={participants:{min:0}};
  before.relations[0].roles={participants:['person:a','person:b']};
  const plan=commands.previewNodeDeletion(before,op);
  assert.ok(plan.blockers.some(item=>item.kind==='ambiguous-relation-shape'&&item.relationId==='relation:letter'));
  assert.equal(plan.canCommit,false);
});

test('a required role in a three-participant relationship remains as an editable incomplete relation',
  {todo:'requires an explicitly versioned relation-completion protocol'},()=>{
  const before=sample();before.relations[0].roles.recipient=['person:b'];
  before.schema.relationTypes[0].roles.carrier={min:1,max:1};before.relations[0].roles.carrier=['person:c'];
  const plan=commands.previewNodeDeletion(before,op);
  assert.equal(plan.canCommit,true,'deleting person:b should create a durable pending role');
  const after=commands.stageNodeDeletion(before,plan).workspace;
  assert.equal(after.records.some(record=>record.id==='person:b'),false);
  const relation=after.relations.find(item=>item.id==='relation:letter');
  assert.deepEqual(relation.roles,{sender:['person:a'],recipient:[],author:['person:a'],carrier:['person:c']});
  assert.equal(relation.completion.status,'incomplete');
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.citations,before.citations);
});

test('V2 dispatch validates the real version and preserves opaque resources and source bytes',async()=>{
  const descriptor=(path,bytes)=>({path,size:bytes.length,base64:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex')});
  const manifest=descriptor('manifest.json',Buffer.from('{"fixture":true}'));
  const attachment=descriptor('evidence/letter.bin',Buffer.from([0,1,2,253,254,255]));
  const before={...sample(),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1,
    directory:{kind:'directory',directories:['evidence'],files:[manifest,attachment],manifestSha256:manifest.sha256}},
    extra:{arbitrary:['untouched',null],opaque:'preserved'}};
  const original=structuredClone(before);
  assert.throws(()=>commands.previewNodeDeletion(before,op),/0\.5\.1/);
  const plan=await commands.previewNodeDeletionV2(before,op),staged=await commands.stageNodeDeletionV2(before,plan);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(staged.workspace.extra,before.extra);assert.deepEqual(staged.workspace.exchange,before.exchange);
  assert.deepEqual(staged.workspace.sources,before.sources);assert.deepEqual(staged.workspace.citations,before.citations);
  assert.deepEqual(commands.undoNodeDeletion(staged.workspace,staged.history),before);
  assert.deepEqual(before,original);
  const unknown={...before,formatVersion:'99.0'};
  assert.throws(()=>commands.previewNodeDeletion(unknown,op),/0\.5\.1/);
  await assert.rejects(commands.previewNodeDeletionV2(unknown,op),/unsupported V2 workspace/);
  assert.throws(()=>commands.prepareWorkspaceBatch(unknown,[op]),/validated/);
  const bad={...before,exchange:{format:'mailuo-exchange',version:1,origin:{kind:'workspace',name:'x',size:3,base64:'AQID',sha256:'0'.repeat(64)}}};
  await assert.rejects(commands.previewNodeDeletionV2(bad,op),/checksum/i);
  await assert.rejects(commands.previewNodeDeletionV2({...before,extra:{number:-0}},op),/JSON number/);
  const sparse=[];sparse.length=1;
  await assert.rejects(commands.previewNodeDeletionV2({...before,extra:sparse},op),/missing/);
  const hidden={};Object.defineProperty(hidden,'internal',{value:1,enumerable:false});
  await assert.rejects(commands.previewNodeDeletionV2({...before,extra:hidden},op),/non-enumerable/);
  const temp=await mkdtemp(join(tmpdir(),'mailuo-delete-v2-'));
  try{
    const input=join(temp,'in.json'),ops=join(temp,'op.json'),output=join(temp,'out.json');
    await writeFile(input,JSON.stringify(before));await writeFile(ops,JSON.stringify([op]));
    const run=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
    const pre=run('preview','--workspace',input,'--operations',ops);assert.equal(pre.status,0,pre.stderr);
    assert.equal(JSON.parse(pre.stdout).deletionPreviews[0].canCommit,true);
    const apply=run('apply','--workspace',input,'--operations',ops,'--output',output);assert.equal(apply.status,0,apply.stderr);
    assert.deepEqual(JSON.parse(await readFile(output,'utf8')),staged.workspace);
  }finally{await rm(temp,{recursive:true,force:true});}
});

test('CLI preview and atomic store share the deletion operation, concurrency and idempotency',async()=>{
  const temp=await mkdtemp(join(tmpdir(),'mailuo-delete-contract-'));
  try{
    const workspace=sample(),input=join(temp,'in.json'),ops=join(temp,'ops.json'),output=join(temp,'out.json');
    await writeFile(input,JSON.stringify(workspace));await writeFile(ops,JSON.stringify([op]));
    const cli=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
    const pre=cli('preview','--workspace',input,'--operations',ops);assert.equal(pre.status,0,pre.stderr);
    const parsed=JSON.parse(pre.stdout);assert.equal(parsed.deletionPreviews[0].canCommit,true);
    const apply=cli('apply','--workspace',input,'--operations',ops,'--output',output);assert.equal(apply.status,0,apply.stderr);
    assert.deepEqual(JSON.parse(await readFile(output,'utf8')),expected(workspace));
    const store=join(temp,'store');await createWorkspaceStore(store,workspace);
    const p=await previewWorkspaceStore(store,{expectedRevision:0,operations:[op]});assert.equal(p.deletionPreviews[0].canCommit,true);
    const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete-b',operations:[op]});
    const retry=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'delete-b',operations:[op]});
    assert.equal(first.replayed,false);assert.equal(retry.replayed,true);
    assert.deepEqual((await readWorkspaceStore(store)).workspace,expected(workspace));
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'different',operations:[op]}),/expected revision 0, actual revision 1/);
    assert.deepEqual(JSON.parse(await readFile(input,'utf8')),workspace);
    const blocked=sample();blocked.citations.push({id:'citation:b',target:{kind:'record',id:'person:b'}});
    const blockedPath=join(temp,'blocked.json'),noOutput=join(temp,'must-not-exist.json'),blockedStore=join(temp,'blocked-store');
    const sourceBytes=Buffer.from(JSON.stringify(blocked));await writeFile(blockedPath,sourceBytes);
    const failedPreview=cli('preview','--workspace',blockedPath,'--operations',ops);
    assert.equal(failedPreview.status,0,failedPreview.stderr);
    assert.equal(JSON.parse(failedPreview.stdout).blocked,true);
    const failedApply=cli('apply','--workspace',blockedPath,'--operations',ops,'--output',noOutput);
    assert.notEqual(failedApply.status,0);assert.match(failedApply.stderr,/citation-target/);
    await assert.rejects(access(noOutput));assert.deepEqual(await readFile(blockedPath),sourceBytes);
    await createWorkspaceStore(blockedStore,blocked);
    await assert.rejects(commitWorkspaceStore(blockedStore,{expectedRevision:0,requestId:'blocked',operations:[op]}),/citation-target/);
    assert.equal((await readWorkspaceStore(blockedStore)).revision,0);
    assert.deepEqual((await readWorkspaceStore(blockedStore)).workspace,blocked);
  }finally{await rm(temp,{recursive:true,force:true});}
});
