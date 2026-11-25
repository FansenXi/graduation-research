import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi,previewNodeDeletionBatchV3} from '../../dist/workspace-commands/src/index.js';
import {previewNodeDisplayDeletion} from '../../dist/workspace-commands/src/node-display-deletion.js';

const source=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function fixture(){
  const w=structuredClone(source);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};w.views.pop();
  w.schema.relationTypes.push({id:'binary',version:1,roles:{source:{min:1,max:1},target:{min:1,max:1}},fields:[]});
  w.relations.push({id:'binary:r',typeId:'binary',schemaVersion:1,roles:{source:['person:a'],target:['person:b']},fields:{}});
  const view=w.views[0],config=view.authoredDisplay;
  config.relationDisplays.push({id:'binary:display',relationId:'binary:r',layerId:'layer:letters',branches:[{id:'source',role:'source',participantId:'person:a',nodeDisplayId:'node:a:letters'},{id:'target',role:'target',participantId:'person:b',nodeDisplayId:'node:b:letters'}]});
  config.transitions=[{id:'route',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  view.authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#123456'}},{nodeDisplayId:'node:a:people',style:{fill:'#654321'}}]},edge:{displays:[{displayId:'binary:display',branches:[{branchId:'source',style:{color:'#123456'}},{branchId:'target',style:{color:'#654321'}}]}]}};
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'证据'}]}];
  w.citations=[{id:'citation:r',target:{kind:'relation',id:'binary:r'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'证据'},status:'unverified'}];
  w.citations.push({...structuredClone(w.citations[0]),id:'citation:keep',target:{kind:'relation',id:'relation:letter'}});
  return migrateWorkspaceV2ToV3(w);
}
async function act(api,session,id,action){const req={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,req))).session;}

test('specific displays, dependencies and local styles commit as one reversible action',async()=>{
  const before=await fixture(),copy=structuredClone(before),intent={viewId:'view:layers',displayIds:['node:a:letters','node:b:people']};
  const plan=await previewNodeDisplayDeletion(before,intent);assert.deepEqual(before,copy);assert.equal(plan.nodes.length,2);assert.equal(plan.transitions.length,1);
  const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(before.id,before);
  session=await act(api,session,'remove',{kind:'edit',operations:plan.operations});const after=structuredClone(session.workspace),v=after.views[0];
  assert.deepEqual(after.records,before.records);assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.sources,before.sources);assert.deepEqual(after.citations,before.citations);
  assert.ok(!v.authoredDisplay.nodeDisplays.some(item=>intent.displayIds.includes(item.id)));assert.deepEqual(v.authoredStyles.node.displays.map(item=>item.nodeDisplayId),['node:a:people']);
  assert.deepEqual(v.authoredStyles.edge.displays.find(item=>item.displayId==='binary:display').branches.map(item=>item.branchId),['target']);
  session=await act(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,before);session=await act(api,session,'redo',{kind:'redo'});assert.deepEqual(session.workspace,after);
});

test('reject invalid selection and opaque references while preserving unrelated style extensions',async()=>{
  const before=await fixture();await assert.rejects(previewNodeDisplayDeletion(before,{viewId:'view:layers',displayIds:['node:a:letters','node:a:letters']}));
  const opaque=structuredClone(before);opaque.views[0].vendor={selected:'node:a:letters'};await assert.rejects(previewNodeDisplayDeletion(opaque,{viewId:'view:layers',displayIds:['node:a:letters']}),/扩展/);
  const selected=structuredClone(before);selected.views[0].authoredDisplay.nodeDisplays.find(d=>d.id==='node:a:letters').custom='独立说明';selected.views[0].authoredStyles.node.displays[0].style.vendor={note:'unknown'};
  const local=await previewNodeDisplayDeletion(selected,{viewId:'view:layers',displayIds:['node:a:letters']});assert.ok(local.operations.length);
  selected.views[0].vendor={selected:'node:a:letters'};await assert.rejects(previewNodeDisplayDeletion(selected,{viewId:'view:layers',displayIds:['node:a:letters']}),/扩展/);
  const other=structuredClone(before);other.views[0].authoredStyles.node.displays[1].style.vendor={note:'unrelated'};const plan=await previewNodeDisplayDeletion(other,{viewId:'view:layers',displayIds:['node:a:letters']});assert.ok(plan.operations.length);
});

test('citation target field is not mistaken for a target-named branch; actual unknown references remain blocked',async()=>{
  const before=await fixture(),op={type:'record.delete-linked.batch',items:[{id:'person:a',expectedRevision:0},{id:'person:b',expectedRevision:0}]};
  const plan=await previewNodeDeletionBatchV3(before,op);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockedDeletions));
  const opaque=structuredClone(before);opaque.citations.find(item=>item.id==='citation:keep').target.vendor={ref:'person:a'};const blocked=await previewNodeDeletionBatchV3(opaque,op);assert.equal(blocked.canCommit,false);assert.ok(blocked.blockedDeletions.some(item=>item.blockers.some(reason=>reason.kind==='opaque-resource')));
});

test('ordinary same-name arrays do not bypass unknown-reference protection',async()=>{
  const before=await fixture(),type=before.schema.relationTypes.find(item=>item.id==='fixture.correspondence');
  type.fields.push({id:'source_ids',dataType:'array'},{id:'evidence',dataType:'array'});
  const relation=before.relations.find(item=>item.id==='relation:letter');
  relation.fields.source_ids=['person:b'];relation.fields.evidence=[{sourceId:'person:b'}];
  const saved=structuredClone(before),op={type:'record.delete-linked.batch',items:[{id:'person:b',expectedRevision:0}]};
  const plan=await previewNodeDeletionBatchV3(before,op);
  assert.equal(plan.canCommit,false);assert.ok(plan.blockedDeletions.some(item=>item.blockers.some(reason=>reason.kind==='opaque-resource')));
  assert.deepEqual(before,saved);
});

test('a declared record source list is not an opaque reference to an equally named record',async()=>{
  const before=await fixture();before.schema.recordTypes[0].fields.push({id:'archiveList',dataType:'source-reference-list'});
  before.sources.push({id:'person:b',title:'同名来源'});before.records.find(item=>item.id==='person:a').fields.archiveList=['person:b'];
  const plan=await previewNodeDeletionBatchV3(before,{type:'record.delete-linked.batch',items:[{id:'person:b',expectedRevision:0}]});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockedDeletions));
  const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(before.id,before);
  session=await act(api,session,'delete-typed-source',{kind:'edit',operations:[plan.operation]});
  assert.deepEqual(session.workspace.records.find(item=>item.id==='person:a').fields.archiveList,['person:b']);
  assert.ok(session.workspace.sources.some(item=>item.id==='person:b'));
  session=await act(api,session,'undo-typed-source',{kind:'undo'});assert.deepEqual(session.workspace,before);
});
