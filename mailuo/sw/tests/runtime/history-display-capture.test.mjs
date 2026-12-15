import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi,createInMemoryWorkspaceHistoryStore,
  inspectWorkspaceHistorySession,prepareVersionedWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const raw=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
raw.formatVersion='0.5.2';raw.exchange={format:'mailuo-exchange',version:1};
const source=await migrateWorkspaceV2ToV3(raw),config=source.views[0].authoredDisplay;
config.nodeDisplays[0].details=JSON.parse('{"b":2,"a":1,"__proto__":{"z":1}}');
const operations=(...values)=>[{type:'view.edit',viewId:source.views[0].id,operations:values.map(value=>
  ({type:'view.setting',key:'authoredDisplay',value}))}];
const request=(session,id,action)=>({workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action});
const display=session=>session.workspace.views[0].authoredDisplay;
const setting=(plan,index=0)=>plan.action.operations[0].operations[index].value;

test('captured display settings share only immutable equal rows and persist all intermediate values in order',async()=>{
  const store=createInMemoryWorkspaceHistoryStore();store.compactHistory=true;
  const api=createWorkspaceHistoryApi(store),initial=await api.startWorkspaceSession('display-capture',source);
  const first=structuredClone(config);
  first.layers[0].visible=!first.layers[0].visible;
  const final=structuredClone(first);
  final.nodeDisplays[0].details=JSON.parse('{"a":1,"b":2,"__proto__":{"z":1}}');
  const action={kind:'edit',operations:operations(first,final)},expected=JSON.stringify(action);
  const prepared=await api.prepareHistoryAction(initial,request(initial,'two',action));
  assert.strictEqual(setting(prepared).nodeDisplays,display(initial).nodeDisplays);
  assert.notStrictEqual(setting(prepared,1).nodeDisplays[0],display(initial).nodeDisplays[0]);
  assert.strictEqual(setting(prepared,1).nodeDisplays[1],display(initial).nodeDisplays[1]);
  assert.throws(()=>{setting(prepared,1).nodeDisplays[0].details.a=99;},TypeError);
  first.layers[0].name='outside';final.nodeDisplays[0].details.a=42;
  assert.equal(JSON.stringify(prepared.action),expected);
  const committed=(await api.commitHistoryAction(initial,prepared)).session;
  assert.equal(JSON.stringify(display(committed)),JSON.stringify(setting(prepared,1)));
  assert.equal(JSON.stringify(display(initial)),JSON.stringify(config));
  const change=async(session,kind)=>(await api.commitHistoryAction(session,
    await api.prepareHistoryAction(session,request(session,kind,{kind})))).session;
  const undone=await change(committed,'undo'),redone=await change(undone,'redo');
  assert.equal(JSON.stringify(display(undone)),JSON.stringify(config));
  assert.equal(JSON.stringify(display(redone)),JSON.stringify(display(committed)));
  const restored=await inspectWorkspaceHistorySession(api.serializeWorkspaceSession(redone));
  assert.equal(JSON.stringify(display(restored)),JSON.stringify(display(committed)));
});

test('an external batch detaches a frozen setting and preview still rejects a changed input',async()=>{
  const api=createWorkspaceHistoryApi(createInMemoryWorkspaceHistoryStore());
  const initial=await api.startWorkspaceSession('display-external',source);
  const next=structuredClone(config);next.layers[0].name+=' edit';
  const action={kind:'edit',operations:operations(next)};
  const pending=api.prepareHistoryAction(initial,request(initial,'unstable',action));
  next.layers[1].name='late';await assert.rejects(pending,/changed during preview/);
  const plan=await api.prepareHistoryAction(initial,request(initial,'real',action));
  const external=await prepareVersionedWorkspaceBatch(initial.workspace,plan.action.operations);
  display(external).layers[1].name='private edit';
  assert.equal(setting(plan).layers[1].name,'late');
  assert.equal(JSON.stringify(display(initial)),JSON.stringify(config));
});
