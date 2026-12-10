import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createInMemoryWorkspaceHistoryStore,createWorkspaceHistoryApi,planWorkspaceSelectionCopy,restoreWorkspaceSelectionCopy,verifyWorkspaceHistoryTransition} from '../../dist/workspace-commands/src/index.js';
import {prepareTrustedE7HistoryMigration} from '../../dist/workspace-commands/src/workspace-history.js';
const read=name=>readFile(new URL(`../fixtures/history-e7/${name}`,import.meta.url),'utf8');
const canonical=v=>Array.isArray(v)?`[${v.map(canonical).join(',')}]`:v&&typeof v==='object'?`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`:JSON.stringify(v);
const encode=x=>{x.checksum=createHash('sha256').update(canonical(x.state)).digest('hex');return JSON.stringify(x);};
function authority(serialized){let saved={serialized,revision:JSON.parse(serialized).state.revision};return {async read(){return structuredClone(saved);},async create(){throw Error('exists');},async compareAndSwap(input){const {next}=await verifyWorkspaceHistoryTransition(saved.serialized,input.nextSerialized,input.request,undefined,input.focusOwner);saved={serialized:input.nextSerialized,revision:next.revision};return {status:'committed',committedRevision:next.revision,currentSerialized:input.nextSerialized};}};}
async function step(api,s,id,kind){return (await api.commitHistoryAction(s,await api.prepareHistoryAction(s,{workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:id,action:{kind}}))).session;}

test('host e7 move-and-copy history remains exact while its unequal external history is rejected',async()=>{
 const original=await read('after-move-copy-v1.json'),old=JSON.parse(original).state,entry=old.past.at(-1);assert.equal(entry.action.plan.version,1);assert.equal(entry.action.plan.relations.length,0);
 const migrated=await prepareTrustedE7HistoryMigration(original),api=createWorkspaceHistoryApi(authority(migrated));let session=await api.loadWorkspaceSession(old.workspaceId);session=await step(api,session,'host-undo','undo');assert.deepEqual(session.workspace,entry.before);session=await step(api,session,'host-redo','redo');assert.deepEqual(session.workspace,old.workspace);
 const store=createInMemoryWorkspaceHistoryStore(),external=createWorkspaceHistoryApi(store);await assert.rejects(external.restoreWorkspaceSession(original),/copy preview|allocation|changed|relation-display-layer-mismatch|invalid references/i);assert.equal(await store.read(old.workspaceId),undefined);assert.equal(await read('after-move-copy-v1.json'),original);
 await assert.rejects(restoreWorkspaceSelectionCopy(entry.after,entry.copyHistory,'undo'),/copy preview|allocation|changed|relation-display-layer-mismatch|invalid references/i);
 const tampered=JSON.parse(original),copy=tampered.state.past.at(-1);copy.action.plan.version=2;copy.copyHistory.plan.version=2;await assert.rejects(external.restoreWorkspaceSession(encode(tampered)),/copy preview|allocation|changed|relation-display-layer-mismatch|invalid references/i);assert.equal(await store.read(old.workspaceId),undefined);
});

test('host e7 redo branch preserves an already-undone unequal v1 copy',async()=>{
 const serialized=await read('after-move-copy-future-v1.json'),old=JSON.parse(serialized).state,entry=old.future.at(-1),migrated=await prepareTrustedE7HistoryMigration(serialized);
 const api=createWorkspaceHistoryApi(authority(migrated));let session=await api.loadWorkspaceSession(old.workspaceId);session=await step(api,session,'host-redo-copy','redo');assert.deepEqual(session.workspace,entry.after);session=await step(api,session,'host-undo-copy','undo');assert.deepEqual(session.workspace,old.workspace);
 const store=createInMemoryWorkspaceHistoryStore();await assert.rejects(createWorkspaceHistoryApi(store).restoreWorkspaceSession(serialized),/copy preview|allocation|changed|relation-display-layer-mismatch|invalid references/i);assert.equal(await store.read(old.workspaceId),undefined);
});

test('an equivalent e7 v1 copy can import under current rules but its receipt remains untrusted',async()=>{
 const serialized=await read('equivalent-copy-v1.json'),original=JSON.parse(serialized).state,entry=original.past.at(-1),api=createWorkspaceHistoryApi();let session=await api.restoreWorkspaceSession(serialized);assert.deepEqual(session.workspace,original.workspace);
 const imported=JSON.parse(api.serializeWorkspaceSession(session)).state;assert.deepEqual(imported.receipts,original.receipts);assert.deepEqual(imported.untrustedRequestIds,['old-equivalent-copy']);
 await assert.rejects(api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:0,requestId:'old-equivalent-copy',action:entry.action}),/结果未知/);
 assert.deepEqual(await restoreWorkspaceSelectionCopy(entry.after,entry.copyHistory,'undo'),entry.before);session=await step(api,session,'equivalent-undo','undo');assert.deepEqual(session.workspace,entry.before);session=await step(api,session,'equivalent-redo','redo');assert.deepEqual(session.workspace,original.workspace);
});

test('new copy after moving endpoints uses the current relation and citation plan',async()=>{
 const old=JSON.parse(await read('after-move-copy-v1.json')).state,entry=old.past.at(-1),before=entry.before;let n=0;
 const plan=await planWorkspaceSelectionCopy(before,entry.action.plan.request,kind=>`new:${kind}:${++n}`);assert.equal(plan.version,2);assert.equal(plan.canCommit,true);assert.equal(plan.relations.length,1);assert.equal(plan.citations.length,1);
 const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('current-copy',before);const action={workspaceId:session.workspaceId,expectedRevision:0,requestId:'current-copy-request',action:{kind:'copy-selection',plan}};
 session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,action))).session;assert.equal(session.workspace.relations.length,before.relations.length+1);assert.equal(session.workspace.citations.length,before.citations.length+1);assert.deepEqual(session.workspace.sources,before.sources);
 await assert.rejects(api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'old-plan',action:{kind:'copy-selection',plan:entry.action.plan}}),/copy|preview|plan/i);
});
