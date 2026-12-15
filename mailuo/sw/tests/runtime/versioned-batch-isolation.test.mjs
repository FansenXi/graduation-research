import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createWorkspaceHistoryApi,prepareVersionedWorkspaceBatch as batch} from '../../dist/workspace-commands/src/index.js';
import {requireJsonValue,validatedBatchOutput} from '../../dist/workspace-commands/src/versioned-batch.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const fresh=()=>({...structuredClone(fixture),formatVersion:'0.5.3',exchange:{format:'mailuo-exchange',version:1}});
const rename=[{type:'view.edit',viewId:'view:layers',operations:[{type:'view.setting',key:'label',value:'书信清单'}]}];

test('repeated display-only batches never share caller data, changes, or an earlier result',async()=>{
  const raw=fresh(),before=structuredClone(raw);
  const first=await batch(raw,rename);
  assert.equal(first.workspace.views[0].label,'书信清单');
  assert.equal(validatedBatchOutput({...first}),false);
  assert.equal(validatedBatchOutput(first),true);
  assert.equal(validatedBatchOutput(first),false);
  first.workspace.records[0].fields.name='改名';
  first.workspace.schema.relationTypes[0].roles.sender.max=0;
  first.workspace.sources[0].title='来源';
  first.workspace.relations[0].roles.author.length=0;
  first.workspace.views[1].label='修改其他视图';
  first.changes[0].after.value.positions['person:a'].x=900;
  assert.equal(first.workspace.views[0].positions['person:a'].x,7);
  assert.deepEqual(raw,before);
  const expected=structuredClone(before);
  expected.views[0].label='书信清单';
  assert.deepEqual((await batch(raw,rename)).workspace,expected);
  raw.relations[0].roles.author=['missing'];
  await assert.rejects(batch(raw,rename),/dangling ref/);
});

test('nested changes under a frozen root still require full descriptor checks',async()=>{
  const child={name:'初稿'},sealed=Object.seal([1]),w=fresh();
  w.extension=Object.freeze([child,sealed]);
  Object.freeze(w);
  await batch(w,rename);
  sealed.length=2;
  assert.throws(()=>requireJsonValue(w),/missing/);
  sealed.length=1;
  let reads=0;
  Object.defineProperty(child,'name',{enumerable:true,get(){reads++;return '初稿';}});
  await assert.rejects(batch(w,rename),/JSON data property/);
  assert.equal(reads,0);
});

test('a caller cannot reorder opaque metadata or adopt a hidden property while validation is pending',async()=>{
  for(const mutate of [extra=>{delete extra.future;extra.future=1;},extra=>Object.defineProperty(extra,'hidden',{value:1})]){
    const w=fresh();w.extra={future:1,opaque:'x'};
    const pending=batch(w,rename);mutate(w.extra);
    await assert.rejects(pending,/input changed|JSON data property/);
  }
});

test('a frozen history snapshot stays isolated from concurrent public batches and caller edits',async()=>{
  const api=createWorkspaceHistoryApi(),workspaceId='history:private-source',raw=fresh();
  raw.extension={future:[{opaque:1}],vendor:'unknown'};
  const session=await api.startWorkspaceSession(workspaceId,raw);
  const request={workspaceId,expectedRevision:0,requestId:'rename',action:{kind:'edit',operations:structuredClone(rename)}};
  const [preview,external]=await Promise.all([
    api.prepareHistoryAction(session,request),batch(session.workspace,request.action.operations)
  ]);
  external.workspace.records[0].fields.name='external';
  external.workspace.extension.future[0].opaque=2;
  assert.deepEqual(session.workspace,raw);
  const pending=api.prepareHistoryAction(session,request);
  request.action.operations[0].operations[0].value='changed';
  await assert.rejects(pending,/changed/);
  const saved=await api.commitHistoryAction(session,preview);
  const expected=structuredClone(raw);expected.views[0].label='书信清单';
  assert.deepEqual(saved.session.workspace,expected);
  assert.equal(JSON.stringify((await api.loadWorkspaceSession(workspaceId)).workspace),JSON.stringify(expected));
});

test('concurrent private plans validate their own final position metadata and only one may publish',async()=>{
  const raw=fresh(),api=createWorkspaceHistoryApi(),workspaceId='private-plans';
  const extra=JSON.parse('{"metadata":{"__proto__":{"note":"原始"},"value":[null,"甲"]}}');
  const pos=raw.views[0].positions['person:a'];
  Object.assign(pos,extra);
  const session=await api.startWorkspaceSession(workspaceId,raw);
  const request=x=>({workspaceId,expectedRevision:0,requestId:'move-'+x,action:{kind:'edit',operations:[
    {type:'view.edit',viewId:raw.views[0].id,operations:[{type:'position.set',id:'person:a',x,y:8}]}]}});
  const [a,b]=await Promise.all([api.prepareHistoryAction(session,request(3)),api.prepareHistoryAction(session,request(4))]);
  const result=await api.commitHistoryAction(session,b);
  assert.deepEqual(session.workspace,raw);
  await assert.rejects(api.commitHistoryAction(session,a));
  const expected=structuredClone(raw);
  expected.views[0].positions['person:a'].x=4;
  expected.views[0].positions['person:a'].y=8;
  assert.deepEqual(result.session.workspace,expected);
  assert.deepEqual((await api.loadWorkspaceSession(workspaceId)).workspace,expected);
  assert.ok(Object.isFrozen(result.session.workspace.views[0].positions['person:a'].metadata.value));
});

test('a rejected private edit never publishes invalid references or leaves a reusable result',async()=>{
  const raw=fresh(),api=createWorkspaceHistoryApi(),workspaceId='private-references';
  const session=await api.startWorkspaceSession(workspaceId,raw),relation=structuredClone(raw.relations[0]);
  const request={workspaceId,expectedRevision:0,requestId:'edit-again',action:{kind:'edit',
    operations:[{type:'relation.upsert',value:relation}]}};
  relation.roles.sender=['missing'];
  await assert.rejects(api.prepareHistoryAction(session,request),/dangling ref/);
  assert.deepEqual((await api.loadWorkspaceSession(workspaceId)).workspace,raw);
  relation.roles.sender=[...raw.relations[0].roles.sender];
  relation.fields.alias='往来书信';
  const prepared=await api.prepareHistoryAction(session,request);
  const result=await api.commitHistoryAction(session,prepared);
  assert.equal(result.session.workspace.relations[0].fields.alias,'往来书信');
  assert.deepEqual(session.workspace,raw);
});
