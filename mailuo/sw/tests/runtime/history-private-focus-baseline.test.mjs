import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createWorkspaceHistoryApi,createInMemoryWorkspaceHistoryStore} from '../../dist/workspace-commands/src/index.js';
import {activeEditBaselineForSession,activeEditBaseline,digestWorkspaceSession} from '../../dist/workspace-commands/src/workspace-history.js';

const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
const request=(session,id,action)=>({workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action});
async function commit(api,session,id,action){const p=await api.prepareHistoryAction(session,request(session,id,action));return (await api.commitHistoryAction(session,p)).session;}
const edit=(base,value,groupId)=>({kind:'edit',groupId,operations:[{type:'record.upsert',expectedRevision:base.revision??0,value:{...structuredClone(base),fields:{...base.fields,name:value}}}]});

test('a private history session exposes only its own active, immutable focus baseline',async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),owner=createWorkspaceHistoryApi(store),peer=createWorkspaceHistoryApi(store);
  const initial=await owner.startWorkspaceSession('focus-private',workspace),groupId='focus-甲',row=initial.workspace.records[0];
  assert.equal(activeEditBaselineForSession(owner,initial,groupId,0),undefined);
  const first=await commit(owner,initial,'first',edit(row,'焦点一',groupId));
  const baseline=activeEditBaselineForSession(owner,first,groupId,1);
  assert.deepEqual(baseline,initial.workspace);
  assert.ok(Object.isFrozen(baseline));assert.ok(Object.isFrozen(baseline.records));assert.ok(Object.isFrozen(baseline.records[0].fields));
  assert.throws(()=>{baseline.records[0].fields.name='篡改';},TypeError);
  const publicCopy=await activeEditBaseline(owner.serializeWorkspaceSession(first));
  assert.deepEqual(publicCopy,baseline);
  publicCopy.records[0].fields.name='调用方副本';
  assert.notEqual(baseline.records[0].fields.name,publicCopy.records[0].fields.name);
  assert.equal(activeEditBaselineForSession(owner,first,'other-group',1),undefined);
  assert.throws(()=>activeEditBaselineForSession(owner,first,groupId,0),/revision/);
  assert.throws(()=>activeEditBaselineForSession(owner,first,' ',1),/action/);
  assert.throws(()=>activeEditBaselineForSession({},first,groupId,1),/foreign workspace history API/);
  assert.throws(()=>activeEditBaselineForSession(owner,structuredClone(first),groupId,1),/foreign workspace session/);
  const other=await peer.loadWorkspaceSession(initial.workspaceId);
  assert.equal(activeEditBaselineForSession(peer,other,groupId,1),undefined);
  assert.throws(()=>activeEditBaselineForSession(owner,other,groupId,1),/foreign workspace session/);
  await assert.rejects(()=>peer.prepareHistoryAction(other,request(other,'peer-cancel',{kind:'edit',groupId,cancelGroup:true,operations:[]})),/history group is no longer current/);
  const second=await commit(owner,first,'second',edit(row,'焦点二',groupId));
  assert.deepEqual(activeEditBaselineForSession(owner,second,groupId,2),initial.workspace);
  const cancel=await owner.prepareHistoryAction(second,request(second,'cancel',{kind:'edit',groupId,cancelGroup:true,operations:[]}));
  assert.deepEqual(cancel.changes,[{kind:'cancel-edit-group'}]);
  const cancelled=(await owner.commitHistoryAction(second,cancel)).session;
  assert.deepEqual(cancelled.workspace,initial.workspace);
  assert.equal(activeEditBaselineForSession(owner,cancelled,groupId,3),undefined);
});

test('private focus lookup preserves cancellation errors for unknown reminder settings',async()=>{
  const input=structuredClone(workspace);
  input.mailuoEditorPreferences={format:'mailuo-editor-preferences',version:1,schemaDropReminderDisabled:'unknown'};
  const api=createWorkspaceHistoryApi(),initial=await api.startWorkspaceSession('focus-reminder',input),groupId='reminder-group';
  const changed=await commit(api,initial,'edit',edit(initial.workspace.records[0],'修改',groupId));
  assert.throws(()=>activeEditBaselineForSession(api,changed,groupId,1),/项目提醒设置无效/);
  await assert.rejects(()=>api.prepareHistoryAction(changed,request(changed,'cancel',{kind:'edit',groupId,cancelGroup:true,operations:[]})),/项目提醒设置无效/);
});

test('a private baseline does not authorize a commit after another client advances the store',async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),owner=createWorkspaceHistoryApi(store),peer=createWorkspaceHistoryApi(store);
  const initial=await owner.startWorkspaceSession('focus-stale',workspace),row=initial.workspace.records[0],groupId='g';
  const first=await commit(owner,initial,'first',edit(row,'本地焦点',groupId));
  const stale=first,other=await peer.loadWorkspaceSession(initial.workspaceId);
  const peerRow=other.workspace.records.find(item=>item.id==='b');
  const advanced=await commit(peer,other,'peer',edit(peerRow,'其他客户端','peer-focus'));
  assert.equal(advanced.revision,2);
  // The helper only exposes the captured basis. The store remains the final
  // authority when a separately prepared action attempts publication.
  assert.deepEqual(activeEditBaselineForSession(owner,stale,groupId,1),initial.workspace);
  const plan=await owner.prepareHistoryAction(stale,request(stale,'stale',edit(row,'不得发布',groupId)));
  await assert.rejects(()=>owner.commitHistoryAction(stale,plan),/stale|baseline changed/);
  const current=await owner.loadWorkspaceSession(initial.workspaceId);
  assert.deepEqual(current.workspace,advanced.workspace);assert.equal(current.revision,2);
  assert.equal(activeEditBaselineForSession(owner,current,groupId,2),undefined);
});

test('a session digest binds the exact wire bytes and stays private to the issuing history API',async()=>{
  const store=createInMemoryWorkspaceHistoryStore(),api=createWorkspaceHistoryApi(store),peer=createWorkspaceHistoryApi(store);
  const initial=await api.startWorkspaceSession('wire-proof',workspace);
  const first=await commit(api,initial,'write',edit(initial.workspace.records[0],'会话甲','one'));
  const next=await commit(api,first,'again',edit(initial.workspace.records[0],'会话乙','one'));
  const current=await peer.loadWorkspaceSession(next.workspaceId);
  for(const state of [initial,first,next,first]){
    const wire=api.serializeWorkspaceSession(state);
    assert.equal(await digestWorkspaceSession(api,state),createHash('sha256').update(wire).digest('hex'));
  }
  assert.notEqual(await digestWorkspaceSession(api,first),await digestWorkspaceSession(api,next));
  assert.equal(await digestWorkspaceSession(api,next),await digestWorkspaceSession(peer,current));
  assert.throws(()=>digestWorkspaceSession(api,current),/foreign workspace session/);
  assert.throws(()=>digestWorkspaceSession(peer,structuredClone(current)),/foreign workspace session/);
  assert.throws(()=>digestWorkspaceSession({},first),/foreign workspace history API/);
});
