import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {previewRelationDeletion,prepareVersionedWorkspaceBatch,createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=structuredClone;
async function input(){
  const w=clone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  const config=w.views[0].authoredDisplay;
  config.relationDisplays.push({...clone(config.relationDisplays[0]),id:'display:letter:another'});
  w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[
    {displayId:'display:letter:letters',style:{color:'#123456'},branches:[{branchId:'recipient',style:{name:'local'}}]},
    {displayId:'display:letter:another',style:{color:'#654321'}},
    {displayId:'display:letter:people',style:{color:'#112233'}}]}};
  w.sources.push({id:'source:other',title:'other'});
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'证据'}]}];
  w.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'证据'},status:'unverified'}];
  w.relations.push({...clone(w.relations[0]),id:'relation:other',fields:{alias:'other'}});
  w.citations.push({...clone(w.citations[0]),id:'citation:other',target:{kind:'relation',id:'relation:other'}});
  w.views[1].authoredDisplay=clone(w.views[0].authoredDisplay);
  w.views[1].authoredStyles=clone(w.views[0].authoredStyles);
  w.views[1].authoredDisplay.relationDisplays=w.views[1].authoredDisplay.relationDisplays.slice(0,1);
  w.views[1].authoredStyles.edge.displays=w.views[1].authoredStyles.edge.displays.slice(0,1);
  const result=await migrateWorkspaceV2ToV3(w);
  result.views[0].authoredDisplay.layers.forEach((layer,index)=>layer.mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:index===0?0:-5.5});
  result.views[1].authoredDisplay.layers.forEach((layer,index)=>layer.mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:index===0?0:-5.5});
  return result;
}
const local={type:'relation.display.remove',viewId:'view:layers',displayId:'display:letter:letters',expectedRelationRevision:0};
const global={type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0};
test('relation preview separates real sources from missing locator history',async()=>{
  const before=await input();before.schema.relationTypes[0].fields.push({id:'evidence',dataType:'array'});
  before.relations[0].fields.evidence=['source:not-a-reference'];
  const citation=before.citations[0];citation.originalLocator={...citation.locator,sourceId:'source:missing-original'};
  citation.history=[{...citation.locator,sourceId:'source:missing-history'}];
  const saved=clone(before),preview=await previewRelationDeletion(before,global);
  assert.deepEqual(preview.preservedSourceIds,['source:letter']);
  assert.deepEqual(preview.missingSourceIds,['source:missing-original','source:missing-history']);
  assert.deepEqual(before,saved);
});
test('relation preview handles only missing or only present sources',async()=>{
  for(const missing of [true,false]){
    const before=await input();before.citations[0].locator.sourceId=missing?'source:absent':'source:letter';
    delete before.relations[0].fields.source_id;
    const saved=clone(before),preview=await previewRelationDeletion(before,global);
    assert.deepEqual(preview.preservedSourceIds,missing?[]:['source:letter']);
    assert.deepEqual(preview.missingSourceIds,missing?['source:absent']:[]);
    assert.deepEqual(before,saved);
  }
});
async function commit(base,op){
  const preview=await previewRelationDeletion(base,op);
  assert.equal(preview.canCommit,true,JSON.stringify(preview.blockers));
  return (await prepareVersionedWorkspaceBatch(base,[{...op,expectedPreviewSha256:preview.previewSha256}])).workspace;
}
async function act(api,session,id,action){
  const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};
  return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
}

test('remove a single display and the last display without deleting relation or evidence',async()=>{
  const before=await input(),snapshot=clone(before),after=await commit(before,local);
  assert.deepEqual(before,snapshot);
  const a=after.views[0].authoredDisplay.relationDisplays;
  assert.deepEqual(a.map(d=>d.id),['display:letter:people','display:letter:another']);
  assert.deepEqual(after.views[0].authoredStyles.edge.displays.map(d=>d.displayId),['display:letter:another','display:letter:people']);
  assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.citations,before.citations);
  assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.sourceVersions,before.sourceVersions);
  let last=after;
  for(const displayId of ['display:letter:people','display:letter:another'])
    last=await commit(last,{...local,displayId});
  assert.deepEqual(last.views[0].authoredDisplay.relationDisplays,[]);
  last=await commit(last,{...local,viewId:last.views[1].id});
  assert.deepEqual(last.views[1].authoredDisplay.relationDisplays,[]);
  assert.deepEqual(last.relations,before.relations);assert.deepEqual(last.citations,before.citations);
});

test('delete relation and direct citations across layers in a single interleaved history entry',async()=>{
  const before=await input(),api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('test:delete',before);
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(before.records[0]),fields:{...before.records[0].fields,name:'renamed'}}};
  session=await act(api,session,'rename',{kind:'edit',operations:[rename]});const renamed=clone(session.workspace);
  const plan=await previewRelationDeletion(renamed,global);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.displays.length,4);
  assert.deepEqual(plan.citationIds,['citation:r']);
  session=await act(api,session,'delete',{kind:'edit',operations:[{...global,expectedPreviewSha256:plan.previewSha256}]});
  const deleted=clone(session.workspace),expected=clone(renamed);
  expected.relations=expected.relations.filter(r=>r.id!=='relation:letter');
  expected.citations=expected.citations.filter(c=>c.id!=='citation:r');expected.views[0].authoredDisplay.relationDisplays=[];
  expected.views[0].authoredStyles.edge.displays=[];
  expected.views[1].authoredDisplay.relationDisplays=[];expected.views[1].authoredStyles.edge.displays=[];
  assert.deepEqual(deleted,expected);
  session=await act(api,session,'undo-delete',{kind:'undo'});assert.deepEqual(session.workspace,renamed);
  session=await act(api,session,'undo-rename',{kind:'undo'});assert.deepEqual(session.workspace,before);
  session=await act(api,session,'redo-rename',{kind:'redo'});assert.deepEqual(session.workspace,renamed);
  session=await act(api,session,'redo-delete',{kind:'redo'});assert.deepEqual(session.workspace,deleted);
});

test('preview, cancellation, stale plans and strong references do not change workspace or history',async()=>{
  const before=await input(),api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('test:blocked',before);
  const initial=api.serializeWorkspaceSession(session),preview=await previewRelationDeletion(before,global);
  assert.equal(api.serializeWorkspaceSession(session),initial);assert.deepEqual(session.workspace,before);
  const changed=clone(before);changed.views[0].label='changed';
  await assert.rejects(prepareVersionedWorkspaceBatch(changed,[{...global,expectedPreviewSha256:preview.previewSha256}]),/stale|conflict/i);
  await assert.rejects(prepareVersionedWorkspaceBatch(before,[global]),/digest/i);
  for(const mutate of [
    w=>w.extension={reference:'relation:letter'},
    w=>w.extension={reference:'citation:r'},
    w=>w.extension={reference:'display:letter:letters'},
    w=>w.organization={version:1,lineages:[{id:'lineage',skeletonIds:['person:a'],baseRelationIds:['relation:letter'],steps:[]}]},
  ]){
    const blocked=clone(before);mutate(blocked);const original=clone(blocked),plan=await previewRelationDeletion(blocked,global);
    assert.equal(plan.canCommit,false,JSON.stringify(plan));assert.ok(plan.blockers.length);
    await assert.rejects(prepareVersionedWorkspaceBatch(blocked,[{...global,expectedPreviewSha256:plan.previewSha256}]),/conflict/i);
    assert.deepEqual(blocked,original);
    const isolated=createWorkspaceHistoryApi(),blockedSession=await isolated.startWorkspaceSession('blocked',blocked);
    const serialized=isolated.serializeWorkspaceSession(blockedSession);
    await assert.rejects(isolated.prepareHistoryAction(blockedSession,{workspaceId:'blocked',expectedRevision:0,requestId:'blocked',
      action:{kind:'edit',operations:[{...global,expectedPreviewSha256:plan.previewSha256}]}}),/conflict/i);
    assert.equal(isolated.serializeWorkspaceSession(await isolated.loadWorkspaceSession('blocked')),serialized);
  }
  for(const mutate of [
    w=>w.views[0].authoredDisplay.relationDisplays[0].vendor={note:'unknown metadata'},
    w=>w.views[0].authoredStyles.edge.displays[0].style.vendor={note:'unknown metadata'},
  ]){
    const local=clone(before);mutate(local);const plan=await previewRelationDeletion(local,global);
    assert.equal(plan.canCommit,true);const result=await prepareVersionedWorkspaceBatch(local,[{...global,expectedPreviewSha256:plan.previewSha256}]);
    assert.ok(!result.workspace.relations.some(r=>r.id==='relation:letter'));
    local.views[0].vendor={reference:'display:letter:letters'};
    const blocked=await previewRelationDeletion(local,global);assert.equal(blocked.canCommit,false);assert.ok(blocked.blockers.length);
  }
  const old=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:0,requestId:'old',action:{kind:'edit',operations:[{...global,expectedPreviewSha256:preview.previewSha256}]}});
  const edited=await act(api,session,'edit',{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:{...clone(before.records[0]),fields:{...before.records[0].fields,name:'new'}}}]});
  const current=api.serializeWorkspaceSession(edited);
  await assert.rejects(api.commitHistoryAction(session,old),/stale/i);
  assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession(session.workspaceId)),current);
});
