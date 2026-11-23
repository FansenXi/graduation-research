import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function initial(){
  const v2=structuredClone(fixture);v2.formatVersion='0.5.2';v2.exchange={format:'mailuo-exchange',version:1};v2.views=v2.views.slice(0,1);
  v2.schema.relationTypes[0].roles.author.min=0;
  v2.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  for(const layer of ['letters','people'])v2.views[0].authoredDisplay.nodeDisplays.push({id:`node:c:${layer}`,entityId:'person:c',layerId:`layer:${layer}`,position:{x:300,y:30}});
  v2.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[
    {displayId:'display:letter:letters',style:{color:'#aa3311'},branches:[{branchId:'recipient',style:{widthPx:4}},{branchId:'author',style:{color:'#bb2200'}}]},
    {displayId:'display:letter:people',style:{color:'#147acd'},branches:[{branchId:'recipient',style:{widthPx:6}},{branchId:'author',style:{color:'#007788'}}]}]}};
  return migrateWorkspaceV2ToV3(v2);
}
const draft=base=>({...structuredClone(base.relations[0]),roles:{...structuredClone(base.relations[0].roles),recipient:['person:c']}});

test('two-layer automatic replacement and one atomic undo/redo',async()=>{
  const before=await initial(),untouched=structuredClone(before),update=draft(before);
  const plan=commands.planRelationParticipantEdit(before,update);assert.equal(plan.ready,true);assert.deepEqual(plan.impacts,[]);
  await assert.rejects(commands.prepareWorkspaceBatchV3(before,[{type:'relation.upsert',expectedRevision:0,value:update}]),/分支失效/);
  const result=await commands.prepareWorkspaceBatchV3(before,plan.operations),after=result.workspace;
  for(const layer of ['letters','people']){
    const display=after.views[0].authoredDisplay.relationDisplays.find(d=>d.id===`display:letter:${layer}`);
    assert.deepEqual(display.branches.find(b=>b.id==='recipient'),{id:'recipient',role:'recipient',participantId:'person:c',nodeDisplayId:`node:c:${layer}`});
  }
  assert.deepEqual(after.views[0].authoredStyles,before.views[0].authoredStyles);assert.deepEqual(after.views[0].authoredDisplay.nodeDisplays,before.views[0].authoredDisplay.nodeDisplays);
  assert.deepEqual(before,untouched);
  const api=commands.createWorkspaceHistoryApi(),id='participant-test';let session=await api.startWorkspaceSession(id,before);
  async function action(requestId,action){const request={workspaceId:id,expectedRevision:session.revision,requestId,action};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}
  await action('edit',{kind:'edit',operations:plan.operations});assert.deepEqual(session.workspace,after);
  await action('undo',{kind:'undo'});assert.deepEqual(session.workspace,before);
  await action('redo',{kind:'redo'});assert.deepEqual(session.workspace,after);
});

test('missing and multiple positions need explicit choices; removed styles are local',async()=>{
  const before=await initial(),config=before.views[0].authoredDisplay;
  config.nodeDisplays=config.nodeDisplays.filter(n=>n.id!=='node:c:letters');
  config.nodeDisplays.push({id:'node:c:people:second',entityId:'person:c',layerId:'layer:people',position:{x:400,y:30}});
  const update=draft(before),preview=commands.planRelationParticipantEdit(before,update);assert.equal(preview.ready,false);assert.equal(preview.impacts.length,2);
  const letter=preview.impacts.find(i=>i.layerId==='layer:letters'),people=preview.impacts.find(i=>i.layerId==='layer:people');
  assert.equal(letter.targets.length,0);assert.equal(people.targets.length,2);
  assert.throws(()=>commands.planRelationParticipantEdit(before,update,{[people.key]:'node:a:people'}),/不属于/);
  const plan=commands.planRelationParticipantEdit(before,update,{[letter.key]:'__hide__',[people.key]:'node:c:people:second'});
  const after=(await commands.prepareWorkspaceBatchV3(before,plan.operations)).workspace,view=after.views[0];
  assert.equal(view.authoredDisplay.relationDisplays[0].branches.some(b=>b.id==='recipient'),false);
  assert.equal(view.authoredDisplay.relationDisplays[1].branches.find(b=>b.id==='recipient').nodeDisplayId,'node:c:people:second');
  assert.equal(view.authoredStyles.edge.displays[0].branches.some(b=>b.branchId==='recipient'),false);
  assert.equal(view.authoredStyles.edge.displays[1].branches.find(b=>b.branchId==='recipient').style.widthPx,6);
});

test('optional removal is confirmed and unsafe unknown branch extensions are protected',async()=>{
  const before=await initial(),update=structuredClone(before.relations[0]);update.roles.author=[];
  const plan=commands.planRelationParticipantEdit(before,update);assert.equal(plan.impacts.length,2);assert.ok(plan.impacts.every(i=>i.kind==='remove'));
  const after=(await commands.prepareWorkspaceBatchV3(before,plan.operations)).workspace;
  for(const display of after.views[0].authoredDisplay.relationDisplays)assert.equal(display.branches.some(b=>b.id==='author'),false);
  for(const style of after.views[0].authoredStyles.edge.displays)assert.equal(style.branches.some(b=>b.branchId==='author'),false);
  const unsafe=structuredClone(before);unsafe.views[0].authoredDisplay.relationDisplays[0].branches.find(b=>b.id==='author').extension={keep:true};
  assert.throws(()=>commands.planRelationParticipantEdit(unsafe,update),/未知扩展/);
  const unsafeStyle=structuredClone(before);unsafeStyle.views[0].authoredStyles.edge.displays[0].branches.find(b=>b.branchId==='author').style.extension={keep:true};
  assert.throws(()=>commands.planRelationParticipantEdit(unsafeStyle,update),/未知扩展/);
  const lastBranch=structuredClone(before);
  lastBranch.views[0].authoredDisplay.relationDisplays[0].branches=lastBranch.views[0].authoredDisplay.relationDisplays[0].branches.filter(b=>b.id==='author');
  const lastPlan=commands.planRelationParticipantEdit(lastBranch,update);
  const lastAfter=(await commands.prepareWorkspaceBatchV3(lastBranch,lastPlan.operations)).workspace;
  assert.equal(lastAfter.views[0].authoredDisplay.relationDisplays.some(d=>d.id==='display:letter:letters'),false);
  assert.equal(lastAfter.views[0].authoredStyles.edge.displays.some(d=>d.displayId==='display:letter:letters'),false);
  assert.ok(lastAfter.views[0].authoredDisplay.relationDisplays.some(d=>d.id==='display:letter:people'));
});

test('unchanged old invalid branch is not introduced by an unrelated relation update',async()=>{
  const before=await initial(),branch=before.views[0].authoredDisplay.relationDisplays[0].branches.find(b=>b.id==='recipient');
  branch.participantId='person:c';
  const update=structuredClone(before.relations[0]);update.fields.alias='更新';
  const after=await commands.prepareWorkspaceBatchV3(before,[{type:'relation.upsert',expectedRevision:0,value:update}]);
  assert.equal(after.workspace.relations[0].fields.alias,'更新');
  assert.equal(after.workspace.views[0].authoredDisplay.relationDisplays[0].branches.find(b=>b.id==='recipient').participantId,'person:c');
});
