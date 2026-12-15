import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';
import {createWorkspaceHistoryApi,digestHistoryCheckpoint} from '../../dist/workspace-commands/src/index.js';

const workspace=JSON.parse(await readFile(new URL('../fixtures/source-reference-workspace.json',import.meta.url),'utf8'));
async function usingStore(fn){
  const root=await mkdtemp(join(tmpdir(),'mailuo-node-history-test-'));
  try{return await fn(join(root,'history'))}finally{
    if(!resolve(root).startsWith(resolve(tmpdir())+sep)||!root.split(sep).at(-1).startsWith('mailuo-node-history-test-'))throw Error('unsafe test cleanup');
    await rm(root,{recursive:true,force:true});
  }
}

test('checkpoint authority and complete history survive API reload and reject fabricated replacements',async()=>usingStore(async directory=>{
  const store=createNodeWorkspaceHistoryStore(directory),api=createWorkspaceHistoryApi(store),id='session:independent-from-document';
  assert.equal(await store.read(id),undefined);
  let session=await api.startWorkspaceSession(id,workspace);
  const cp=await store.checkpoint({expectedRevision:0,requestId:'checkpoint',name:'  '+ '文'.repeat(121)+'  '});
  assert.equal(cp.checkpoint.name,'  '+ '文'.repeat(121)+'  ');
  for(const name of ['', '   ', 'bad\nname', 'bad\u0085name'])
    await assert.rejects(store.checkpoint({expectedRevision:0,requestId:'invalid-name',name}),/checkpoint name/);
  const original=structuredClone(session.workspace),record=structuredClone(original.records.find(item=>item.id==='a'));
  record.fields.name='事务后甲';
  let request={workspaceId:id,expectedRevision:0,requestId:'edit',action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:record}]}};
  session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
  const restore={workspaceId:id,expectedRevision:1,requestId:'restore',action:{kind:'restore-checkpoint',checkpointId:cp.checkpoint.id,checkpointDigest:cp.checkpoint.digest}};
  await assert.rejects(api.prepareHistoryAction(session,{...restore,action:{...restore.action,workspace:original}}),/invalid history request action/);
  await assert.rejects(api.prepareHistoryAction(session,{...restore,action:{...restore.action,checkpointId:'invented'}}),/checkpoint/);
  await assert.rejects(api.prepareHistoryAction(session,{...restore,action:{...restore.action,checkpointDigest:'0'.repeat(64)}}),/checkpoint/);
  const valid=await api.prepareHistoryAction(session,restore),reader=store.readCheckpoint;
  store.readCheckpoint=async()=>undefined;
  await assert.rejects(api.commitHistoryAction(session,valid),/checkpoint/);
  store.readCheckpoint=reader;
  session=await api.loadWorkspaceSession(id);
  assert.equal(session.revision,1);
  session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,restore))).session;
  assert.deepEqual(session.workspace,original);
  const reopenedApi=createWorkspaceHistoryApi(createNodeWorkspaceHistoryStore(directory));
  const reloaded=await reopenedApi.loadWorkspaceSession(id);
  assert.equal(reloaded.revision,2);assert.deepEqual(reloaded.workspace,original);
  const undo={workspaceId:id,expectedRevision:2,requestId:'undo',action:{kind:'undo'}};
  const undone=(await reopenedApi.commitHistoryAction(reloaded,await reopenedApi.prepareHistoryAction(reloaded,undo))).session;
  assert.equal(undone.workspace.records.find(item=>item.id==='a').fields.name,'事务后甲');
  assert.notEqual(await digestHistoryCheckpoint(id,cp.checkpoint.id,original),await digestHistoryCheckpoint('other',cp.checkpoint.id,original));
}));

test('restore preserves accepted missing-source evidence and reports its diagnostic',async()=>usingStore(async directory=>{
  const original=structuredClone(workspace);
  original.sourceVersions=[];
  original.citations=[{id:'citation:missing',target:{kind:'record',id:'a'},locator:{sourceId:'missing-source',versionId:'missing-version',pageId:'p1',range:{start:0,end:2},excerpt:'依据'},status:'unverified'}];
  const store=createNodeWorkspaceHistoryStore(directory),api=createWorkspaceHistoryApi(store),id='session:missing-source';
  let session=await api.startWorkspaceSession(id,original);
  const cp=await store.checkpoint({expectedRevision:0,requestId:'save-cp',name:'保留缺失来源'});
  const record=structuredClone(original.records.find(item=>item.id==='a'));record.fields.name='修改甲';
  const edit={workspaceId:id,expectedRevision:0,requestId:'edit',action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:record}]}};
  session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,edit))).session;
  const restore={workspaceId:id,expectedRevision:1,requestId:'restore',action:{kind:'restore-checkpoint',checkpointId:cp.checkpoint.id,checkpointDigest:cp.checkpoint.digest}};
  const preview=await api.prepareHistoryAction(session,restore);
  assert.match(JSON.stringify(preview.changes),/missing-source/);
  session=(await api.commitHistoryAction(session,preview)).session;
  assert.deepEqual(session.workspace,original);
}));

test('published generations remain private and byte changes invalidate a warm read',async()=>usingStore(async directory=>{
  const store=createNodeWorkspaceHistoryStore(directory),api=createWorkspaceHistoryApi(store),id='session:private-metadata';
  const current=await api.startWorkspaceSession(id,workspace);
  const cp=await store.checkpoint({expectedRevision:0,requestId:'pin',name:'存档'});
  const record=structuredClone(current.workspace.records.find(item=>item.id==='a'));
  record.fields.name='新名称';
  const request={workspaceId:id,expectedRevision:0,requestId:'edit',action:{kind:'edit',
    operations:[{type:'record.upsert',expectedRevision:0,value:record}]}};
  await api.commitHistoryAction(current,await api.prepareHistoryAction(current,request));
  const copy=await store.inspect();
  copy.record.checkpoints[0].workspace.records.length=0;
  copy.record.metadataReceipts[0].requestId='other';
  copy.record.serialized='not a session';
  const reloaded=createNodeWorkspaceHistoryStore(directory);
  assert.equal((await reloaded.inspect()).record.metadataReceipts[0].requestId,'pin');
  assert.deepEqual((await reloaded.readCheckpoint(id,cp.checkpoint.id)).workspace,workspace);
  assert.equal((await reloaded.read(id)).revision,1);
  const path=join(directory,'0000000000000002.json');
  const disk=await readFile(path,'utf8');
  const changed=disk.replace('新名称','坏名称');
  assert.equal(Buffer.byteLength(disk),Buffer.byteLength(changed));
  assert.notEqual(changed,disk);
  await writeFile(path,changed);
  await assert.rejects(()=>reloaded.read(id),/checksum/);
  await writeFile(path,disk);
  assert.equal((await store.inspect()).inspection.revision,1);
}));
