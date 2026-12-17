import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
const workspaceId='test:ordered-history';
const position=(workspace,id)=>workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.id===id).position;
const name=workspace=>workspace.records.find(item=>item.id==='person:a').fields.name;
function expectedRename(workspace){
  const expected=clone(workspace),record=expected.records.find(item=>item.id==='person:a');
  record.fields.name='甲修订';record.revision=1;
  return expected;
}
function expectedMove(workspace,x,y){
  const expected=clone(workspace),node=expected.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters');
  node.position={x,y};node.fixed=true;
  return expected;
}
const viewEdit=operations=>({type:'view.edit',viewId:'view:layers',operations});
const move={type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:{x:45,y:30}}]};

function initialV2Workspace(){
  const v2=clone(input);
  v2.formatVersion='0.5.2';
  v2.exchange={format:'mailuo-exchange',version:1};
  v2.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',pages:[{pageId:'p1',text:'通信依据'}]}];
  v2.citations=[{id:'citation:one',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'version:one',pageId:'p1',range:{start:0,end:2},excerpt:'通信'},status:'unverified'}];
  v2.extension={unrelated:{empty:[],value:null}};
  return v2;
}
async function initialWorkspace(){return migrateWorkspaceV2ToV3(initialV2Workspace());}
async function pendingFixture(){
  const v2=initialV2Workspace();
  v2.schema.relationTypes[0].roles.recipient.min=1;
  return migrateWorkspaceV2ToV3(v2);
}
function expectedPendingDeletion(initial){
  const expected=clone(initial);
  expected.records=expected.records.filter(record=>record.id!=='person:b');
  const relation=expected.relations.find(item=>item.id==='relation:letter');
  relation.roles.recipient=[];relation.revision=1;
  relation.mailuoRelationCompletion={format:'mailuo-relation-completion',version:1,status:'incomplete',
    missing:[{role:'recipient',minimum:1,actual:0}]};
  const config=expected.views[0].authoredDisplay;
  config.nodeDisplays=config.nodeDisplays.filter(node=>node.entityId!=='person:b');
  for(const display of config.relationDisplays)
    display.branches=display.branches.filter(branch=>branch.participantId!=='person:b');
  return expected;
}
const copyLayer={id:'layer:copy',name:'副本',visible:true,
  mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:-5.5}};
function expectedPendingCopy(deleted){
  const expected=clone(deleted),config=expected.views[0].authoredDisplay;
  expected.relations.push({...clone(deleted.relations.find(item=>item.id==='relation:letter')),id:'copy:relation:1'});
  expected.citations.push({...clone(deleted.citations[0]),id:'copy:citation:1',target:{kind:'relation',id:'copy:relation:1'}});
  config.layers.push(clone(copyLayer));
  config.nodeDisplays.push({id:'copy:node-display:1',entityId:'person:a',layerId:'layer:copy',position:{x:10,y:20},fixed:true});
  config.relationDisplays.push({id:'copy:relation-display:1',relationId:'copy:relation:1',layerId:'layer:copy',branches:[
    {id:'copy:branch:1',role:'sender',participantId:'person:a',nodeDisplayId:'copy:node-display:1'},
    {id:'copy:branch:2',role:'author',participantId:'person:a',nodeDisplayId:'copy:node-display:1'},
  ]});
  return expected;
}
async function planPendingCopy(workspace){
  const request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters'],
    targets:[{sourceLayerId:'layer:letters',newLayer:clone(copyLayer)}],recordLabels:{'person:a':'甲'}};
  const counts=new Map(),allocate=kind=>{const number=(counts.get(kind)??0)+1;counts.set(kind,number);return `copy:${kind}:${number}`;};
  return commands.planWorkspaceSelectionCopy(workspace,request,allocate);
}

function request(session,requestId,action){
  return {workspaceId,expectedRevision:session.revision,requestId,action};
}
const visible=session=>clone({workspaceId:session.workspaceId,revision:session.revision,workspace:session.workspace,
  canUndo:session.canUndo,canRedo:session.canRedo});
async function act(api,session,requestId,action){
  const before=visible(session);
  const plan=await api.prepareHistoryAction(session,request(session,requestId,action));
  assert.deepEqual(visible(session),before,'preview must not mutate the session');
  const result=await api.commitHistoryAction(session,plan);
  assert.equal(result.session.revision,before.revision+1,'each committed user action advances the session revision once');
  assert.deepEqual(result.receipt,{requestId,committedRevision:result.session.revision,replayed:false});
  return result.session;
}
const edit=operations=>({kind:'edit',operations});
const undo={kind:'undo'},redo={kind:'redo'};

test('continuous field edits merge, returning to the original restores redo, and undone branches do not nest',async()=>{
  const initial=await initialWorkspace(),api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(workspaceId,initial),n=0;
  const original=clone(initial.records.find(record=>record.id==='person:a'));
  const action=(groupId,value)=>({kind:'edit',groupId,operations:[{type:'record.upsert',expectedRevision:original.revision??0,value:{...clone(original),fields:{...original.fields,name:value}}}]});
  const apply=async request=>{session=await act(api,session,`focus-${++n}`,request);};
  await apply(action('first','甲A'));await apply(action('first','甲AB'));
  let stored=JSON.parse(api.serializeWorkspaceSession(session));assert.equal(stored.state.past.length,1);const final=clone(session.workspace);
  await apply(undo);assert.deepEqual(session.workspace,initial);assert.equal(session.canRedo,true);
  await apply(action('temporary','临时'));await apply({kind:'edit',groupId:'temporary',cancelGroup:true,operations:[]});
  assert.deepEqual(session.workspace,initial);assert.equal(session.canRedo,true);await apply(redo);assert.deepEqual(session.workspace,final);
  await apply(undo);await apply(action('branch-one','分支一'));await apply(undo);
  stored=JSON.parse(api.serializeWorkspaceSession(session));assert.equal(stored.state.future.length,1);assert.equal('displacedFuture' in stored.state.future[0],false);
  await apply(action('branch-two','分支二'));await apply(undo);stored=JSON.parse(api.serializeWorkspaceSession(session));
  assert.equal('displacedFuture' in stored.state.future[0],false);await commands.inspectWorkspaceHistorySession(api.serializeWorkspaceSession(session));
});

test('the fixture operations are valid against the existing V3 command contract',async()=>{
  const initial=await initialWorkspace(),untouched=clone(initial);
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  const renamed=await commands.prepareWorkspaceBatchV3(initial,[rename]);
  assert.equal(name(renamed.workspace),'甲修订');
  const moved=await commands.prepareWorkspaceBatchV3(renamed.workspace,[viewEdit([move])]);
  assert.deepEqual(position(moved.workspace,'node:a:letters'),{x:45,y:30});
  assert.deepEqual(position(moved.workspace,'node:a:people'),{x:15,y:120});
  assert.deepEqual(moved.workspace.citations,initial.citations);
  const config=clone(initial.views[0].authoredDisplay);
  config.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:225,y:20},fixed:true});
  const created=await commands.prepareWorkspaceBatchV3(initial,[
    {type:'record.upsert',value:{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}},
    viewEdit([{type:'view.setting',key:'authoredDisplay',value:config}]),
  ]);
  assert.equal(created.workspace.records.find(record=>record.id==='person:c').fields.name,'丙');
  assert.equal(created.workspace.views[0].authoredDisplay.nodeDisplays.find(node=>node.id==='node:c:letters').entityId,'person:c');
  assert.deepEqual(initial,untouched);
});

test('the pending-relation and citation-copy fixtures are valid against their existing commands',async()=>{
  const initial=await pendingFixture(),expectedDeleted=expectedPendingDeletion(initial);
  const deletion=await commands.previewNodeDeletionV3(initial,{type:'record.delete-linked',id:'person:b',expectedRevision:0});
  assert.equal(deletion.canCommit,true,JSON.stringify(deletion.blockers));
  const removed=await commands.stageNodeDeletionV3(initial,deletion);
  assert.deepEqual(removed.workspace,expectedDeleted);
  const plan=await planPendingCopy(removed.workspace);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const copied=await commands.commitWorkspaceSelectionCopy(removed.workspace,plan);
  assert.deepEqual(copied.workspace,expectedPendingCopy(expectedDeleted));
});

test('record and display edits undo and redo in the actual order',async()=>{
  const initial=await initialWorkspace(),untouched=clone(initial);
  assert.equal(typeof commands.createWorkspaceHistoryApi,'function','ordered history service must be available');
  const api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  assert.equal(session.canUndo,false);assert.equal(session.canRedo,false);
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  const renamed=expectedRename(initial),moved=expectedMove(renamed,45,30);
  session=await act(api,session,'rename',edit([rename]));
  assert.deepEqual(session.workspace,renamed,'renaming must preserve every unrelated field and resource');
  session=await act(api,session,'move',edit([viewEdit([move])]));
  assert.deepEqual(session.workspace,moved,'moving must affect exactly the requested display');
  assert.equal(name(moved),'甲修订');assert.deepEqual(position(moved,'node:a:letters'),{x:45,y:30});
  assert.deepEqual(position(moved,'node:a:people'),{x:15,y:120});
  assert.deepEqual(moved.relations,initial.relations);assert.deepEqual(moved.citations,initial.citations);
  assert.deepEqual(moved.sourceVersions,initial.sourceVersions);assert.deepEqual(moved.extension,initial.extension);
  session=await act(api,session,'undo-move',undo);
  assert.deepEqual(session.workspace,renamed,'first undo must restore only the later display move');
  session=await act(api,session,'undo-rename',undo);
  assert.deepEqual(session.workspace,initial,'second undo must restore the earlier record edit');
  session=await act(api,session,'redo-rename',redo);
  assert.deepEqual(session.workspace,renamed);
  session=await act(api,session,'redo-move',redo);
  assert.deepEqual(session.workspace,moved);
  assert.deepEqual(initial,untouched,'history must not mutate the caller-owned initial document');
});

test('one compound graph and view edit is one reversible user action',async()=>{
  const initial=await initialWorkspace(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const configuration=clone(initial.views[0].authoredDisplay);
  configuration.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:225,y:20},fixed:true});
  const create={type:'record.upsert',value:{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}};
  const created=clone(initial);
  created.records.push({...clone(create.value),revision:1});
  created.views[0].authoredDisplay=configuration;
  session=await act(api,session,'create-c',edit([create,viewEdit([{type:'view.setting',key:'authoredDisplay',value:configuration}])]));
  assert.deepEqual(session.workspace,created,'the compound commit must not change unrelated data');
  assert.equal(created.records.find(record=>record.id==='person:c').fields.name,'丙');
  assert.equal(created.views[0].authoredDisplay.nodeDisplays.find(node=>node.id==='node:c:letters').entityId,'person:c');
  session=await act(api,session,'undo-create',undo);
  assert.deepEqual(session.workspace,initial,'one undo must restore both graph and display');
  session=await act(api,session,'redo-create',redo);
  assert.deepEqual(session.workspace,created);
});

test('layer order, relation editing and compound creation undo in reverse commit order',async()=>{
  const v2=initialV2Workspace();
  v2.relations.push({...clone(v2.relations[0]),id:'relation:letter:people',fields:{alias:'人物通信',source_id:'source:letter'}});
  v2.views[0].authoredDisplay.relationDisplays[1].relationId='relation:letter:people';
  const initial=await migrateWorkspaceV2ToV3(v2),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const reordered=clone(initial),layers=reordered.views[0].authoredDisplay.layers;
  [layers[0],layers[1]]=[layers[1],layers[0]];
  session=await act(api,session,'reorder',edit([viewEdit([{type:'layer.move',id:'layer:people',index:0}])]));
  assert.deepEqual(session.workspace,reordered);
  const changedRelation=clone(reordered),relation=changedRelation.relations.find(item=>item.id==='relation:letter');
  relation.fields.alias='书信订正';relation.revision=1;
  const relationOperation={type:'relation.upsert',expectedRevision:0,value:{...clone(initial.relations[0]),
    fields:{...clone(initial.relations[0].fields),alias:'书信订正'}}};
  session=await act(api,session,'edit-relation',edit([relationOperation]));
  assert.deepEqual(session.workspace,changedRelation);
  const configuration=clone(changedRelation.views[0].authoredDisplay);
  configuration.nodeDisplays.push({id:'node:c:letters',entityId:'person:c',layerId:'layer:letters',position:{x:225,y:20},fixed:true});
  const record={id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}};
  const created=clone(changedRelation);created.records.push({...clone(record),revision:1});
  created.views[0].authoredDisplay=configuration;
  session=await act(api,session,'add-c',edit([{type:'record.upsert',value:record},
    viewEdit([{type:'view.setting',key:'authoredDisplay',value:configuration}])]));
  assert.deepEqual(session.workspace,created);
  for(const [id,expected] of [['undo-add',changedRelation],['undo-relation',reordered],['undo-reorder',initial]]){
    session=await act(api,session,id,undo);assert.deepEqual(session.workspace,expected);
  }
  for(const [id,expected] of [['redo-reorder',reordered],['redo-relation',changedRelation],['redo-add',created]]){
    session=await act(api,session,id,redo);assert.deepEqual(session.workspace,expected);
  }
});

test('deletion and citation-preserving copy join one ordered history without losing a pending relation',async()=>{
  const initial=await pendingFixture(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const expectedDeleted=expectedPendingDeletion(initial);
  session=await act(api,session,'delete-b',edit([{type:'record.delete-linked',id:'person:b',expectedRevision:0}]));
  assert.deepEqual(session.workspace,expectedDeleted,'deletion must retain the remaining roles and original evidence');
  const plan=await planPendingCopy(session.workspace);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const expectedCopied=expectedPendingCopy(expectedDeleted);
  session=await act(api,session,'copy-pending',{kind:'copy-selection',plan});
  assert.deepEqual(session.workspace,expectedCopied,'copy must preserve the pending status, citation and unrelated resources');
  session=await act(api,session,'undo-copy',undo);
  assert.deepEqual(session.workspace,expectedDeleted,'one undo must remove the copied relation, display and citation together');
  session=await act(api,session,'undo-delete',undo);
  assert.deepEqual(session.workspace,initial,'the next undo must restore the deleted participant and all its appearances');
  session=await act(api,session,'redo-delete',redo);
  assert.deepEqual(session.workspace,expectedDeleted);
  session=await act(api,session,'redo-copy',redo);
  assert.deepEqual(session.workspace,expectedCopied);
});

test('project reminder survives undo and redo across an earlier citation-preserving copy',async()=>{
  const initial=await pendingFixture(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  session=await act(api,session,'delete-before-copy',edit([{type:'record.delete-linked',id:'person:b',expectedRevision:0}]));
  const deleted=clone(session.workspace);
  const plan=await planPendingCopy(session.workspace);
  session=await act(api,session,'copy-before-reminder',{kind:'copy-selection',plan});
  const copied=clone(session.workspace),record=copied.records.find(item=>item.id==='person:a');
  session=await act(api,session,'edit-and-reminder',edit([{type:'record.upsert',value:{...record,fields:{...record.fields,name:'甲修订'}}},
    {type:'project.preference.schema-drop-reminder',disabled:true}]));
  const edited=clone(session.workspace),withReminder=value=>({...clone(value),mailuoEditorPreferences:{format:'mailuo-editor-preferences',version:1,schemaDropReminderDisabled:true}});
  for(const [id,action,expected] of [['undo-edit',undo,withReminder(copied)],['undo-copy',undo,withReminder(deleted)],['undo-delete',undo,withReminder(initial)],
    ['redo-delete',redo,withReminder(deleted)],['redo-copy',redo,withReminder(copied)],['redo-edit',redo,edited]]){
    session=await act(api,session,id,action);assert.deepEqual(session.workspace,expected);
  }
  assert.deepEqual((await commands.inspectWorkspaceHistorySession(api.serializeWorkspaceSession(session))).workspace,edited);
});

test('tampered copy plans and changed baselines cannot publish or change the ordered history',async()=>{
  const initial=await pendingFixture(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  session=await act(api,session,'delete-b',edit([{type:'record.delete-linked',id:'person:b',expectedRevision:0}]));
  const expectedDeleted=expectedPendingDeletion(initial),before=visible(session);
  assert.deepEqual(session.workspace,expectedDeleted);
  const plan=await planPendingCopy(session.workspace);
  const prepared=await api.prepareHistoryAction(session,request(session,'copy-protected',{kind:'copy-selection',plan}));
  for(const modify of [
    copy=>{copy.request.targets[0].newLayer.id='layer:altered';},
    copy=>{copy.citations[0].newCitationId='citation:altered';},
  ]){
    const altered=clone(plan);modify(altered);
    await assert.rejects(api.commitHistoryAction(session,{...prepared,action:{kind:'copy-selection',plan:altered}}));
    assert.deepEqual(visible(session),before);
    assert.deepEqual(visible(await api.loadWorkspaceSession(workspaceId)),before);
  }
  const forged={...session,workspace:clone(session.workspace)};
  forged.workspace.sourceVersions[0].pages[0].text='篡改后的来源';
  await assert.rejects(api.commitHistoryAction(forged,prepared));
  assert.deepEqual(visible(await api.loadWorkspaceSession(workspaceId)),before);
  const reordered=clone(expectedDeleted),layers=reordered.views[0].authoredDisplay.layers;
  [layers[0],layers[1]]=[layers[1],layers[0]];
  const later=await act(api,session,'later-reorder',edit([viewEdit([{type:'layer.move',id:'layer:people',index:0}])]));
  await assert.rejects(api.commitHistoryAction(later,prepared),/revision|stale|changed|版本|变化/i);
  assert.deepEqual(later.workspace,reordered);
  assert.deepEqual((await api.loadWorkspaceSession(workspaceId)).workspace,reordered);
});

test('stale previews and repeated request IDs cannot duplicate or overwrite edits',async()=>{
  const initial=await initialWorkspace(),api=commands.createWorkspaceHistoryApi();
  const start=await api.startWorkspaceSession(workspaceId,initial);
  await assert.rejects(api.prepareHistoryAction(start,{...request(start,'other-workspace',edit([viewEdit([move])])),
    workspaceId:'test:different-workspace'}),/workspace|session|工作区|会话/i);
  const stale=await api.prepareHistoryAction(start,request(start,'stale',edit([viewEdit([move])])));
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  const prepared=await api.prepareHistoryAction(start,request(start,'rename-once',edit([rename])));
  await assert.rejects(api.commitHistoryAction(start,{...prepared,action:undo}),/preview|request|plan|invalid|预览|请求/i);
  assert.deepEqual(start.workspace,initial,'a modified preview must leave the baseline unchanged');
  const first=await api.commitHistoryAction(start,prepared),changed=first.session,saved=visible(changed);
  assert.deepEqual(changed.workspace,expectedRename(initial));
  await assert.rejects(api.commitHistoryAction(changed,stale),/revision|stale|changed|版本|变化/i);
  assert.deepEqual(visible(changed),saved);
  const replay=await api.commitHistoryAction(changed,prepared);
  assert.deepEqual(visible(replay.session),saved,'identical retry must not reapply');
  assert.deepEqual(replay.receipt,{requestId:'rename-once',committedRevision:changed.revision,replayed:true});
  const reused={...request(changed,'rename-once',edit([viewEdit([move])]))};
  await assert.rejects(async()=>api.commitHistoryAction(changed,await api.prepareHistoryAction(changed,reused)),/request|duplicate|请求|重复/i);
  assert.deepEqual(visible(changed),saved);
  const later=await act(api,changed,'later-move',edit([viewEdit([move])]));
  const current=visible(later);
  assert.deepEqual(later.workspace,expectedMove(expectedRename(initial),45,30));
  const lateReplay=await api.commitHistoryAction(later,prepared);
  assert.deepEqual(visible(lateReplay.session),current,
    'retrying an earlier request must not roll back a later committed change');
  assert.deepEqual(lateReplay.receipt,{requestId:'rename-once',committedRevision:changed.revision,replayed:true});
  const restored=await api.restoreWorkspaceSession(api.serializeWorkspaceSession(later));
  const restoredReplay=await api.commitHistoryAction(restored,prepared);
  assert.deepEqual(visible(restoredReplay.session),current);
  assert.deepEqual(restoredReplay.receipt,{requestId:'rename-once',committedRevision:changed.revision,replayed:true});
});

test('two clients sharing an authoritative store cannot both commit from the same revision',async()=>{
  const initial=await initialWorkspace(),original=clone(initial);
  assert.equal(typeof commands.createInMemoryWorkspaceHistoryStore,'function');
  const store=commands.createInMemoryWorkspaceHistoryStore();
  const first=commands.createWorkspaceHistoryApi(store),second=commands.createWorkspaceHistoryApi(store);
  const left=await first.startWorkspaceSession(workspaceId,initial);
  const right=await second.loadWorkspaceSession(workspaceId);
  assert.deepEqual(visible(left),visible(right));
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  const leftPlan=await first.prepareHistoryAction(left,request(left,'client-rename',edit([rename])));
  const rightPlan=await second.prepareHistoryAction(right,request(right,'client-move',edit([viewEdit([move])])));
  const results=await Promise.allSettled([first.commitHistoryAction(left,leftPlan),second.commitHistoryAction(right,rightPlan)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1,'only one client may claim the revision');
  assert.equal(results.filter(result=>result.status==='rejected').length,1,'the other client must receive a conflict');
  const current=await first.loadWorkspaceSession(workspaceId);
  const expected=results[0].status==='fulfilled'?expectedRename(initial):expectedMove(initial,45,30);
  assert.deepEqual(current.workspace,expected,'the losing edit must not be partially published');
  assert.equal(current.revision,left.revision+1);
  assert.deepEqual(left.workspace,initial);assert.deepEqual(right.workspace,initial);assert.deepEqual(initial,original);
});

test('concurrent identical requests commit once, while conflicting reuse of a request ID is rejected',async()=>{
  for(const identical of [true,false]){
    const initial=await initialWorkspace(),store=commands.createInMemoryWorkspaceHistoryStore();
    const first=commands.createWorkspaceHistoryApi(store),second=commands.createWorkspaceHistoryApi(store);
    const left=await first.startWorkspaceSession(workspaceId,initial),right=await second.loadWorkspaceSession(workspaceId);
    const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
    const leftPlan=await first.prepareHistoryAction(left,request(left,'shared-request',edit([rename])));
    const rightAction=identical?edit([rename]):edit([viewEdit([move])]);
    const rightPlan=await second.prepareHistoryAction(right,request(right,'shared-request',rightAction));
    const results=await Promise.allSettled([first.commitHistoryAction(left,leftPlan),second.commitHistoryAction(right,rightPlan)]);
    const successes=results.filter(result=>result.status==='fulfilled');
    assert.equal(successes.length,identical?2:1);
    if(identical){
      assert.deepEqual(successes.map(result=>result.value.receipt.replayed).sort(),[false,true]);
      assert.ok(successes.every(result=>result.value.receipt.committedRevision===left.revision+1));
    }else assert.equal(results.filter(result=>result.status==='rejected').length,1);
    const current=await first.loadWorkspaceSession(workspaceId);
    const expected=identical||results[0].status==='fulfilled'?expectedRename(initial):expectedMove(initial,45,30);
    assert.deepEqual(current.workspace,expected);
    assert.equal(current.revision,left.revision+1);
  }
});

test('an edit after undo clears the abandoned redo branch and cache round-trip preserves the active history',async()=>{
  const initial=await initialWorkspace(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  session=await act(api,session,'rename',edit([rename]));
  session=await act(api,session,'move',edit([viewEdit([move])]));
  session=await act(api,session,'undo-move',undo);
  assert.deepEqual(session.workspace,expectedRename(initial));
  assert.equal(session.canRedo,true);
  session=await act(api,session,'move-elsewhere',edit([viewEdit([{...move,items:[{id:'node:a:letters',position:{x:70,y:40}}]}])]));
  assert.equal(session.canRedo,false);
  await assert.rejects(api.prepareHistoryAction(session,request(session,'redo-abandoned',redo)),/redo|history|重做|历史/i);
  const restored=await api.restoreWorkspaceSession(api.serializeWorkspaceSession(session));
  assert.deepEqual(restored.workspace,session.workspace);
  assert.equal(restored.canUndo,true);assert.equal(restored.canRedo,false);
  const afterUndo=await act(api,restored,'undo-restored-move',undo);
  assert.equal(name(afterUndo.workspace),'甲修订');
  assert.deepEqual(position(afterUndo.workspace,'node:a:letters'),{x:10,y:20});
  assert.deepEqual(afterUndo.workspace.citations,initial.citations);
  assert.deepEqual(afterUndo.workspace.sourceVersions,initial.sourceVersions);
});

test('a V2 project remains V2 during ordinary editing and undo',async()=>{
  const initial=initialV2Workspace(),untouched=clone(initial),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  session=await act(api,session,'v2-move',edit([viewEdit([move])]));
  assert.equal(session.workspace.formatVersion,'0.5.2');
  assert.deepEqual(session.workspace,expectedMove(initial,45,30));
  assert.deepEqual(position(session.workspace,'node:a:letters'),{x:45,y:30});
  assert.deepEqual(session.workspace.exchange,initial.exchange);
  assert.deepEqual(session.workspace.citations,initial.citations);
  session=await act(api,session,'v2-undo',undo);
  assert.deepEqual(session.workspace,initial);
  assert.deepEqual(initial,untouched,'opening and editing must not rewrite the source document');
});

test('topic sides undo and redo with the structural edit',async()=>{
  const initial=await initialWorkspace();
  initial.views[0].authoredDisplay.layers.find(layer=>layer.id==='layer:letters').mailuoLayoutMode='auto';
  const api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession(workspaceId,initial);
  const topic=(id,name,action='child')=>({type:'topic.edit',viewId:'view:layers',displayId:id,action,name,
    recordId:'record:'+name,nodeId:'node:'+name,typeId:'record.default.'+name});
  session=await act(api,session,'side-first',edit([topic('node:a:letters','one')]));
  session=await act(api,session,'side-second',edit([topic('node:a:letters','two')]));
  const before=clone(session.workspace);
  session=await act(api,session,'side-insert',edit([topic('node:one','between','sibling')]));
  const inserted=clone(session.workspace);
  const nodes=inserted.views[0].authoredDisplay.nodeDisplays;
  assert.equal(nodes.find(n=>n.id==='node:one').mailuoTopicSide,'right');
  assert.equal(nodes.find(n=>n.id==='node:two').mailuoTopicSide,'left');
  session=await act(api,session,'side-undo',undo);assert.deepEqual(session.workspace,before);
  session=await act(api,session,'side-redo',redo);assert.deepEqual(session.workspace,inserted);
});
