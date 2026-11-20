import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
async function original(){
  const workspace=clone(fixture);
  workspace.formatVersion='0.5.2';
  workspace.exchange={format:'mailuo-exchange',version:1};
  workspace.sourceVersions=[{sourceId:'source:letter',versionId:'version:one',pages:[{pageId:'p1',text:'通信依据'}]}];
  workspace.citations=[{id:'citation:one',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'version:one',pageId:'p1',range:{start:0,end:2},excerpt:'通信'},status:'unverified'}];
  return migrateWorkspaceV2ToV3(workspace);
}
const workspaceId='history:hardening';
const req=(session,requestId,action)=>({workspaceId,expectedRevision:session.revision,requestId,action});
const rename=workspace=>({kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,
  value:{...clone(workspace.records[0]),fields:{name:'甲修订'}}}]});
const move={kind:'edit',operations:[{type:'view.edit',viewId:'view:layers',operations:[{
  type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:{x:45,y:30}}]}]}]};
async function clients(workspace){
  const store=commands.createInMemoryWorkspaceHistoryStore();
  const a=commands.createWorkspaceHistoryApi(store),b=commands.createWorkspaceHistoryApi(store);
  const left=await a.startWorkspaceSession(workspaceId,workspace),right=await b.loadWorkspaceSession(workspaceId);
  return {a,b,left,right};
}
async function planCopy(workspace){
  const request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters','node:b:letters'],
    targets:[{sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'副本',visible:true,
      mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:-5.5}}}],recordLabels:{'person:a':'甲','person:b':'乙'}};
  const counts=new Map();
  return commands.planWorkspaceSelectionCopy(workspace,request,kind=>{
    const number=(counts.get(kind)??0)+1;counts.set(kind,number);return `copy:${kind}:${number}`;
  });
}

test('the same request ID and content racing through shared authority is committed once',async()=>{
  const initial=await original(),{a,b,left,right}=await clients(initial),action=rename(initial);
  const [p1,p2]=await Promise.all([a.prepareHistoryAction(left,req(left,'same',action)),b.prepareHistoryAction(right,req(right,'same',action))]);
  const results=await Promise.all([a.commitHistoryAction(left,p1),b.commitHistoryAction(right,p2)]);
  assert.deepEqual(results.map(result=>result.receipt.replayed).sort(),[false,true]);
  assert.ok(results.every(result=>result.receipt.committedRevision===1));
  const expected=clone(initial);expected.records[0].fields.name='甲修订';expected.records[0].revision=1;
  const current=await a.loadWorkspaceSession(workspaceId);
  assert.equal(current.revision,1);assert.deepEqual(current.workspace,expected);
  assert.deepEqual(initial,await original());
});

test('one request ID with different content cannot win two concurrent commits',async()=>{
  const initial=await original(),{a,b,left,right}=await clients(initial);
  const [p1,p2]=await Promise.all([a.prepareHistoryAction(left,req(left,'collision',rename(initial))),b.prepareHistoryAction(right,req(right,'collision',move))]);
  const results=await Promise.allSettled([a.commitHistoryAction(left,p1),b.commitHistoryAction(right,p2)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(results.filter(result=>result.status==='rejected').length,1);
  const expected=clone(initial);
  if(results[0].status==='fulfilled'){expected.records[0].fields.name='甲修订';expected.records[0].revision=1;}
  else {const node=expected.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters');node.position={x:45,y:30};node.fixed=true;}
  const current=await a.loadWorkspaceSession(workspaceId);
  assert.equal(current.revision,1);assert.deepEqual(current.workspace,expected);
});

test('copy rejects nested plan or citation tampering and a changed baseline atomically',async()=>{
  const initial=await original(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const plan=await planCopy(initial);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  assert.ok(plan.citations.length>0);
  const prepared=await api.prepareHistoryAction(session,req(session,'nested',{kind:'copy-selection',plan}));
  prepared.action.plan.request.targets[0].newLayer.mailuoLayerDepth.depth=-99;
  await assert.rejects(api.commitHistoryAction(session,prepared),/copy|preview|stale|changed|plan|复制|预览/i);
  assert.deepEqual((await api.loadWorkspaceSession(workspaceId)).workspace,initial);
  for(const mutate of [p=>{p.citations[0].newCitationId='copy:forged-citation';},
    p=>{p.baseline.sourceVersions[0].pages[0].text='altered evidence';}]){
    const bad=clone(plan);mutate(bad);
    await assert.rejects(api.prepareHistoryAction(session,req(session,'tampered',{kind:'copy-selection',plan:bad})),/copy|preview|stale|changed|plan|复制|预览/i);
    assert.equal((await api.loadWorkspaceSession(workspaceId)).revision,0);
    assert.deepEqual((await api.loadWorkspaceSession(workspaceId)).workspace,initial);
  }
  const edit=await api.prepareHistoryAction(session,req(session,'rename',rename(initial)));
  session=(await api.commitHistoryAction(session,edit)).session;
  await assert.rejects(api.prepareHistoryAction(session,req(session,'stale-copy',{kind:'copy-selection',plan})),/copy|preview|stale|changed|复制|预览/i);
  const expected=clone(initial);expected.records[0].fields.name='甲修订';expected.records[0].revision=1;
  assert.deepEqual((await api.loadWorkspaceSession(workspaceId)).workspace,expected);
});

test('a request retried after cache restoration returns the newest session and original receipt',async()=>{
  const initial=await original(),api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession(workspaceId,initial);
  const firstRequest=req(session,'retry-after-reopen',rename(initial));
  session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,firstRequest))).session;
  session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,req(session,'later-move',move)))).session;
  const cache=api.serializeWorkspaceSession(session),reopened=commands.createWorkspaceHistoryApi();
  const restored=await reopened.restoreWorkspaceSession(cache);
  const replay=await reopened.commitHistoryAction(restored,await reopened.prepareHistoryAction(restored,firstRequest));
  const expected=clone(initial);expected.records[0].fields.name='甲修订';expected.records[0].revision=1;
  const node=expected.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters');
  node.position={x:45,y:30};node.fixed=true;
  assert.deepEqual(replay.session.workspace,expected);assert.equal(replay.session.revision,2);
  assert.deepEqual(replay.receipt,{requestId:'retry-after-reopen',committedRevision:1,replayed:true});
  const conflict={...firstRequest,action:move};
  await assert.rejects(async()=>reopened.commitHistoryAction(restored,await reopened.prepareHistoryAction(restored,conflict)),/request|duplicate|请求|重复/i);
  assert.deepEqual((await reopened.loadWorkspaceSession(workspaceId)).workspace,expected);
});
