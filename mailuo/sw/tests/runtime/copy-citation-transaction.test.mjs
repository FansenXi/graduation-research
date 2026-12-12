import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2,encodePackArchiveV2,decodePackArchiveV2,rebuildPortablePackRelations} from '../../dist/package-io/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const source=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const locator=(versionId,pageId)=>({sourceId:'source:letter',versionId,pageId,range:{start:0,end:2},excerpt:'甲乙',opaqueLocator:{keep:true}});
function sample(){
  const workspace={...structuredClone(source),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  workspace.relations[0].opaqueRelation={notes:['需随副本保留'],nullable:null};
  workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}},
    {id:'person:d',typeId:'fixture.person',schemaVersion:1,fields:{name:'丁'}});
  workspace.relations.push({id:'relation:outside',typeId:'fixture.correspondence',schemaVersion:1,
    roles:{sender:['person:b'],recipient:['person:c'],author:['person:b']},fields:{alias:'外部关系',source_id:'source:letter'}});
  const config=workspace.views[0].authoredDisplay;
  config.layers.push({id:'layer:target',name:'已有目标',visible:true});
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:210,y:20}},
    {id:'node:d:target',entityId:'person:d',layerId:'layer:target',position:{x:20,y:200},fixed:true});
  config.relationDisplays.push({id:'display:outside:letters',relationId:'relation:outside',layerId:'layer:letters',branches:[
    {id:'outside:sender',role:'sender',participantId:'person:b',nodeDisplayId:'node:b:letters'},
    {id:'outside:recipient',role:'recipient',participantId:'person:c',nodeDisplayId:'node:c:letters'},
    {id:'outside:author',role:'author',participantId:'person:b',nodeDisplayId:'node:b:letters'}]});
  workspace.sourceVersions=[
    {sourceId:'source:letter',versionId:'v1',label:'原版',pages:[{pageId:'p1',text:'甲乙通信'}],opaqueVersion:{keep:true}},
    {sourceId:'source:letter',versionId:'v2',label:'校订版',pages:[{pageId:'p2',text:'甲乙通信'}]}];
  workspace.citations=[
    {id:'citation:verified',target:{kind:'relation',id:'relation:letter',opaqueTarget:'keep'},
      locator:locator('v2','p2'),originalLocator:locator('v1','p1'),history:[locator('v1','p1')],status:'verified',
      opaqueEvidence:{notes:['原始证据',null]}},
    {id:'citation:outside',target:{kind:'relation',id:'relation:outside'},locator:locator('v1','p1'),
      originalLocator:locator('v1','p1'),status:'unverified'},
    {id:'citation:node',target:{kind:'record',id:'person:a'},locator:locator('v1','p1'),
      originalLocator:locator('v1','p1'),status:'unverified'}];
  return workspace;
}
const selected=['node:a:letters','node:b:letters'];
const labels={'person:a':'甲','person:b':'乙','person:c':'丙','person:d':'丁'};
const request=target=>({viewId:'view:layers',selectedNodeDisplayIds:selected,targets:[target],recordLabels:labels});
const newTarget={sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'副本',visible:true}};
const existingTarget={sourceLayerId:'layer:letters',existingLayerId:'layer:target'};
function ids(){const counts=new Map();return kind=>{const value=(counts.get(kind)??0)+1;counts.set(kind,value);return `copy:${kind}:${value}`;};}
async function makePlan(workspace,target=newTarget){
  assert.equal(typeof commands.planWorkspaceSelectionCopy,'function','versioned copy preview must be exported');
  return commands.planWorkspaceSelectionCopy(workspace,request(target),ids());
}

function directPair(){
  const workspace=sample();
  delete workspace.schema.relationTypes[0].roles.author;
  for(const relation of workspace.relations)delete relation.roles.author;
  for(const display of workspace.views[0].authoredDisplay.relationDisplays)
    display.branches=display.branches.filter(branch=>branch.role!=='author');
  return workspace;
}

test('same-project binary copy shares the relation, citations and semantic assertions but owns its styles and branch IDs',async()=>{
  const before=directPair(),relation=before.relations[0],view=before.views[0];
  const semantic={id:'legacy-relation:'+relation.id,relationTypeId:relation.typeId,schemaVersion:1,roles:relation.roles,fields:relation.fields};
  relation.mailuoSemantics={format:'mailuo-relation-semantics',version:1,sourceRelationIds:[relation.id],fusionSeed:2,
    items:[semantic,{...semantic,id:'reply',roles:{sender:['person:b'],recipient:['person:a']},fields:{alias:'回信'}}]};
  for(const display of view.authoredDisplay.relationDisplays.filter(d=>d.relationId===relation.id)){
    display.branches=display.branches.flatMap(branch=>[
      {...branch,semanticId:semantic.id},
      {...branch,id:'reply-'+branch.id,semanticId:'reply',role:branch.role==='sender'?'recipient':'sender',metadata:{keep:true}}]);
  }
  view.authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[
    {displayId:'display:letter:letters',style:{color:'#778899'},branches:[{branchId:'reply-sender',style:{line:'dashed'}}]}]}};
  const plan=await makePlan(before);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  assert.equal(plan.relations.length,1);
  assert.equal(plan.relations[0].shared,true);
  assert.equal(plan.relations[0].newRelationId,relation.id);
  assert.deepEqual(plan.citations,[]);
  const {workspace,history}=await commands.commitWorkspaceSelectionCopy(before,plan);
  assert.deepEqual(workspace.relations,before.relations);
  assert.deepEqual(workspace.citations,before.citations);
  const display=workspace.views[0].authoredDisplay.relationDisplays.at(-1);
  assert.equal(display.relationId,relation.id);
  assert.equal(display.layerId,'layer:copy');
  assert.deepEqual(display.branches.map(b=>b.semanticId),[semantic.id,'reply',semantic.id,'reply']);
  assert.deepEqual(display.branches.map(b=>b.nodeDisplayId),plan.nodes.flatMap(n=>[n.newDisplayId,n.newDisplayId]));
  assert.deepEqual(display.branches[1].metadata,{keep:true});
  assert.notEqual(display.branches[1].id,'reply-sender');
  assert.deepEqual(workspace.views[0].authoredStyles.edge.displays.at(-1),{
    displayId:display.id,style:{color:'#778899'},branches:[{branchId:display.branches[1].id,style:{line:'dashed'}}]});
  const undone=await commands.restoreWorkspaceSelectionCopy(workspace,history,'undo');
  assert.deepEqual(undone,before);
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(undone,history,'redo'),workspace);
});

test('a legacy binary pair is referenced on an empty layer and blocked before commit if the target already shows it',async()=>{
  const before=directPair(),plan=await makePlan(before,existingTarget);
  assert.equal(plan.canCommit,true);
  assert.equal(plan.relations[0].shared,true);
  const {workspace}=await commands.commitWorkspaceSelectionCopy(before,plan);
  assert.deepEqual(workspace.relations,before.relations);
  assert.deepEqual(workspace.citations,before.citations);
  const retry={...request(existingTarget),resolutions:Object.fromEntries(selected.map(id=>[id,{kind:'keep-both'}]))};
  const conflict=await commands.planWorkspaceSelectionCopy(workspace,retry,(kind,id)=>'second:'+kind+':'+id);
  assert.equal(conflict.canCommit,false);
  assert.deepEqual(conflict.conflicts,[{kind:'relation-already-displayed',relationId:'relation:letter',layerId:'layer:target'}]);
});

test('copy after migration preserves multi-role assertion provenance without duplicating original IDs',async()=>{
  const before=await rebuildPortablePackRelations(sample(),42),plan=await makePlan(before);
  assert.equal(plan.canCommit,true);
  assert.equal(plan.relations[0].shared,true);
  const {workspace}=await commands.commitWorkspaceSelectionCopy(before,plan);
  assert.deepEqual(workspace.relations,before.relations);
  assert.deepEqual(workspace.citations,before.citations);
  assert.equal(workspace.views[0].authoredDisplay.relationDisplays.at(-1).branches.length,3);
});

test('declared history sources survive same-project copy and a missing source blocks its preview',async()=>{
  const before=sample();before.schema.relationTypes[0].id='history.rel.correspondence';
  before.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'source-reference-list'});
  for(const relation of before.relations)relation.typeId='history.rel.correspondence';
  before.sources.push({id:'source:extra',title:'补充来源'});
  before.relations[0].fields.source_ids=['source:letter','source:extra'];
  const original=structuredClone(before),plan=await makePlan(before);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const result=await commands.commitWorkspaceSelectionCopy(before,plan),after=result.workspace;
  assert.deepEqual(after.relations.find(item=>item.id==='copy:relation:1').fields.source_ids,['source:letter','source:extra']);
  assert.deepEqual(after.sources,before.sources);
  const copied=after.citations.find(item=>item.id==='copy:citation:1');
  assert.deepEqual(copied.locator,before.citations[0].locator);assert.deepEqual(copied.originalLocator,before.citations[0].originalLocator);
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(after,result.history,'undo'),before);
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(before,result.history,'redo'),after);
  assert.deepEqual(before,original);
  const missing=structuredClone(before);missing.relations[0].fields.source_ids.push('source:missing');
  const missingPlan=await makePlan(missing);
  assert.equal(missingPlan.canCommit,false);
  assert.ok(missingPlan.conflicts.some(item=>item.kind==='source-reference-invalid'&&item.detail.includes('source:missing')));
});
function assertExpected(before,after,targetId){
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.sources,before.sources);
  assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.views[1],before.views[1]);
  assert.deepEqual(after.exchange,before.exchange);assert.deepEqual(after.extension,before.extension);
  for(const relation of before.relations)assert.deepEqual(after.relations.find(item=>item.id===relation.id),relation);
  assert.equal(after.relations.length,before.relations.length+1);
  const newRelation=after.relations.find(item=>item.id==='copy:relation:1');
  assert.ok(newRelation);assert.deepEqual(newRelation.roles,before.relations[0].roles);
  assert.deepEqual(newRelation.fields,before.relations[0].fields);
  const {id:oldId,revision:oldRevision,...oldPayload}=before.relations[0];
  const {id:newId,revision:newRevision,...newPayload}=newRelation;
  assert.deepEqual(newPayload,oldPayload);
  const originalCitations=after.citations.filter(item=>before.citations.some(old=>old.id===item.id));
  assert.deepEqual(originalCitations,before.citations);
  assert.equal(after.citations.length,before.citations.length+1);
  const newCitation=after.citations.find(item=>item.id==='copy:citation:1');
  assert.deepEqual(newCitation,{...before.citations[0],id:'copy:citation:1',
    target:{...before.citations[0].target,id:'copy:relation:1'}});
  assert.equal(after.citations.filter(item=>item.target.id==='relation:outside').length,1);
  assert.equal(after.citations.filter(item=>item.target.id==='person:a').length,1);
  const old=before.views[0].authoredDisplay,next=after.views[0].authoredDisplay;
  assert.deepEqual(next.nodeDisplays.slice(0,old.nodeDisplays.length),old.nodeDisplays);
  assert.deepEqual(next.relationDisplays.slice(0,old.relationDisplays.length),old.relationDisplays);
  assert.deepEqual(next.nodeDisplays.slice(-2).map(item=>[item.id,item.entityId,item.layerId]),[
    ['copy:node-display:1','person:a',targetId],['copy:node-display:2','person:b',targetId]]);
  const copiedDisplay=next.relationDisplays.find(item=>item.relationId==='copy:relation:1');
  assert.ok(copiedDisplay);assert.equal(copiedDisplay.layerId,targetId);
  assert.deepEqual(copiedDisplay.branches.map(item=>item.nodeDisplayId),
    ['copy:node-display:1','copy:node-display:2','copy:node-display:1']);
}

test('new and existing layer copy citation evidence atomically with independent identity',async()=>{
  for(const [target,id] of [[newTarget,'layer:copy'],[existingTarget,'layer:target']]){
    const before=sample(),snapshot=structuredClone(before),plan=await makePlan(before,target);
    assert.equal(plan.canCommit,true);assert.deepEqual(plan.excludedRelationDisplayIds,['display:outside:letters']);
    assert.equal(Object.hasOwn(plan,'graphPlan'),false,'preview must not expose the graph-only staging plan');
    assert.deepEqual(plan.citations,[{sourceCitationId:'citation:verified',newCitationId:'copy:citation:1',
      sourceRelationId:'relation:letter',newRelationId:'copy:relation:1'}]);
    assert.deepEqual(before,snapshot,'preview must not mutate the workspace');
    const committed=await commands.commitWorkspaceSelectionCopy(before,plan);
    assertExpected(before,committed.workspace,id);
    assert.deepEqual(before,snapshot,'commit stages changes on a private copy');
    await decodeWorkspaceV2(JSON.stringify(committed.workspace));
    const decodedArchive=await decodePackArchiveV2(await encodePackArchiveV2(committed.workspace));
    assert.deepEqual(decodedArchive.raw,committed.workspace);
  }
});

test('one undo and redo restore relation, layer display and citation together',async()=>{
  const before=sample(),plan=await makePlan(before),committed=await commands.commitWorkspaceSelectionCopy(before,plan);
  const persisted=JSON.parse(JSON.stringify(committed.history));
  const undone=await commands.restoreWorkspaceSelectionCopy(committed.workspace,persisted,'undo');
  assert.deepEqual(undone,before);
  const redone=await commands.restoreWorkspaceSelectionCopy(undone,persisted,'redo');
  assert.deepEqual(redone,committed.workspace);
  const changed=structuredClone(committed.workspace);changed.citations[0].opaqueEvidence.notes.push('并发修改');
  const unchanged=structuredClone(changed);
  await assert.rejects(commands.restoreWorkspaceSelectionCopy(changed,persisted,'undo'),/stale|changed/i);
  assert.deepEqual(changed,unchanged);
});

test('partial selection does not copy external relation or its citation',async()=>{
  const before=sample(),req={...request(newTarget),selectedNodeDisplayIds:['node:a:letters']};
  const plan=await commands.planWorkspaceSelectionCopy(before,req,ids());
  assert.equal(plan.canCommit,true);assert.deepEqual(plan.citations,[]);
  const committed=await commands.commitWorkspaceSelectionCopy(before,plan);
  assert.deepEqual(committed.workspace.relations,before.relations);
  assert.deepEqual(committed.workspace.citations,before.citations);
});

test('invalid citation resources and duplicate identities fail without touching input',async()=>{
  const before=sample(),missing=structuredClone(before);
  missing.sourceVersions=missing.sourceVersions.filter(version=>version.versionId!=='v2');
  const untouched=structuredClone(missing);
  await assert.rejects(commands.planWorkspaceSelectionCopy(missing,request(newTarget),ids()),/version|source/i);
  assert.deepEqual(missing,untouched);
  const unique=ids(),repeated=(kind,original)=>kind==='citation'?'citation:verified':unique(kind,original);
  await assert.rejects(commands.planWorkspaceSelectionCopy(before,request(newTarget),repeated),/citation|duplicate/i);
  assert.deepEqual(before,sample());
});

test('stale or tampered preview is rejected without partial graph, view or citation edits',async()=>{
  const before=sample(),plan=await makePlan(before);
  const changed=structuredClone(before);changed.citations[0].opaqueEvidence.notes.push('其他编辑');
  const snapshot=structuredClone(changed);
  await assert.rejects(commands.commitWorkspaceSelectionCopy(changed,plan),/stale|changed/i);
  assert.deepEqual(changed,snapshot);
  const altered=structuredClone(plan);altered.citations[0].newRelationId='relation:outside';
  await assert.rejects(commands.commitWorkspaceSelectionCopy(before,altered),/plan|preview|changed|invalid/i);
  assert.deepEqual(before,sample());
});

test('existing UI copy path stays blocked until it can publish citation resources',async()=>{
  const before=sample(),decoded=await decodeWorkspaceV2(JSON.stringify(before));
  const old=commands.planSelectedLayerCopy(decoded.views[0],decoded.editor.snapshot,
    {...request(newTarget),citations:before.citations},ids());
  assert.equal(old.canCommit,false);
  assert.ok(old.conflicts.some(item=>item.kind==='citation-copy-not-supported'));
});

test('existing target style remains unchanged when citation copy commits',async()=>{
  const before=sample();
  before.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{layers:[
    {layerId:'layer:target',style:{fill:'#123456'}}]}};
  const snapshot=structuredClone(before),plan=await makePlan(before,existingTarget);
  assert.equal(plan.canCommit,true);assert.deepEqual(plan.conflicts,[]);
  const result=await commands.commitWorkspaceSelectionCopy(before,plan);
  assert.deepEqual(result.workspace.views[0].authoredStyles,before.views[0].authoredStyles);
  assert.deepEqual(result.workspace.citations.at(-1),{...before.citations[0],id:'copy:citation:1',
    target:{...before.citations[0].target,id:'copy:relation:1'}});
  assert.deepEqual(await commands.restoreWorkspaceSelectionCopy(result.workspace,result.history,'undo'),before);
  assert.deepEqual(before,snapshot);
});

test('every citation of a copied relation receives its own identity and retains its evidence',async()=>{
  const before=sample();
  before.citations.push({id:'citation:second',target:{kind:'relation',id:'relation:letter'},
    locator:locator('v1','p1'),originalLocator:locator('v1','p1'),status:'unverified',
    opaqueEvidence:{notes:['第二条证据']}});
  const snapshot=structuredClone(before),plan=await makePlan(before);
  assert.deepEqual(plan.citations.map(item=>[item.sourceCitationId,item.newCitationId,item.newRelationId]),[
    ['citation:verified','copy:citation:1','copy:relation:1'],
    ['citation:second','copy:citation:2','copy:relation:1']]);
  const result=await commands.commitWorkspaceSelectionCopy(before,plan);
  assert.deepEqual(result.workspace.citations.slice(0,before.citations.length),before.citations);
  assert.deepEqual(result.workspace.citations.slice(-2),[before.citations[0],before.citations[3]].map((item,index)=>({
    ...item,id:`copy:citation:${index+1}`,target:{...item.target,id:'copy:relation:1'}})));
  assert.deepEqual(before,snapshot);
});

test('a real named snapshot is readable in preview but cannot be changed by this generic transaction',async()=>{
  const before=JSON.parse(await readFile(new URL('./fixtures/named-snapshot-gui.json',import.meta.url),'utf8'));
  const snapshot=structuredClone(before),plan=await makePlan(before);
  assert.equal(plan.canCommit,false);
  assert.ok(plan.conflicts.some(item=>item.kind==='named-snapshot-write-not-supported'));
  await assert.rejects(commands.commitWorkspaceSelectionCopy(before,plan),/named snapshot/i);
  assert.deepEqual(before,snapshot);
  const future=structuredClone(before);future.mailuoLocalSnapshot.version=99;
  const futurePlan=await makePlan(future);
  await assert.rejects(commands.commitWorkspaceSelectionCopy(future,futurePlan),/named snapshot/i);
  assert.equal(future.mailuoLocalSnapshot.version,99);
  const unrelated=sample();unrelated.mailuoLocalSnapshot={format:'unrelated-extension',version:1,data:'keep'};
  const unrelatedResult=await commands.commitWorkspaceSelectionCopy(unrelated,await makePlan(unrelated));
  assert.deepEqual(unrelatedResult.workspace.mailuoLocalSnapshot,unrelated.mailuoLocalSnapshot);
});

test('tampered serialized history is rejected before any restoration',async()=>{
  const before=sample(),committed=await commands.commitWorkspaceSelectionCopy(before,await makePlan(before));
  const altered=JSON.parse(JSON.stringify(committed.history));
  altered.after.citations.at(-1).locator.pageId='p1';
  const unchanged=structuredClone(committed.workspace);
  await assert.rejects(commands.restoreWorkspaceSelectionCopy(committed.workspace,altered,'undo'),/stale|changed|history/i);
  assert.deepEqual(committed.workspace,unchanged);
  const forged=JSON.parse(JSON.stringify(committed.history));
  forged.before.citations[0].status='unverified';
  await assert.rejects(commands.restoreWorkspaceSelectionCopy(committed.workspace,forged,'undo'),/stale|changed|history/i);
  assert.deepEqual(committed.workspace,unchanged);
});

test('a workspace changed while commit or undo is pending is rejected',async()=>{
  const before=sample(),plan=await makePlan(before);
  const pendingCommit=commands.commitWorkspaceSelectionCopy(before,plan);
  before.citations[0].opaqueEvidence.notes.push('并发编辑');
  const concurrentlyChanged=structuredClone(before);
  await assert.rejects(pendingCommit,/stale|changed/i);
  assert.deepEqual(before,concurrentlyChanged);
  const fresh=sample(),committed=await commands.commitWorkspaceSelectionCopy(fresh,await makePlan(fresh));
  const pendingUndo=commands.restoreWorkspaceSelectionCopy(committed.workspace,committed.history,'undo');
  committed.workspace.citations[0].opaqueEvidence.notes.push('并发编辑');
  const changedResult=structuredClone(committed.workspace);
  await assert.rejects(pendingUndo,/stale|changed/i);
  assert.deepEqual(committed.workspace,changedResult);
});

test('copying two displays of one relation creates two relations with separate copied citations',async()=>{
  const before=sample(),snapshot=structuredClone(before);
  const selectedAcrossLayers=['node:a:letters','node:b:letters','node:a:people','node:b:people'];
  const req={viewId:'view:layers',selectedNodeDisplayIds:selectedAcrossLayers,targets:[
    newTarget,{sourceLayerId:'layer:people',newLayer:{id:'layer:copy:people',name:'人物副本',visible:true}}]};
  const plan=await commands.planWorkspaceSelectionCopy(before,req,ids());
  assert.equal(plan.canCommit,true);assert.equal(plan.relations.length,2);
  assert.deepEqual(plan.citations.map(item=>[item.sourceCitationId,item.newCitationId,item.newRelationId]),[
    ['citation:verified','copy:citation:1','copy:relation:1'],
    ['citation:verified','copy:citation:2','copy:relation:2']]);
  const result=await commands.commitWorkspaceSelectionCopy(before,plan);
  assert.deepEqual(result.workspace.citations.slice(-2),[1,2].map(index=>({...before.citations[0],
    id:`copy:citation:${index}`,target:{...before.citations[0].target,id:`copy:relation:${index}`}})));
  assert.deepEqual(before,snapshot);
});

test('the versioned transaction refuses an unknown newer workspace without changing or converting it',async()=>{
  const newer=sample();newer.formatVersion='0.5.4';
  newer.relations[0].opaqueFutureState={pending:true,reason:'fixture only'};
  const snapshot=structuredClone(newer),bytes=JSON.stringify(newer);
  await assert.rejects(commands.planWorkspaceSelectionCopy(newer,request(newTarget),ids()),/unsupported/i);
  assert.deepEqual(newer,snapshot);assert.equal(JSON.stringify(newer),bytes);
});

test('namesake records remain distinct when copying a cited relation into an existing layer',async()=>{
  const before=sample();before.records.find(item=>item.id==='person:d').fields.name='甲';
  const namesakes={...labels,'person:d':'甲'},base={...request(existingTarget),recordLabels:namesakes};
  const unresolved=await commands.planWorkspaceSelectionCopy(before,base,ids());
  assert.equal(unresolved.canCommit,false);
  assert.ok(unresolved.conflicts.some(item=>item.kind==='name-collision'&&item.sourceDisplayId==='node:a:letters'));
  const forbidden=await commands.planWorkspaceSelectionCopy(before,{...base,resolutions:{
    'node:a:letters':{kind:'reuse-display',displayId:'node:d:target'}}},ids());
  assert.equal(forbidden.canCommit,false);
  assert.ok(forbidden.conflicts.some(item=>item.kind==='identity-merge-not-supported'));
  const allowed=await commands.planWorkspaceSelectionCopy(before,{...base,resolutions:{
    'node:a:letters':{kind:'keep-both'}}},ids());
  const after=(await commands.commitWorkspaceSelectionCopy(before,allowed)).workspace;
  const nodes=after.views[0].authoredDisplay.nodeDisplays;
  assert.equal(nodes.find(item=>item.id==='node:d:target').entityId,'person:d');
  assert.equal(nodes.find(item=>item.id==='copy:node-display:1').entityId,'person:a');
  assert.deepEqual(after.records,before.records);
  assert.equal(after.citations.at(-1).target.id,'copy:relation:1');
});

test('new-layer styles and cited relation evidence are copied together',async()=>{
  const before=sample();before.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{layers:[{layerId:'layer:letters',style:{fill:'#445566'}}],displays:[
      {nodeDisplayId:'node:a:letters',style:{shape:'square'}}]},
    edge:{layers:[{layerId:'layer:letters',style:{widthPx:2}}],displays:[
      {displayId:'display:letter:letters',style:{color:'#778899'},branches:[{branchId:'sender',style:{line:'dashed'}}]}]}};
  const old=structuredClone(before.views[0].authoredStyles),plan=await makePlan(before);
  const committed=await commands.commitWorkspaceSelectionCopy(before,plan),styles=committed.workspace.views[0].authoredStyles;
  assert.deepEqual(styles.node.layers,[...old.node.layers,{layerId:'layer:copy',style:{fill:'#445566'}}]);
  assert.deepEqual(styles.node.displays,[...old.node.displays,{nodeDisplayId:'copy:node-display:1',style:{shape:'square'}}]);
  assert.deepEqual(styles.edge.layers,[...old.edge.layers,{layerId:'layer:copy',style:{widthPx:2}}]);
  assert.deepEqual(styles.edge.displays,[...old.edge.displays,{displayId:'copy:relation-display:1',
    style:{color:'#778899'},branches:[{branchId:'copy:branch:1',style:{line:'dashed'}}]}]);
  assert.equal(committed.workspace.citations.at(-1).target.id,'copy:relation:1');
  const undone=await commands.restoreWorkspaceSelectionCopy(committed.workspace,committed.history,'undo');
  assert.deepEqual(undone,before);
});
