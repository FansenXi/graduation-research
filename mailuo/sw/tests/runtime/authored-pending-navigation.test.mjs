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
const addTransition=(sample,id,upperNodeDisplayId,lowerNodeDisplayId)=>{
  sample.config.transitions=[...(sample.config.transitions??[]),{id,upperNodeDisplayId,lowerNodeDisplayId}];
};

test('pending workspace navigation comes only from saved transitions although the old relation is diagnosed',async()=>{
  const sample=await pendingWorkspace();
  addTransition(sample,'route:a-c','node:a:letters','node:c:people');
  const before=structuredClone({pending:sample.pending,graph:sample.graph,config:sample.config});
  const diagnosed=views.diagnoseAuthoredDisplay(sample.config,sample.graph);
  assert.ok(diagnosed.some(issue=>issue.reason==='relation-display-layer-mismatch'),
    'the cross-layer carrier branch is still reported, not repaired');
  const forward=views.resolveAuthoredLayerNavigation({...query(sample,'node:a:letters'),targetLayerId:'layer:people'});
  assert.equal(forward.kind,'target');assert.equal(forward.target.nodeDisplayId,'node:c:people');
  assert.deepEqual(forward.target.mappingIds,['route:a-c']);
  assert.equal('relations' in forward.target,false);
  const reverse=views.resolveAuthoredLayerNavigation({...query(sample,'node:c:people'),targetLayerId:'layer:letters'});
  assert.equal(reverse.kind,'target');assert.equal(reverse.target.nodeDisplayId,'node:a:letters');
  assert.deepEqual(views.authoredLayerDestinations(sample.config,'node:a:letters','enter').map(destination=>destination.node.id),['node:c:people']);
  assert.deepEqual({pending:sample.pending,graph:sample.graph,config:sample.config},before);
});

test('multiple explicit transitions require a preference or a complete unique creation order',()=>{
  return pendingWorkspace().then(sample=>{
    addTransition(sample,'route:first','node:a:letters','node:c:people');
    sample.config.nodeDisplays.push({id:'node:c:second',entityId:'person:c',layerId:'layer:people'});
    addTransition(sample,'route:second','node:a:letters','node:c:second');
    const base={...query(sample,'node:a:letters'),targetLayerId:'layer:people'},before=structuredClone(sample.config);
    const unresolved=views.resolveAuthoredLayerNavigation(base);
    assert.equal(unresolved.kind,'choice-required');assert.equal(unresolved.reason,'creation-order-unavailable');
    assert.deepEqual(unresolved.candidates.map(candidate=>candidate.nodeDisplayId),['node:c:people','node:c:second']);
    const selected=views.resolveAuthoredLayerNavigation({...base,preferredTargetId:'node:c:second'});
    assert.equal(selected.kind,'target');assert.equal(selected.target.nodeDisplayId,'node:c:second');
    const earliest=views.resolveAuthoredLayerNavigation({...base,creationOrder:new Map([['node:c:people',9],['node:c:second',2]])});
    assert.equal(earliest.kind,'target');assert.equal(earliest.target.nodeDisplayId,'node:c:second');
    const tied=views.resolveAuthoredLayerNavigation({...base,creationOrder:new Map([['node:c:people',2],['node:c:second',2]])});
    assert.equal(tied.kind,'choice-required');assert.equal(tied.reason,'creation-order-ambiguous');
    sample.config.layers.find(item=>item.id==='layer:people').visible=false;
    assert.equal(views.resolveAuthoredLayerNavigation({...base,preferredTargetId:'node:c:people'}).target.visible,false);
    sample.config.layers.find(item=>item.id==='layer:people').visible=true;assert.deepEqual(sample.config,before);
  });
});

test('invalid pending markers and missing evidence never disable a saved transition',async()=>{
  const sample=await pendingWorkspace();
  addTransition(sample,'route:a-c','node:a:letters','node:c:people');
  const baseline=structuredClone({pending:sample.pending,graph:sample.graph,config:sample.config});
  for(const mutate of [
    s=>{delete s.graph.relations.get('relation:letter').mailuoRelationCompletion;},
    s=>{s.graph.relations.get('relation:letter').mailuoRelationCompletion.missing[0].actual=1;},
    s=>{s.graph.sources.delete('source:letter');},
    s=>{s.graph.records.delete('person:c');},
  ]){
    const changed={...sample,graph:structuredClone(sample.graph),config:structuredClone(sample.config)};mutate(changed);
    const result=views.queryCrossLayerRelationCandidates(query(changed,'node:a:letters'));
    assert.deepEqual(result.candidates,[]);assert.ok(result.issues.length,'the invalid ordinary relation still has diagnostics');
    if(changed.graph.records.has('person:c')){
      const navigation=views.resolveAuthoredLayerNavigation({...query(changed,'node:a:letters'),targetLayerId:'layer:people'});
      assert.equal(navigation.kind,'target','navigation depends on the transition, not on relation evidence');
      assert.equal(navigation.target.nodeDisplayId,'node:c:people');
    }
  }
  assert.deepEqual({pending:sample.pending,graph:sample.graph,config:sample.config},baseline);
});
