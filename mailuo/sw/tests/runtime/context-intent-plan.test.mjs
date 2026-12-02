import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {planContextIntent} from '../../dist/workspace-commands/src/context-intent-plan.js';
import {prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/versioned-batch.js';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/index.js';
import {inspectLiveContextPin} from '../../dist/workspace-commands/src/live-context-pin.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/record-fusion-context-v3.json',import.meta.url)));
const copy=structuredClone;
const pin={viewId:'view:one',contextId:'ctx:one',recordId:'a',axis:'x',rawX:'22',rawY:'21',focusInitial:'11'};

test('one topic save validates references and produces an applicable versioned operation',async()=>{
  const w=copy(fixture),before=copy(w),proposed=copy(w.contexts);
  proposed[0].context.label='新专题';proposed[0].context.version=3;proposed[0].context.updatedAt='2026-11-27T00:00:00Z';
  const plan=await planContextIntent(w,{kind:'save',proposed});
  assert.equal(plan.changed,true);assert.equal(plan.operations[0].expectedVersion,2);
  const result=await prepareVersionedWorkspaceBatch(w,plan.operations);
  assert.equal(result.workspace.contexts[0].context.label,'新专题');assert.deepEqual(w,before);
  assert.deepEqual(await planContextIntent(w,{kind:'save',proposed:w.contexts}),{kind:'save',operations:[],changed:false});
  proposed[0].context.focusRecordIds.push('missing');
  await assert.rejects(planContextIntent(w,{kind:'save',proposed}),/missing record/i);
});

test('restore exposes an impact summary, binds preview to the workspace, and never returns the candidate',async()=>{
  const w=copy(fixture),intent={kind:'restore',contextId:'ctx:one',version:1,timestamp:'2026-11-27T00:00:00Z'};
  const plan=await planContextIntent(w,intent);
  assert.equal(plan.canCommit,true,plan.blockers.join());assert.equal('candidate' in plan,false);
  const result=await prepareVersionedWorkspaceBatch(w,plan.operations);
  assert.equal(result.workspace.contexts[0].context.version,3);
  const changed=copy(w);changed.records[0].fields.note='外部修改';
  await assert.rejects(prepareVersionedWorkspaceBatch(changed,plan.operations),/变化|preview/i);
  const missing=await planContextIntent(w,{...intent,version:999});
  assert.equal(missing.canCommit,false);assert.deepEqual(missing.operations,[]);
});

test('pin uses the latest topic and graph, preserves other axes and unknown layout data',async()=>{
  const w=copy(fixture);w.views[0].contextLayouts['ctx:one'].positions.a.note='位置扩展';
  w.views[0].contextLayouts['ctx:one'].fixed.a.note='固定扩展';
  const plan=await planContextIntent(w,{kind:'pin',pin});
  const result=await prepareVersionedWorkspaceBatch(w,plan.operations);
  const layout=result.workspace.views[0].contextLayouts['ctx:one'];
  assert.deepEqual(layout.fixed.a,{x:22,y:21,note:'固定扩展'});
  assert.deepEqual(layout.positions.a,{x:22,y:21,note:'位置扩展'});
  const unrelated=copy(w);unrelated.records[3].fields.note='其他对象';
  await planContextIntent(unrelated,{kind:'pin',pin},{pinBaseline:plan.before});
  const conflict=copy(w);conflict.views[0].contextLayouts['ctx:one'].fixed.a.x=99;
  await assert.rejects(planContextIntent(conflict,{kind:'pin',pin},{pinBaseline:plan.before}),/固定位置已变化/);
  const missing=copy(w);missing.contexts[0].memberships[0].status='rejected';
  await assert.rejects(planContextIntent(missing,{kind:'pin',pin}),/成员/);
});

test('ELK fixed-point layout executes with the real adapter and keeps position extensions',async()=>{
  const w=copy(fixture),layout=w.views[0].contextLayouts['ctx:one'];layout.algorithm='elk-layered';
  layout.positions.a.note='位置扩展';layout.fixed.a.note='固定扩展';
  const plan=await planContextIntent(w,{kind:'pin',pin});
  const result=await prepareVersionedWorkspaceBatch(w,plan.operations);
  const next=result.workspace.views[0].contextLayouts['ctx:one'];
  assert.deepEqual(next.fixed.a,{x:22,y:21,note:'固定扩展'});
  assert.equal(next.positions.a.note,'位置扩展');assert.equal(next.positions.a.x,22);assert.equal(next.positions.a.y,21);
  assert.ok(next.positions.b);
});

test('topic edit and two different pin focuses replay in order through unified history',async()=>{
  const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('topic-history',copy(fixture));
  const states=[copy(session.workspace)];
  async function edit(requestId,operations,groupId){
    const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId,action:{kind:'edit',operations,...(groupId?{groupId}:{})}};
    session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
    states.push(copy(session.workspace));
  }
  const proposed=copy(session.workspace.contexts);proposed[0].context.label='调整专题';proposed[0].context.version=3;
  proposed[0].context.updatedAt='2026-11-27T00:00:00Z';
  await edit('save',(await planContextIntent(session.workspace,{kind:'save',proposed})).operations);
  await edit('pin-x',(await planContextIntent(session.workspace,{kind:'pin',pin})).operations,'pin-x');
  const y={...pin,axis:'y',rawX:'22',rawY:'33',focusInitial:'21'};
  await edit('pin-y',(await planContextIntent(session.workspace,{kind:'pin',pin:y})).operations,'pin-y');
  for(let i=2;i>=0;i--){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:`undo-${i}`,action:{kind:'undo'}};
    session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;assert.deepEqual(session.workspace,states[i]);}
  for(let i=1;i<=3;i++){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:`redo-${i}`,action:{kind:'redo'}};
    session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;assert.deepEqual(session.workspace,states[i]);}
});

test('continued topic focus uses the service-captured starting workspace for one history entry',async()=>{
  const api=createWorkspaceHistoryApi();let s=await api.startWorkspaceSession('topic-focus',copy(fixture));
  const starting=copy(s.workspace);
  async function send(requestId,proposed,options){
    const plan=await planContextIntent(s.workspace,{kind:'save',proposed},options);
    const request={workspaceId:s.workspaceId,expectedRevision:s.revision,requestId,action:{kind:'edit',groupId:'topic-focus',operations:plan.operations}};
    s=(await api.commitHistoryAction(s,await api.prepareHistoryAction(s,request))).session;
  }
  const first=copy(starting.contexts);first[0].context.version=3;first[0].context.label='甲';
  await send('a',first);
  const second=copy(first);second[0].context.label='甲乙';
  await send('ab',second,{focusWorkspace:starting});
  const final=copy(s.workspace);assert.equal(final.contexts[0].context.label,'甲乙');
  const undo={workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:'undo-focus',action:{kind:'undo'}};
  s=(await api.commitHistoryAction(s,await api.prepareHistoryAction(s,undo))).session;
  assert.deepEqual(s.workspace,starting);assert.equal(s.canUndo,false);assert.equal(s.canRedo,true);
  const redo={workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:'redo-focus',action:{kind:'redo'}};
  s=(await api.commitHistoryAction(s,await api.prepareHistoryAction(s,redo))).session;assert.deepEqual(s.workspace,final);
  const wrong=copy(starting);wrong.id='another';
  await assert.rejects(planContextIntent(s.workspace,{kind:'save',proposed:second},{focusWorkspace:wrong}),/不属于当前工作区/);
});

test('continued pin focus refreshes the authority baseline and keeps a single undo entry',async()=>{
  const api=createWorkspaceHistoryApi();let s=await api.startWorkspaceSession('pin-focus',copy(fixture));
  const starting=copy(s.workspace);let baseline=inspectLiveContextPin(s.workspace,pin);
  for(const [requestId,value] of [['x1','22'],['x2','27']]){
    const intent={kind:'pin',pin:{...pin,rawX:value}};
    const plan=await planContextIntent(s.workspace,intent,{pinBaseline:baseline});
    const request={workspaceId:s.workspaceId,expectedRevision:s.revision,requestId,action:{kind:'edit',groupId:'pin-focus',operations:plan.operations}};
    s=(await api.commitHistoryAction(s,await api.prepareHistoryAction(s,request))).session;
    baseline=inspectLiveContextPin(s.workspace,pin);
  }
  assert.equal(s.workspace.views[0].contextLayouts['ctx:one'].fixed.a.x,27);
  const undo={workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:'undo-pin',action:{kind:'undo'}};
  s=(await api.commitHistoryAction(s,await api.prepareHistoryAction(s,undo))).session;
  assert.deepEqual(s.workspace,starting);assert.equal(s.canUndo,false);assert.equal(s.canRedo,true);
});
