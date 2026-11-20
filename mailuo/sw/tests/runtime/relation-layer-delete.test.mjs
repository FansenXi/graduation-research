import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToProject,decodeProject} from '../../dist/project-files/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const operation={type:'relation.layer.delete',viewId:'view:layers',displayId:'display:letter:letters',expectedRelationRevision:0};
function workspace({shared=false}={}){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  if(!shared)w.views[0].authoredDisplay.relationDisplays.pop();
  w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[
    {displayId:'display:letter:letters',style:{color:'#123456'},branches:[{branchId:'recipient',style:{name:'收信'}}]},
    ...(shared?[{displayId:'display:letter:people',style:{color:'#654321'}}]:[])]}};
  w.sources.push({id:'source:extra',title:'补充来源'});
  w.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'array'});
  w.relations[0].fields.source_ids=['source:letter','source:extra'];
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'证据'}]}];
  w.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'证据'},status:'unverified'}];
  return w;
}

test('deleting an unshared relation removes its current-layer displays and direct citation in one undo',async()=>{
  const before=workspace(),snapshot=structuredClone(before);
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'delete-relation');
  assert.equal(plan.relationId,'relation:letter');assert.equal(plan.layerId,'layer:letters');
  assert.deepEqual(plan.displayIds,['display:letter:letters']);
  assert.deepEqual(plan.citations.map(c=>[c.citationId,c.action]),[['citation:r','remove']]);
  assert.deepEqual(plan.preservedSources.map(s=>s.id),['source:letter','source:extra']);
  const result=await commands.stageRelationLayerDeletion(before,plan),after=result.workspace;
  assert.deepEqual(after.relations,[]);assert.deepEqual(after.citations,[]);
  assert.deepEqual(after.views[0].authoredDisplay.relationDisplays,[]);
  assert.deepEqual(after.views[0].authoredStyles.edge.displays,[]);
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.sources,before.sources);
  assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.views[1],before.views[1]);
  assert.deepEqual(before,snapshot);
  assert.deepEqual(await commands.undoRelationLayerDeletion(after,result.history),before);
  assert.deepEqual(await commands.redoRelationLayerDeletion(before,result.history),after);
  const stale=structuredClone(before);stale.views[0].label='其他修改';
  await assert.rejects(commands.stageRelationLayerDeletion(stale,plan),/stale|changed/i);
});

test('all same-relation displays in this layer are removed while other layers and evidence remain',async()=>{
  const before=workspace({shared:true}),config=before.views[0].authoredDisplay;
  config.relationDisplays.push({...structuredClone(config.relationDisplays[0]),id:'display:letter:also-letters'});
  const plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'remove-layer-displays');
  assert.deepEqual(plan.displayIds,['display:letter:letters','display:letter:also-letters']);
  assert.ok(plan.retainedBy.some(item=>item.kind==='display'&&item.displayId==='display:letter:people'));
  assert.deepEqual(plan.citations.map(c=>[c.citationId,c.action]),[['citation:r','retain']]);
  const result=await commands.stageRelationLayerDeletion(before,plan),after=result.workspace;
  assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.citations,before.citations);
  assert.deepEqual(after.views[0].authoredDisplay.relationDisplays,[before.views[0].authoredDisplay.relationDisplays[1]]);
  assert.deepEqual(after.views[0].authoredStyles.edge.displays,[before.views[0].authoredStyles.edge.displays[1]]);
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.sources,before.sources);
  assert.deepEqual(await commands.undoRelationLayerDeletion(after,result.history),before);
  assert.deepEqual(await commands.redoRelationLayerDeletion(before,result.history),after);
});

test('other live resources and unscoped views explicitly retain the relation and its citation',async()=>{
  const variants=[
    w=>{w.organization={version:1,lineages:[{id:'lineage',skeletonIds:['person:a'],baseRelationIds:['relation:letter'],steps:[]}]};},
    w=>{w.contextVersions=[{archive:{relation:'relation:letter'}}];},
    w=>{w.extension={reference:'relation:letter'};},
    w=>{w.views[1].authoredDisplay={format:'future-unknown',version:4};},
  ];
  for(const mutate of variants){
    const before=workspace();mutate(before);const plan=await commands.previewRelationLayerDeletion(before,operation);
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'remove-layer-displays');
    assert.ok(plan.retainedBy.length>0,JSON.stringify(plan));
    const result=await commands.stageRelationLayerDeletion(before,plan);
    assert.deepEqual(result.workspace.relations,before.relations);assert.deepEqual(result.workspace.citations,before.citations);
    assert.deepEqual(await commands.undoRelationLayerDeletion(result.workspace,result.history),before);
  }
});

test('opaque references to a removed display or branch block with no partial changes',async()=>{
  for(const mutate of [
    w=>{w.extension={target:'display:letter:letters'};},
    w=>{w.views[0].custom={'display:letter:letters':true};},
    w=>{w.views[0].authoredStyles.vendor={branch:'recipient'};},
  ]){
    const before=workspace();mutate(before);const snapshot=structuredClone(before);
    const plan=await commands.previewRelationLayerDeletion(before,operation);
    assert.equal(plan.canCommit,false,JSON.stringify(plan));assert.ok(plan.blockers.some(item=>item.kind==='opaque-resource'));
    await assert.rejects(commands.stageRelationLayerDeletion(before,plan),/unresolved/);assert.deepEqual(before,snapshot);
  }
});

test('invalid requests, opaque identities and stale operation proofs are rejected',async()=>{
  const before=workspace(),snapshot=structuredClone(before),plan=await commands.previewRelationLayerDeletion(before,operation);
  assert.match(plan.previewSha256,/^[0-9a-f]{64}$/);
  for(const bad of [{...operation,displayId:'missing'},{...operation,expectedRelationRevision:1},
    {...operation,viewId:'view:legacy',expectedPreviewSha256:plan.previewSha256}]){
    const rejected=await commands.previewRelationLayerDeletion(before,bad);assert.equal(rejected.canCommit,false);
  }
  const named=workspace();named.mailuoLocalSnapshot={format:'mailuo-local-snapshot-session',version:2};
  const blocked=await commands.previewRelationLayerDeletion(named,operation);assert.equal(blocked.canCommit,false);
  assert.deepEqual(before,snapshot);
});

test('a pending V3 relation and evidence survive a layer-only deletion and project reopen',async()=>{
  const input=workspace({shared:true});input.schema.relationTypes[0].roles.recipient.min=1;
  const migrated=await migrateWorkspaceV2ToV3(input),del={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const before=(await commands.stageNodeDeletionV3(migrated,await commands.previewNodeDeletionV3(migrated,del))).workspace;
  assert.equal(before.relations[0].mailuoRelationCompletion.status,'incomplete');
  const plan=await commands.previewRelationLayerDeletion(before,{...operation,expectedRelationRevision:1});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'remove-layer-displays');
  const result=await commands.stageRelationLayerDeletion(before,plan);
  const bytes=await convertWorkspaceToProject(new TextEncoder().encode(JSON.stringify(result.workspace)),{name:'关系删除',sourceName:'pending.json'});
  const reopened=(await decodeProject(bytes)).workspace;
  assert.deepEqual(reopened.relations,before.relations);assert.deepEqual(reopened.citations,before.citations);
  assert.deepEqual(await commands.undoRelationLayerDeletion(reopened,result.history),before);
});
