import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {previewNodeDeletionV3,stageNodeDeletionV3} from '../../dist/workspace-commands/src/index.js';
import * as views from '../../dist/view-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function pendingWorkspace(){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.schema.relationTypes[0].roles.recipient={min:1,max:1};w.schema.relationTypes[0].roles.carrier={min:1,max:1};
  w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});w.relations[0].roles.carrier=['person:c'];
  w.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:200,y:120}});
  w.views[0].authoredDisplay.relationDisplays[0].branches.push({id:'carrier',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:people'});
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'原文后续'}]}];
  w.citations=[{id:'cite:letter',target:{kind:'relation',id:'relation:letter'},status:'verified',
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'原文'}}];
  const v3=await migrateWorkspaceV2ToV3(w),operation={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const plan=await previewNodeDeletionV3(v3,operation);assert.equal(plan.canCommit,true);
  const pending=(await stageNodeDeletionV3(v3,plan)).workspace,decoded=await decodeWorkspaceV3(JSON.stringify(pending));
  return {pending,graph:decoded.editor.snapshot,schema:decoded.editor.schema,config:decoded.views[0].authoredDisplay};
}
const query=(sample,nodeDisplayId,extra={})=>({viewId:'view:layers',config:sample.config,graph:sample.graph,schema:sample.schema,nodeDisplayId,
  allowIncompleteRelations:true,citationIndex:sample.pending.citations,sourceVersions:sample.pending.sourceVersions,...extra});

test('a schema-valid V3 incomplete relation supports both ways between its real surviving branches',async()=>{
  const sample=await pendingWorkspace(),before=structuredClone({pending:sample.pending,graph:sample.graph,config:sample.config});
  const strict=views.queryCrossLayerRelationCandidates(query(sample,'node:a:letters',{allowIncompleteRelations:false}));
  assert.deepEqual(strict.candidates,[]);assert.ok(strict.issues.some(issue=>issue.reason==='relation-invalid'));
  const forward=views.resolveAuthoredLayerNavigation({...query(sample,'node:a:letters'),targetLayerId:'layer:people'});
  assert.equal(forward.kind,'target');assert.equal(forward.target.nodeDisplayId,'node:c:people');
  const relation=forward.target.relations[0];
  assert.deepEqual(relation.from.branches.map(item=>[item.role,item.participantId]),[['sender','person:a'],['author','person:a']]);
  assert.deepEqual(relation.to.branches.map(item=>[item.role,item.participantId]),[['carrier','person:c']]);
  assert.equal(relation.relation.mailuoRelationCompletion.status,'incomplete');
  assert.deepEqual(relation.evidence.citations[0].locatorCheck,{state:'verified',reason:'locator-matches-source-version'});
  assert.deepEqual(relation.evidence.citations[0].reference,sample.pending.citations[0]);
  const reverse=views.resolveAuthoredLayerNavigation({...query(sample,'node:c:people'),targetLayerId:'layer:letters'});
  assert.equal(reverse.kind,'target');assert.equal(reverse.target.nodeDisplayId,'node:a:letters');
  assert.deepEqual(reverse.target.relations[0].from.branches.map(item=>item.role),['carrier']);
  assert.deepEqual(views.authoredLayerDestinations(sample.config,'node:a:letters','enter'),[]);
  assert.deepEqual({pending:sample.pending,graph:sample.graph,config:sample.config},before);
});

test('multiple real destinations require an explicit choice or a recorded creation order',async()=>{
  const sample=await pendingWorkspace(),display=sample.config.relationDisplays[0];
  sample.config.nodeDisplays.push({id:'node:c:second',entityId:'person:c',layerId:'layer:people'});
  display.branches.push({id:'carrier:second',role:'carrier',participantId:'person:c',nodeDisplayId:'node:c:second'});
  const base={...query(sample,'node:a:letters'),targetLayerId:'layer:people'},before=structuredClone(sample.config);
  const unresolved=views.resolveAuthoredLayerNavigation(base);
  assert.equal(unresolved.kind,'choice-required');assert.equal(unresolved.reason,'creation-order-unavailable');
  const selected=views.resolveAuthoredLayerNavigation({...base,preferredTargetId:'node:c:people'});
  assert.equal(selected.kind,'target');assert.equal(selected.target.nodeDisplayId,'node:c:people');
  const earliest=views.resolveAuthoredLayerNavigation({...base,creationOrder:new Map([['node:c:people',9],['node:c:second',2]])});
  assert.equal(earliest.kind,'target');assert.equal(earliest.target.nodeDisplayId,'node:c:second');
  sample.config.layers.find(item=>item.id==='layer:people').visible=false;
  assert.equal(views.resolveAuthoredLayerNavigation({...base,preferredTargetId:'node:c:people'}).target.visible,false);
  sample.config.layers.find(item=>item.id==='layer:people').visible=true;assert.deepEqual(sample.config,before);
});

test('invalid pending markers, missing sources and invalid participant branches do not become routes',async()=>{
  const sample=await pendingWorkspace(),baseline=structuredClone({pending:sample.pending,graph:sample.graph,config:sample.config});
  for(const mutate of [
    s=>{delete s.graph.relations.get('relation:letter').mailuoRelationCompletion;},
    s=>{s.graph.relations.get('relation:letter').mailuoRelationCompletion.missing[0].actual=1;},
    s=>{s.graph.sources.delete('source:letter');},
    s=>{s.graph.records.delete('person:c');},
  ]){
    const changed={...sample,graph:structuredClone(sample.graph),config:structuredClone(sample.config)};mutate(changed);
    const result=views.queryCrossLayerRelationCandidates(query(changed,'node:a:letters'));
    assert.deepEqual(result.candidates,[]);assert.ok(result.issues.some(issue=>issue.reason==='relation-invalid'));
  }
  const changed={...sample,graph:structuredClone(sample.graph),config:structuredClone(sample.config)};
  changed.config.relationDisplays[0].branches.find(item=>item.id==='carrier').role='recipient';
  const branch=views.queryCrossLayerRelationCandidates(query(changed,'node:a:letters'));
  assert.deepEqual(branch.candidates,[]);assert.ok(branch.issues.some(issue=>issue.kind==='branch'));
  assert.deepEqual({pending:sample.pending,graph:sample.graph,config:sample.config},baseline);
});
