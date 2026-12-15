import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function initial(){
  const result=structuredClone(fixture);result.formatVersion='0.5.2';result.exchange={format:'mailuo-exchange',version:1};
  return migrateWorkspaceV2ToV3(result);
}
function request(workspace){return {workspaceId:'history:test',expectedRevision:0,requestId:'request:original',
  action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,
    value:{...structuredClone(workspace.records[0]),fields:{name:'预览甲'}}}]}};}

test('prepared request ID and nested action cannot change during an asynchronous commit',async()=>{
  for(const target of ['request-id','action']){
    const workspace=await initial(),api=commands.createWorkspaceHistoryApi();
    const session=await api.startWorkspaceSession('history:test',workspace),input=request(workspace);
    const plan=await api.prepareHistoryAction(session,input),pending=api.commitHistoryAction(session,plan);
    assert.throws(()=>{
      if(target==='request-id')plan.requestId='request:changed';
      else plan.action.operations[0].value.fields.name='预览乙';
    },TypeError);
    const result=await pending;
    assert.equal(result.receipt.requestId,'request:original');
    assert.equal(result.session.workspace.records[0].fields.name,'预览甲');
    const replay=await api.commitHistoryAction(result.session,plan);
    assert.equal(replay.receipt.replayed,true);assert.equal(replay.receipt.committedRevision,1);
  }
});

test('prepared preview remains immutable while the storage CAS is waiting',async()=>{
  let entered,release;
  const started=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const inner=commands.createInMemoryWorkspaceHistoryStore();
  const store={read:id=>inner.read(id),create:(id,serialized)=>inner.create(id,serialized),
    compareAndSwap:async input=>{entered();await gate;return inner.compareAndSwap(input);}};
  const workspace=await initial(),api=commands.createWorkspaceHistoryApi(store);
  const session=await api.startWorkspaceSession('history:test',workspace),plan=await api.prepareHistoryAction(session,request(workspace));
  const pending=api.commitHistoryAction(session,plan);
  await started;
  try{
    assert.throws(()=>{plan.action.operations[0].value.fields.name='预览乙';},TypeError);
    assert.throws(()=>{plan.requestId='request:changed';},TypeError);
  }finally{release();}
  const result=await pending;
  assert.equal(result.receipt.requestId,'request:original');
  assert.equal(result.session.workspace.records[0].fields.name,'预览甲');
});

test('a private view edit stays detached from its caller and a copied preview cannot publish it',async()=>{
  const workspace=await initial(),api=commands.createWorkspaceHistoryApi();
  const session=await api.startWorkspaceSession('history:test',workspace);
  const view=workspace.views[0],value=structuredClone(view.authoredDisplay);
  const name='独立图层改名';
  value.layers[0].name=name;
  const action={kind:'edit',operations:[{type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value}]}]};
  const input={...request(workspace),action};
  const hold=api.prepareHistoryAction(session,input);
  value.layers[0].name='调用方在等待期间写入';
  await assert.rejects(hold,/request changed/);
  value.layers[0].name=name;
  const plan=await api.prepareHistoryAction(session,input);
  const layer=plan.action.operations[0].operations[0].value.layers[0];
  assert.notEqual(layer,value.layers[0]);
  assert.equal(Object.isFrozen(value.layers[0]),false);
  assert.throws(()=>{layer.name='冻结后改动';},TypeError);
  value.layers[0].name='预览后改动';
  assert.equal(layer.name,name);
  await assert.rejects(api.commitHistoryAction(session,structuredClone(plan)),/preview or request changed/);
  const otherApi=commands.createWorkspaceHistoryApi();
  const other=await otherApi.startWorkspaceSession('history:test',workspace);
  await assert.rejects(otherApi.commitHistoryAction(other,plan),/preview or request changed/);
  const saved=await api.commitHistoryAction(session,plan);
  assert.equal(saved.session.workspace.views[0].authoredDisplay.layers[0].name,name);
  assert.equal((await api.commitHistoryAction(saved.session,plan)).receipt.replayed,true);
  assert.deepEqual(session.workspace,workspace);
});

test('only the immutable request in an active publication supplies a verified digest',async()=>{
  const {isPublishingHistoryRequest}=await import('../../dist/workspace-commands/src/workspace-history.js');
  const inner=commands.createInMemoryWorkspaceHistoryStore();
  const workspace=await initial(),draft=request(workspace);
  draft.extension=JSON.parse('{"metadata":{"x":2,"__proto__":{"value":true}}}');
  const knownDigest=await commands.digestHistoryRequest(draft);
  let received;
  const api=commands.createWorkspaceHistoryApi({...inner,compareAndSwap:async input=>{
    received=input.request;
    assert.equal(isPublishingHistoryRequest(received),true);
    assert.equal(isPublishingHistoryRequest(draft),false);
    assert.equal(isPublishingHistoryRequest(Object.freeze(structuredClone(received))),false);
    assert.equal(Object.isFrozen(received),true);
    assert.equal(Object.isFrozen(received.extension.metadata.__proto__),true);
    assert.throws(()=>{received.extension.metadata.x=8;},TypeError);
    assert.throws(()=>{received.action.operations[0].value.fields.name='未确认';},TypeError);
    assert.equal(await commands.digestHistoryRequest(received),knownDigest);
    const copy=structuredClone(received);
    copy.extension.metadata.x=5;
    assert.notEqual(await commands.digestHistoryRequest(copy),knownDigest);
    await assert.rejects(inner.compareAndSwap({...input,request:copy}),/invalid history publication/);
    return inner.compareAndSwap(input);
  }});
  const session=await api.startWorkspaceSession(draft.workspaceId,workspace);
  const plan=await api.prepareHistoryAction(session,draft);
  const result=await api.commitHistoryAction(session,plan);
  assert.equal(isPublishingHistoryRequest(received),false);
  assert.equal(await commands.digestHistoryRequest(received),knownDigest);
  assert.equal(result.session.revision,1);
  assert.equal(result.session.workspace.records[0].fields.name,'预览甲');
});

test('publishing types with a record, a view edit and preferences isolates the previous revision and survives replay',async()=>{
  const workspace=await initial(),api=commands.createWorkspaceHistoryApi(),workspaceId='history:test';
  workspace.schema.recordTypes[0].fields[0].metadata={order:['甲','乙']};
  workspace.schema.relationTypes[0].roles.sender.opaque={original:true};
  workspace.mailuoEditorPreferences={format:'mailuo-editor-preferences',version:1,opaque:{keep:true}};
  const session=await api.startWorkspaceSession(workspaceId,workspace),before=JSON.stringify(session.workspace);
  const view=workspace.views[0],value=structuredClone(view.authoredDisplay);
  value.layers[0].name='添加仪器';
  const operations=[
    {type:'schema.publish',value:{id:'instrument',version:1,fields:[{id:'label',dataType:'string',required:true}]}},
    {type:'schema.relation.publish',value:{id:'uses',version:1,roles:{user:{min:1},tool:{min:1,allowedTypes:['instrument']}},fields:[]}},
    {type:'record.upsert',value:{id:'instrument:a',typeId:'instrument',schemaVersion:1,fields:{label:'尺'}}},
    {type:'relation.upsert',value:{id:'uses:a',typeId:'uses',schemaVersion:1,roles:{user:[workspace.records[0].id],tool:['instrument:a']},fields:{}}},
    {type:'view.edit',viewId:view.id,operations:[{type:'view.setting',key:'authoredDisplay',value}]},
    {type:'project.preference.canvas-link-type',typeId:'uses'},
    {type:'project.preference.schema-drop-reminder',disabled:true}
  ];
  const input={...request(workspace),action:{kind:'edit',operations}};
  const expected=(await commands.prepareVersionedWorkspaceBatch(workspace,operations)).workspace;
  const pending=api.prepareHistoryAction(session,input);
  operations[1].value.roles.tool.allowedTypes[0]='changed';
  await assert.rejects(pending,/request changed/);
  operations[1].value.roles.tool.allowedTypes[0]='instrument';
  const plan=await api.prepareHistoryAction(session,input);
  operations[0].value.fields[0].id='changed';
  assert.equal(plan.action.operations[0].value.fields[0].id,'label');
  assert.throws(()=>{plan.action.operations[1].value.roles.tool.min=2;},TypeError);
  const saved=await api.commitHistoryAction(session,plan);
  assert.equal(JSON.stringify(session.workspace),before);
  assert.equal(JSON.stringify(saved.session.workspace),JSON.stringify(expected));
  assert.deepEqual(saved.session.workspace.schema.recordTypes[0].fields[0].metadata,{order:['甲','乙']});
  assert.deepEqual(saved.session.workspace.schema.relationTypes[0].roles.sender.opaque,{original:true});
  assert.deepEqual(saved.session.workspace.mailuoEditorPreferences.opaque,{keep:true});
  assert.equal((await api.commitHistoryAction(saved.session,plan)).receipt.replayed,true);
  async function step(current,kind){
    const historyAction=await api.prepareHistoryAction(current,{workspaceId,expectedRevision:current.revision,requestId:kind,action:{kind}});
    return (await api.commitHistoryAction(current,historyAction)).session;
  }
  // The project-level schema prompt is intentionally independent of undo.
  const undone=await step(saved.session,'undo'),original=JSON.parse(before);
  original.mailuoEditorPreferences.schemaDropReminderDisabled=true;
  assert.deepEqual(undone.workspace,original);
  const redone=await step(undone,'redo');
  assert.deepEqual(redone.workspace,expected);
  assert.deepEqual((await commands.inspectWorkspaceHistorySession(api.serializeWorkspaceSession(redone))).workspace,expected);
});

test('editing visibility does not run a second full document pass for untouched legacy positions',async t=>{
  const workspace=await initial(),api=commands.createWorkspaceHistoryApi(),workspaceId='history:test';
  const view=workspace.views[0],id=workspace.records[0].id;
  view.positions[id]={x:2,y:3,vendor:{label:'legacy'}};
  const session=await api.startWorkspaceSession(workspaceId,workspace);
  const layer=view.authoredDisplay.layers[0],edits=[{type:'layer.visibility.set',id:layer.id,visible:!layer.visible}];
  const input={...request(workspace),action:{kind:'edit',operations:[{type:'view.edit',viewId:view.id,operations:edits}]}};
  const text=JSON.stringify;
  let encodes=0;
  t.mock.method(JSON,'stringify',(v,...args)=>{
    // The final frozen workspace still gets a fingerprint. Intermediate
    // encodes would force a full document parse before that validation.
    if(v?.format==='mailuo-workspace'&&v?.formatVersion==='0.5.3'&&v.id===workspace.id&&!Object.isFrozen(v))encodes++;
    return text(v,...args);
  });
  const plan=await api.prepareHistoryAction(session,input);
  assert.equal(encodes,0);
  const committed=await api.commitHistoryAction(session,plan);
  const expected=structuredClone(workspace);
  expected.views[0].authoredDisplay.layers[0].visible=!layer.visible;
  assert.deepEqual(committed.session.workspace,expected);
  assert.deepEqual(session.workspace,workspace);
});

test('only a frozen history preview shares view rows, including after restored position metadata',async()=>{
  const workspace=await initial(),api=commands.createWorkspaceHistoryApi(),workspaceId='history:test';
  const view=workspace.views[0],id=workspace.records[0].id;
  view.positions[id]={x:42,y:14,vendor:{keep:[1,'位置']}};
  const session=await api.startWorkspaceSession(workspaceId,workspace);
  const layer=view.authoredDisplay.layers[0],operations=[{type:'view.edit',viewId:view.id,operations:[
    {type:'layer.visibility.set',id:layer.id,visible:!layer.visible},
    {type:'position.set',id,x:50,y:45},
  ]}];
  const publicBatch=await commands.prepareVersionedWorkspaceBatch(session.workspace,operations);
  const input={...request(workspace),action:{kind:'edit',operations}};
  const preview=await api.prepareHistoryAction(session,input);
  assert.equal(JSON.stringify(preview.changes),JSON.stringify(publicBatch.changes));
  const change=preview.changes.find(op=>op.kind==='view');
  assert.equal(change.before.value,session.workspace.views[0]);
  assert.deepEqual(change.after.value.positions[id],{x:50,y:45,vendor:{keep:[1,'位置']}});
  assert.throws(()=>{change.after.value.positions[id].vendor.keep[0]=9;},TypeError);
  assert.throws(()=>{change.before.value.authoredDisplay.layers[0].visible=false;},TypeError);
  operations[0].operations[0].visible=layer.visible;
  const copy=publicBatch.changes.find(op=>op.kind==='view');
  copy.before.value.authoredDisplay.layers[0].name='mutated';
  copy.after.value.positions[id].vendor.keep.length=0;
  assert.equal(session.workspace.views[0].authoredDisplay.layers[0].name,layer.name);
  assert.deepEqual(publicBatch.workspace.views[0].positions[id],change.after.value.positions[id]);
  assert.equal(change.after.value.authoredDisplay.layers[0].visible,!layer.visible);
  const saved=await api.commitHistoryAction(session,preview);
  assert.deepEqual(saved.session.workspace,publicBatch.workspace);
  assert.equal((await api.commitHistoryAction(saved.session,preview)).receipt.replayed,true);
});
