import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
async function original(){
  const workspace=clone(fixture);workspace.formatVersion='0.5.2';workspace.exchange={format:'mailuo-exchange',version:1};
  workspace.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',pages:[{pageId:'p1',text:'通信依据'}]}];
  workspace.citations=[{id:'citation:one',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'version:one',pageId:'p1',range:{start:0,end:2},excerpt:'通信'},status:'unverified'}];
  return migrateWorkspaceV2ToV3(workspace);
}
const request=(session,id,action)=>({workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action});
const rename=workspace=>({kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,
  value:{...clone(workspace.records[0]),fields:{name:'甲修订'}}}]});
const move={kind:'edit',operations:[{type:'view.edit',viewId:'view:layers',operations:[{
  type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:{x:45,y:30}}]}]}]};
function observedStore(){
  const inner=commands.createInMemoryWorkspaceHistoryStore(),calls=[];
  return {calls,port:{read:id=>inner.read(id),create:(id,value)=>inner.create(id,value),
    compareAndSwap:async input=>{calls.push(clone(input));return inner.compareAndSwap(input);}}};
}
async function perform(workspace,action){
  const {port,calls}=observedStore(),api=commands.createWorkspaceHistoryApi(port);
  const session=await api.startWorkspaceSession('storage',workspace),current=api.serializeWorkspaceSession(session);
  const req=request(session,'edit-once',action);
  const result=await api.commitHistoryAction(session,await api.prepareHistoryAction(session,req));
  return {current,next:api.serializeWorkspaceSession(result.session),req,calls,result};
}

test('storage receives the full request and inspection validates a complete successor',async()=>{
  const initial=await original(),committed=await perform(initial,rename(initial));
  assert.deepEqual(committed.calls[0].request,committed.req);
  const before=await commands.inspectWorkspaceHistorySession(committed.current);
  const after=await commands.inspectWorkspaceHistorySession(committed.next);
  const expected=clone(initial);expected.records[0].fields.name='甲修订';expected.records[0].revision=1;
  assert.equal(before.revision,0);assert.deepEqual(before.workspace,initial);
  assert.equal(after.revision,1);assert.deepEqual(after.workspace,expected);
  assert.match(before.digest,/^[a-f0-9]{64}$/);assert.equal(after.receipts[0].requestId,'edit-once');
  const verified=await commands.verifyWorkspaceHistoryTransition(committed.current,committed.next,committed.req);
  assert.deepEqual(verified.next.workspace,expected);assert.equal(verified.current.digest,before.digest);
  const altered=JSON.parse(committed.next);altered.state.workspace.records[0].fields.name='不可信';
  await assert.rejects(commands.inspectWorkspaceHistorySession(JSON.stringify(altered)),/checksum|校验/i);
});

test('a separately valid successor of a different request cannot be published under this request',async()=>{
  const initial=await original(),left=await perform(initial,rename(initial)),right=await perform(initial,move);
  assert.deepEqual(left.current,right.current);
  await commands.inspectWorkspaceHistorySession(right.next);
  await assert.rejects(commands.verifyWorkspaceHistoryTransition(left.current,right.next,left.req),/request|transition|history|请求|历史/i);
  assert.deepEqual((await commands.inspectWorkspaceHistorySession(left.current)).workspace,initial);
});

test('successor verification replays the real citation-preserving copy transaction',async()=>{
  const initial=await original(),counts=new Map();
  const plan=await commands.planWorkspaceSelectionCopy(initial,{viewId:'view:layers',
    selectedNodeDisplayIds:['node:a:letters','node:b:letters'],targets:[{sourceLayerId:'layer:letters',newLayer:{
      id:'layer:copy',name:'副本',visible:true,mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:-5.5}}}],
    recordLabels:{'person:a':'甲','person:b':'乙'}},kind=>{
      const number=(counts.get(kind)??0)+1;counts.set(kind,number);return `copy:${kind}:${number}`;
    });
  assert.equal(plan.canCommit,true);assert.equal(plan.citations.length,1);
  const {current,next,req}=await perform(initial,{kind:'copy-selection',plan});
  const verified=await commands.verifyWorkspaceHistoryTransition(current,next,req);
  assert.equal(verified.next.workspace.citations.length,2);
  assert.equal(verified.next.workspace.citations[1].target.id,'copy:relation:1');
  assert.deepEqual(verified.next.workspace.sourceVersions,initial.sourceVersions);
  const forged=clone(req);forged.action.plan.citations[0].newCitationId='forged';
  await assert.rejects(commands.verifyWorkspaceHistoryTransition(current,next,forged),/copy|preview|history|request|计划|历史/i);
});
