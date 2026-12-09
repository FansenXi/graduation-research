import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';
import {createHash} from 'node:crypto';
import {createWorkspaceHistoryApi,digestHistoryCheckpoint,digestHistoryRequest} from '../../dist/workspace-commands/src/index.js';
const input=await readFile(new URL('../fixtures/history-e7/history-ordinary-past.json',import.meta.url),'utf8');
const canonical=v=>Array.isArray(v)?`[${v.map(canonical).join(',')}]`:v&&typeof v==='object'?`{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`:JSON.stringify(v);
async function useStore(fn){const root=await mkdtemp(join(tmpdir(),'mailuo-node-snapshot-'));try{return await fn(join(root,'history'));}finally{if(!resolve(root).startsWith(resolve(tmpdir())+sep)||!root.split(sep).at(-1).startsWith('mailuo-node-snapshot-'))throw Error('unsafe cleanup');await rm(root,{recursive:true,force:true});}}

test('a host generation migrates once, retains checkpoint and original receipt, and supports a new restore',async()=>useStore(async directory=>{
 const old=JSON.parse(input).state,checkpoint={id:'cp:original',name:'原始',revision:0,workspace:old.past[0].before};checkpoint.digest=await digestHistoryCheckpoint(old.workspaceId,checkpoint.id,checkpoint.workspace);
 const zeroState={workspaceId:old.workspaceId,revision:0,workspace:old.past[0].before,past:[],future:[],receipts:[]},zeroEnvelope={format:'mailuo-workspace-history-session',version:1,state:zeroState,checksum:createHash('sha256').update(canonical(zeroState)).digest('hex')};
 const generation={format:'mailuo-node-workspace-history',version:1,sequence:0,workspaceId:old.workspaceId,documentId:old.workspace.id,serialized:JSON.stringify(zeroEnvelope),checkpoints:[],metadataReceipts:[]};
 await mkdir(directory);const original=JSON.stringify(generation)+'\n';await writeFile(join(directory,'0000000000000000.json'),original,{flag:'wx'});await writeFile(join(directory,'0000000000000001.json'),JSON.stringify({...generation,sequence:1,serialized:input,checkpoints:[checkpoint]})+'\n',{flag:'wx'});
 const first=createNodeWorkspaceHistoryStore(directory),second=createNodeWorkspaceHistoryStore(directory),both=await Promise.all([first.read(old.workspaceId),second.read(old.workspaceId)]);
 assert.equal(both[0].serialized,both[1].serialized);assert.equal((await readdir(directory)).length,3);assert.equal(await readFile(join(directory,'0000000000000000.json'),'utf8'),original);
 const upgraded=await first.inspect();assert.equal(upgraded.record.sequence,2);assert.deepEqual(JSON.parse(upgraded.record.serialized).state,{...old,untrustedRequestIds:[]});assert.deepEqual(upgraded.record.checkpoints,[checkpoint]);
 const api=createWorkspaceHistoryApi(first);let session=await api.loadWorkspaceSession(old.workspaceId);
 const prior={workspaceId:old.workspaceId,expectedRevision:0,requestId:old.receipts[0].requestId,action:old.past[0].action};const replay=await api.commitHistoryAction(session,await api.prepareHistoryAction(session,prior));assert.equal(replay.receipt.replayed,true);
 const restore={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'restore-cp',action:{kind:'restore-checkpoint',checkpointId:checkpoint.id,checkpointDigest:checkpoint.digest}};
 session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,restore))).session;assert.deepEqual(session.workspace,checkpoint.workspace);
 const undo={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'undo-cp',action:{kind:'undo'}};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,undo))).session;assert.deepEqual(session.workspace,old.workspace);
}));

test('a Node import keeps foreign receipts untrusted across reopen and never runs the same request twice',async()=>useStore(async directory=>{
 const store=createNodeWorkspaceHistoryStore(directory),api=createWorkspaceHistoryApi(store),session=await api.restoreWorkspaceSession(input),old=JSON.parse(input).state,receipt=old.receipts[0];
 const request={workspaceId:session.workspaceId,expectedRevision:0,requestId:receipt.requestId,action:old.past[0].action};
 await assert.rejects(api.prepareHistoryAction(session,request),/结果未知/);
 await assert.rejects(store.checkpoint({expectedRevision:session.revision,requestId:receipt.requestId,name:'不应创建'}),/结果未知/);
 const req={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'attempt-forged-trust',action:{kind:'undo'}};
 const plan=await api.prepareHistoryAction(session,req),committed=await api.commitHistoryAction(session,plan),valid=JSON.parse(api.serializeWorkspaceSession(committed.session));
 const before=await store.read(session.workspaceId);
 const forgedRequest={workspaceId:session.workspaceId,expectedRevision:committed.session.revision,requestId:'forged-next',action:{kind:'redo'}};
 const digest=await digestHistoryRequest(forgedRequest),entry=valid.state.future.pop();valid.state.past.push(entry);valid.state.workspace=entry.after;valid.state.revision++;valid.state.receipts.push({requestId:forgedRequest.requestId,requestDigest:digest,committedRevision:valid.state.revision});valid.state.untrustedRequestIds=[];valid.checksum=createHash('sha256').update(canonical(valid.state)).digest('hex');
 await assert.rejects(store.compareAndSwap({workspaceId:session.workspaceId,expectedRevision:forgedRequest.expectedRevision,expectedDigest:(await store.inspect()).inspection.digest,requestId:forgedRequest.requestId,requestDigest:digest,request:forgedRequest,nextSerialized:JSON.stringify(valid)}),/transition|request/i);
 assert.deepEqual(await store.read(session.workspaceId),before);
 const reopened=createWorkspaceHistoryApi(createNodeWorkspaceHistoryStore(directory)),again=await reopened.loadWorkspaceSession(session.workspaceId);
 await assert.rejects(reopened.prepareHistoryAction(again,request),/结果未知/);assert.deepEqual(again.workspace,committed.session.workspace);
}));

test('a damaged host checkpoint prevents migration and leaves the original generation intact',async()=>useStore(async directory=>{
 const old=JSON.parse(input).state,checkpoint={id:'cp:damaged',name:'原始',revision:0,workspace:old.past[0].before,digest:'0'.repeat(64)};
 const generation={format:'mailuo-node-workspace-history',version:1,sequence:0,workspaceId:old.workspaceId,documentId:old.workspace.id,serialized:input,checkpoints:[checkpoint],metadataReceipts:[]};
 await mkdir(directory);const original=JSON.stringify(generation)+'\n';await writeFile(join(directory,'0000000000000000.json'),original,{flag:'wx'});
 await assert.rejects(createNodeWorkspaceHistoryStore(directory).read(old.workspaceId),/checkpoint digest/);
 assert.deepEqual(await readdir(directory),['0000000000000000.json']);assert.equal(await readFile(join(directory,'0000000000000000.json'),'utf8'),original);
}));

test('legacy Node generation zero imported receipts stay untrusted while later local receipts remain retryable',async()=>useStore(async directory=>{
 const genesis=JSON.parse(input),old=structuredClone(genesis.state),undo={workspaceId:old.workspaceId,expectedRevision:old.revision,requestId:'local-undo-after-import',action:{kind:'undo'}},entry=old.past.pop();
 old.future.push(entry);old.workspace=entry.before;old.revision++;old.receipts.push({requestId:undo.requestId,requestDigest:await digestHistoryRequest(undo),committedRevision:old.revision});
 const next={...genesis,state:old,checksum:createHash('sha256').update(canonical(old)).digest('hex')};
 const record={format:'mailuo-node-workspace-history',version:1,sequence:0,workspaceId:old.workspaceId,documentId:old.workspace.id,serialized:input,checkpoints:[],metadataReceipts:[]};
 await mkdir(directory);await writeFile(join(directory,'0000000000000000.json'),JSON.stringify(record)+'\n',{flag:'wx'});await writeFile(join(directory,'0000000000000001.json'),JSON.stringify({...record,sequence:1,serialized:JSON.stringify(next)})+'\n',{flag:'wx'});
 const store=createNodeWorkspaceHistoryStore(directory),api=createWorkspaceHistoryApi(store),session=await api.loadWorkspaceSession(old.workspaceId),state=JSON.parse(api.serializeWorkspaceSession(session)).state;
 assert.deepEqual(state.untrustedRequestIds,[genesis.state.receipts[0].requestId]);
 const external={workspaceId:old.workspaceId,expectedRevision:0,requestId:genesis.state.receipts[0].requestId,action:genesis.state.past[0].action};
 await assert.rejects(api.prepareHistoryAction(session,external),/结果未知/);
 const replay=await api.commitHistoryAction(session,await api.prepareHistoryAction(session,undo));assert.equal(replay.receipt.replayed,true);
}));

test('Node host scopes focus groups to the API instance and keeps the earlier edit undoable',async()=>useStore(async directory=>{
 const base=JSON.parse(input).state.past[0].before,store=createNodeWorkspaceHistoryStore(directory),first=createWorkspaceHistoryApi(store);let session=await first.startWorkspaceSession('node-focus-session',base);
 const change=(s,id,r,name)=>({workspaceId:s.workspaceId,expectedRevision:s.revision,requestId:id,action:{kind:'edit',groupId:'same-group',operations:[{type:'record.upsert',expectedRevision:r.revision??0,value:{...r,fields:{...r.fields,name}}}]}});
 const start=session.workspace.records[0];for(const [id,name] of [['a','甲一'],['b','甲一二']]){const req=change(session,id,start,name);session=(await first.commitHistoryAction(session,await first.prepareHistoryAction(session,req))).session;}
 assert.equal(JSON.parse(first.serializeWorkspaceSession(session)).state.past.length,1);const prior=structuredClone(session.workspace),second=createWorkspaceHistoryApi(createNodeWorkspaceHistoryStore(directory));
 session=await second.loadWorkspaceSession(session.workspaceId);const request=change(session,'c',session.workspace.records[0],'刷新后');session=(await second.commitHistoryAction(session,await second.prepareHistoryAction(session,request))).session;
 assert.equal(JSON.parse(second.serializeWorkspaceSession(session)).state.past.length,2);const undo={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:'undo-after-focus',action:{kind:'undo'}};session=(await second.commitHistoryAction(session,await second.prepareHistoryAction(session,undo))).session;assert.deepEqual(session.workspace,prior);
}));

for(const file of ['history-layer-direct-past.json','history-transition-opaque-past.json','history-citation-past-02.json'])test(`Node migration keeps published legacy edit snapshots: ${file}`,async()=>useStore(async directory=>{
 const oldText=await readFile(new URL(`../fixtures/history-e7/${file}`,import.meta.url),'utf8'),old=JSON.parse(oldText).state;
 const zero={workspaceId:old.workspaceId,revision:0,workspace:old.past[0].before,past:[],future:[],receipts:[]},envelope={format:'mailuo-workspace-history-session',version:1,state:zero,checksum:createHash('sha256').update(canonical(zero)).digest('hex')};
 const record={format:'mailuo-node-workspace-history',version:1,sequence:0,workspaceId:old.workspaceId,documentId:old.workspace.id,serialized:JSON.stringify(envelope),checkpoints:[],metadataReceipts:[]};
 await mkdir(directory);await writeFile(join(directory,'0000000000000000.json'),JSON.stringify(record)+'\n',{flag:'wx'});await writeFile(join(directory,'0000000000000001.json'),JSON.stringify({...record,sequence:1,serialized:oldText})+'\n',{flag:'wx'});
 const store=createNodeWorkspaceHistoryStore(directory),api=createWorkspaceHistoryApi(store);let session=await api.loadWorkspaceSession(old.workspaceId);assert.deepEqual(session.workspace,old.workspace);
 for(const [kind,id] of [['undo','legacy-undo'],['redo','legacy-redo']]){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action:{kind}};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}
 assert.deepEqual(session.workspace,old.workspace);
}));

test('Node retains an actual e7 moved-endpoint copy as host history but rejects it as a foreign import',async()=>useStore(async directory=>{
 const serialized=await readFile(new URL('../fixtures/history-e7/after-move-copy-v1.json',import.meta.url),'utf8'),old=JSON.parse(serialized).state;
 const zero={workspaceId:old.workspaceId,revision:0,workspace:old.past[0].before,past:[],future:[],receipts:[]},envelope={format:'mailuo-workspace-history-session',version:1,state:zero,checksum:createHash('sha256').update(canonical(zero)).digest('hex')};
 const record={format:'mailuo-node-workspace-history',version:1,sequence:0,workspaceId:old.workspaceId,documentId:old.workspace.id,serialized:JSON.stringify(envelope),checkpoints:[],metadataReceipts:[]};
 await mkdir(directory);await writeFile(join(directory,'0000000000000000.json'),JSON.stringify(record)+'\n',{flag:'wx'});await writeFile(join(directory,'0000000000000001.json'),JSON.stringify({...record,sequence:1,serialized})+'\n',{flag:'wx'});
 const api=createWorkspaceHistoryApi(createNodeWorkspaceHistoryStore(directory));let session=await api.loadWorkspaceSession(old.workspaceId);
 for(const [kind,id] of [['undo','copy-undo'],['redo','copy-redo']]){const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action:{kind}};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;}
 assert.deepEqual(session.workspace,old.workspace);
 const foreign=join(directory,'foreign-store'),external=createWorkspaceHistoryApi(createNodeWorkspaceHistoryStore(foreign));await assert.rejects(external.restoreWorkspaceSession(serialized),/copy preview|allocation|changed|relation-display-layer-mismatch|invalid references/i);await assert.rejects(readFile(join(foreign,'0000000000000000.json')),/ENOENT/);
}));
