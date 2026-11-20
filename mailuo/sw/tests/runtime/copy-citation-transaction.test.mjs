import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2} from '../../dist/package-io/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const source=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const locator=(versionId,pageId)=>({sourceId:'source:letter',versionId,pageId,range:{start:0,end:2},excerpt:'甲乙',opaqueLocator:{keep:true}});
function sample(){
  const workspace={...structuredClone(source),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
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
  assert.equal(typeof commands.planCitationPreservingCopyV2,'function','V2 copy preview must be exported');
  return commands.planCitationPreservingCopyV2(workspace,request(target),ids());
}
function assertExpected(before,after,targetId){
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.sources,before.sources);
  assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.views[1],before.views[1]);
  for(const relation of before.relations)assert.deepEqual(after.relations.find(item=>item.id===relation.id),relation);
  assert.equal(after.relations.length,before.relations.length+1);
  const newRelation=after.relations.find(item=>item.id==='copy:relation:1');
  assert.ok(newRelation);assert.deepEqual(newRelation.roles,before.relations[0].roles);
  assert.deepEqual(newRelation.fields,before.relations[0].fields);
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
    assert.deepEqual(plan.citations,[{sourceCitationId:'citation:verified',newCitationId:'copy:citation:1',
      sourceRelationId:'relation:letter',newRelationId:'copy:relation:1'}]);
    assert.deepEqual(before,snapshot,'preview must not mutate the workspace');
    const committed=await commands.commitCitationPreservingCopyV2(before,plan);
    assertExpected(before,committed.workspace,id);
    assert.deepEqual(before,snapshot,'commit stages changes on a private copy');
    await decodeWorkspaceV2(JSON.stringify(committed.workspace));
  }
});

test('one undo and redo restore relation, layer display and citation together',async()=>{
  const before=sample(),plan=await makePlan(before),committed=await commands.commitCitationPreservingCopyV2(before,plan);
  const persisted=JSON.parse(JSON.stringify(committed.history));
  const undone=await commands.restoreCitationPreservingCopyV2(committed.workspace,persisted,'undo');
  assert.deepEqual(undone,before);
  const redone=await commands.restoreCitationPreservingCopyV2(undone,persisted,'redo');
  assert.deepEqual(redone,committed.workspace);
  const changed=structuredClone(committed.workspace);changed.citations[0].opaqueEvidence.notes.push('并发修改');
  const unchanged=structuredClone(changed);
  await assert.rejects(commands.restoreCitationPreservingCopyV2(changed,persisted,'undo'),/stale|changed/i);
  assert.deepEqual(changed,unchanged);
});

test('partial selection does not copy external relation or its citation',async()=>{
  const before=sample(),req={...request(newTarget),selectedNodeDisplayIds:['node:a:letters']};
  const plan=await commands.planCitationPreservingCopyV2(before,req,ids());
  assert.equal(plan.canCommit,true);assert.deepEqual(plan.citations,[]);
  const committed=await commands.commitCitationPreservingCopyV2(before,plan);
  assert.deepEqual(committed.workspace.relations,before.relations);
  assert.deepEqual(committed.workspace.citations,before.citations);
});

test('invalid citation resources and duplicate identities fail without touching input',async()=>{
  const before=sample(),missing=structuredClone(before);
  missing.sourceVersions=missing.sourceVersions.filter(version=>version.versionId!=='v2');
  const untouched=structuredClone(missing);
  await assert.rejects(commands.planCitationPreservingCopyV2(missing,request(newTarget),ids()),/version|source/i);
  assert.deepEqual(missing,untouched);
  const unique=ids(),repeated=(kind,original)=>kind==='citation'?'citation:verified':unique(kind,original);
  await assert.rejects(commands.planCitationPreservingCopyV2(before,request(newTarget),repeated),/citation|duplicate/i);
  assert.deepEqual(before,sample());
});

test('stale or tampered preview is rejected without partial graph, view or citation edits',async()=>{
  const before=sample(),plan=await makePlan(before);
  const changed=structuredClone(before);changed.citations[0].opaqueEvidence.notes.push('其他编辑');
  const snapshot=structuredClone(changed);
  await assert.rejects(commands.commitCitationPreservingCopyV2(changed,plan),/stale|changed/i);
  assert.deepEqual(changed,snapshot);
  const altered=structuredClone(plan);altered.citations[0].newRelationId='relation:outside';
  await assert.rejects(commands.commitCitationPreservingCopyV2(before,altered),/plan|preview|changed|invalid/i);
  assert.deepEqual(before,sample());
});

test('existing UI copy path stays blocked until it can publish citation resources',async()=>{
  const before=sample(),decoded=await decodeWorkspaceV2(JSON.stringify(before));
  const old=commands.planSelectedLayerCopy(decoded.views[0],decoded.editor.snapshot,
    {...request(newTarget),citations:before.citations},ids());
  assert.equal(old.canCommit,false);
  assert.ok(old.conflicts.some(item=>item.kind==='citation-copy-not-supported'));
});

test('existing target style remains a guarded conflict',async()=>{
  const before=sample();
  before.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{layers:[
    {layerId:'layer:target',style:{fill:'#123456'}}]}};
  const snapshot=structuredClone(before),plan=await makePlan(before,existingTarget);
  assert.equal(plan.canCommit,false);assert.ok(plan.conflicts.some(item=>item.kind==='style-copy-not-supported'));
  await assert.rejects(commands.commitCitationPreservingCopyV2(before,plan),/conflict|blocked/i);
  assert.deepEqual(before,snapshot);
});
