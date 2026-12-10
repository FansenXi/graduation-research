import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareVersionedWorkspaceBatch,previewRelationDeletion,previewRelationReconnect,stageRelationReconnect,createWorkspaceHistoryApi,createInMemoryWorkspaceHistoryStore} from '../../dist/workspace-commands/src/index.js';

const sample=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function fixture(){
  const w=structuredClone(sample);w.formatVersion='0.5.3';w.exchange={format:'mailuo-exchange',version:1};
  w.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  return w;
}
const viewId='view:layers',layer='layer:letters';
const edit=operations=>[{type:'view.edit',viewId,operations}];
function styles(w){w.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
  node:{layers:[{layerId:layer,style:{fill:'#112233'}},{layerId:'already:missing',style:{fill:'#445566'}}],
    rules:[{id:'rule:letter',priority:1,match:{layerId:layer},style:{fill:'#112233'}}],
    displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square'}},{nodeDisplayId:'already:missing',style:{shape:'circle'}}]},
  edge:{layers:[{layerId:layer,style:{color:'#112233'}}],displays:[{displayId:'display:letter:letters',style:{color:'#112233'},branches:[{branchId:'sender',style:{line:'dotted'}}]}]}};}

test('layer removal cleans precisely its style targets and keeps unrelated invalid targets and archival text',async()=>{
  const w=fixture();styles(w);w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'layer:letters'}]}];
  const before=structuredClone(w),ops=edit([{type:'layer.remove',id:layer}]);
  const preview=await prepareVersionedWorkspaceBatch(w,ops,{preview:true});assert.equal(preview.blocked,undefined);
  const out=await prepareVersionedWorkspaceBatch(w,ops);assert.deepEqual(out.workspace,preview.workspace);assert.deepEqual(w,before);
  const s=out.workspace.views[0].authoredStyles;
  assert.deepEqual(s.node.layers.map(x=>x.layerId),['already:missing']);assert.deepEqual(s.node.displays.map(x=>x.nodeDisplayId),['already:missing']);
  assert.deepEqual(s.node.rules,[]);assert.deepEqual(s.edge.layers,[]);assert.deepEqual(s.edge.displays,[]);
  assert.deepEqual(out.workspace.records,w.records);assert.deepEqual(out.workspace.relations,w.relations);assert.deepEqual(out.workspace.sources,w.sources);assert.deepEqual(out.workspace.sourceVersions,w.sourceVersions);
  const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('structural',w);
  const apply=async(action,id)=>{const plan=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action});session=(await api.commitHistoryAction(session,plan)).session;};
  await apply({kind:'edit',operations:ops},'one');assert.deepEqual(session.workspace,out.workspace);
  await apply({kind:'undo'},'undo');assert.deepEqual(session.workspace,w);await apply({kind:'redo'},'redo');assert.deepEqual(session.workspace,out.workspace);
});

test('removed transitions are checked across view.setting and node move; unrelated extensions survive',async()=>{
  const w=fixture(),c=w.views[0].authoredDisplay;c.relationDisplays=[];c.transitions=[{id:'route:one',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  w.views[0].extension={reference:'route:one',other:'unrelated'};
  const expected=structuredClone(w),next={...c,transitions:[]};
  const alternatives=[edit([{type:'view.setting',key:'authoredDisplay',value:next}]),edit([{type:'node-display.move',id:'node:a:letters',targetLayerId:'layer:people',x:1,y:2,expectedEntityId:'person:a',duplicate:'keep-both',removeTransitions:['route:one']}])];
  for(const ops of alternatives){const p=await prepareVersionedWorkspaceBatch(w,ops,{preview:true});assert.equal(p.blocked,true);assert.match(JSON.stringify(p.structuralPreviews),/extension.reference/);await assert.rejects(prepareVersionedWorkspaceBatch(w,ops),/无法安全处理/);assert.deepEqual(w,expected);}
  w.views[0].extension={other:'unrelated'};const accepted=await prepareVersionedWorkspaceBatch(w,alternatives[1]);assert.deepEqual(accepted.workspace.views[0].extension,{other:'unrelated'});
  assert.deepEqual(accepted.workspace.views[0].authoredDisplay.transitions,[]);
});

test('ordinary text and arrays do not imply relation references, unknown object structure remains protected',async()=>{
  const w=fixture();w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.views[0].authoredDisplay.relationDisplays=w.views[0].authoredDisplay.relationDisplays.slice(0,1);
  w.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:layer,position:{x:200,y:0}});
  w.schema.recordTypes[0].fields.push({id:'text',dataType:'text'},{id:'plain',dataType:'array'});
  w.records[0].fields.text='relation:letter';w.records[0].fields.plain=['relation:letter'];
  const op={type:'relation.branch.reconnect',viewId,displayId:'display:letter:letters',branchId:'recipient',targetNodeDisplayId:'node:c:letters',expectedRelationRevision:0};
  const plan=await previewRelationReconnect(w,op);assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));assert.equal(plan.mode,'in-place');
  const result=await stageRelationReconnect(w,plan);assert.equal(result.workspace.relations[0].roles.recipient[0],'person:c');assert.deepEqual(result.workspace.records,w.records);
  const del=await previewRelationDeletion(w,{type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0});assert.equal(del.canCommit,true,JSON.stringify(del.blockers));
  const unknown=structuredClone(w);unknown.records[0].fields.plain=[{possibleRelation:'relation:letter'}];
  const deleteUnknown=await previewRelationDeletion(unknown,{type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0});assert.equal(deleteUnknown.canCommit,false);assert.ok(deleteUnknown.blockers.some(x=>x.kind==='opaque-reference'));
  const reconnectUnknown=await previewRelationReconnect(unknown,op);assert.equal(reconnectUnknown.mode,'split');assert.ok(reconnectUnknown.blockers.some(x=>x.kind==='split-required'));
});

test('a stale structural preview cannot overwrite a concurrent committed edit',async()=>{
  const w=fixture();styles(w);const store=createInMemoryWorkspaceHistoryStore(),first=createWorkspaceHistoryApi(store),second=createWorkspaceHistoryApi(store);
  const left=await first.startWorkspaceSession('structural-race',w),right=await second.loadWorkspaceSession('structural-race');
  const deletePlan=await first.prepareHistoryAction(left,{workspaceId:left.workspaceId,expectedRevision:left.revision,requestId:'delete',action:{kind:'edit',operations:edit([{type:'layer.remove',id:layer}])}});
  const changed={...w.records[0],fields:{...w.records[0].fields,name:'甲修订'}};
  const other=await second.prepareHistoryAction(right,{workspaceId:right.workspaceId,expectedRevision:right.revision,requestId:'rename',action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:changed}]}});
  const committed=(await second.commitHistoryAction(right,other)).session;
  await assert.rejects(first.commitHistoryAction(left,deletePlan));const current=await first.loadWorkspaceSession('structural-race');
  assert.deepEqual(current.workspace,committed.workspace);assert.equal(current.workspace.views[0].authoredDisplay.layers.length,w.views[0].authoredDisplay.layers.length);
  assert.deepEqual(current.workspace.views[0].authoredStyles,w.views[0].authoredStyles);
});

test('array indexes cannot disguise numeric keys in opaque objects',async()=>{
  for(const [routeId,key] of [['route:one','0'],['other:route','42']]){
    const w=fixture(),config=w.views[0].authoredDisplay;
    config.transitions=[{id:routeId,upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
    w.schema.recordTypes[0].fields.push({id:'notes',dataType:'array'});w.records[0].fields.notes=[[[routeId]]];
    const next={...config,transitions:[]},ops=edit([{type:'view.setting',key:'authoredDisplay',value:next}]);
    assert.equal((await prepareVersionedWorkspaceBatch(w,ops,{preview:true})).blocked,undefined);
    w.records[0].fields.notes=[[{[key]:routeId}]];
    const blocked=await prepareVersionedWorkspaceBatch(w,ops,{preview:true});assert.equal(blocked.blocked,true);assert.match(JSON.stringify(blocked.structuralPreviews),/fields.notes/);
  }
  for(const key of ['0','42']){
    const w=fixture();w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
    w.views[0].authoredDisplay.relationDisplays=w.views[0].authoredDisplay.relationDisplays.slice(0,1);
    w.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:layer});
    w.schema.recordTypes[0].fields.push({id:'notes',dataType:'array'});w.records[0].fields.notes=[[{[key]:'relation:letter'}]];
    const del=await previewRelationDeletion(w,{type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0});assert.equal(del.canCommit,false);assert.ok(del.blockers.some(x=>x.kind==='opaque-reference'));
    const reconnect=await previewRelationReconnect(w,{type:'relation.branch.reconnect',viewId,displayId:'display:letter:letters',branchId:'recipient',targetNodeDisplayId:'node:c:letters',expectedRelationRevision:0});
    assert.equal(reconnect.mode,'split');assert.ok(reconnect.blockers.some(x=>x.kind==='split-required'));
  }
});

test('deleting a relation preserves archived contexts and restoring one with a missing relation is rejected',async()=>{
  const w=fixture();const archived={format:'mailuo-research-context',formatVersion:'0.1',context:{id:'ctx',typeId:'test',label:'研究',
    focusRecordIds:['person:a'],macroAnchorIds:['person:a','person:b'],anchorIds:['anchor'],status:'draft',author:'test',version:1,createdAt:'2026-01-01',updatedAt:'2026-01-01'},
    sections:[],memberships:[],claims:[],paths:[],views:[],anchors:[{id:'anchor',contextId:'ctx',subject:{kind:'record',id:'person:a'},macroRecordId:'person:b',basis:'historical_relation',relationIds:['relation:letter'],status:'in_review',provenance:[{kind:'relation',id:'relation:letter'}]}]};
  const active=structuredClone(archived);active.context.version=2;active.context.anchorIds=[];active.anchors=[];w.contexts=[active];w.contextVersions=[archived];
  const before=structuredClone(w),intent={type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0};
  const available=structuredClone(archived);available.context.version=3;
  const normal=await prepareVersionedWorkspaceBatch(w,[{type:'context.upsert',document:available,expectedVersion:2}]);
  assert.equal(normal.workspace.contexts[0].anchors[0].relationIds[0],'relation:letter');
  const preview=await previewRelationDeletion(w,intent);assert.equal(preview.canCommit,true,JSON.stringify(preview.blockers));
  const result=await prepareVersionedWorkspaceBatch(w,[{...intent,expectedPreviewSha256:preview.previewSha256}]);
  assert.deepEqual(result.workspace.contextVersions,before.contextVersions);assert.deepEqual(result.workspace.contexts,before.contexts);
  const old=structuredClone(archived);old.context.version=3;
  await assert.rejects(prepareVersionedWorkspaceBatch(result.workspace,[{type:'context.upsert',document:old,expectedVersion:2}]),/missing relation relation:letter/);
  assert.deepEqual(result.workspace.contextVersions,before.contextVersions);assert.deepEqual(w,before);
});

test('citation locator text is preserved while affected retained citation links block reconnect',async()=>{
  const w=fixture();w.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  w.views[0].authoredDisplay.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:layer});
  const locator={sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:15},excerpt:'relation:letter'};
  w.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'relation:letter person:b'}]}];
  w.citations=[{id:'citation:one',target:{kind:'relation',id:'relation:letter'},locator,originalLocator:structuredClone(locator),history:[structuredClone(locator)],status:'unverified'}];
  const op={type:'relation.branch.reconnect',viewId,displayId:'display:letter:letters',branchId:'recipient',targetNodeDisplayId:'node:c:letters',expectedRelationRevision:0};
  for(const shared of [false,true])for(const link of ['relation:letter','person:b','unrelated']){
    const input=structuredClone(w);if(!shared)input.views[0].authoredDisplay.relationDisplays=input.views[0].authoredDisplay.relationDisplays.slice(0,1);
    input.citations[0].vendor={link};
    const request=shared?{...op,split:{relationId:'relation:new',citationIds:[{oldId:'citation:one',newId:'citation:new'}]}}:op;
    const preview=await previewRelationReconnect(input,request),affected=link!=='unrelated';
    assert.equal(preview.canCommit,!affected,JSON.stringify(preview.blockers));
    if(affected)assert.ok(preview.blockers.some(item=>item.kind==='opaque-citation-reference'));
    else{const staged=await stageRelationReconnect(input,preview);assert.deepEqual(staged.workspace.sourceVersions,input.sourceVersions);assert.deepEqual(staged.workspace.citations[0],input.citations[0]);
      if(shared){const copied=staged.workspace.citations.find(item=>item.id==='citation:new');assert.deepEqual(copied.locator,locator);assert.deepEqual(copied.originalLocator,locator);assert.deepEqual(copied.history,[locator]);}}
    const deletion=await previewRelationDeletion(input,{type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0});
    assert.equal(deletion.canCommit,true,JSON.stringify(deletion.blockers));assert.deepEqual(deletion.citationIds,['citation:one']);
    assert.deepEqual(deletion.candidate.citations,[]);assert.deepEqual(deletion.baseline.citations,input.citations);
    if(!shared&&link==='person:b'){
      const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('citation-delete',input);
      let action=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'delete',action:{kind:'edit',operations:[{type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0,expectedPreviewSha256:deletion.previewSha256}]}});
      session=(await api.commitHistoryAction(session,action)).session;assert.deepEqual(session.workspace.citations,[]);
      action=await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'undo',action:{kind:'undo'}});
      session=(await api.commitHistoryAction(session,action)).session;assert.deepEqual(session.workspace,input);
    }
  }
});
