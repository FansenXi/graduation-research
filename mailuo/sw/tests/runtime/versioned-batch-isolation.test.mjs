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
