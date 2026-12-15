import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Worker,parentPort,workerData} from 'node:worker_threads';
import {createWorkspaceHistoryApi,inspectWorkspaceHistorySession,verifyWorkspaceHistoryTransition} from '../../dist/workspace-commands/src/index.js';
import {createNodeWorkspaceHistoryStore} from '../../tools/workspace-history-node-store.mjs';

const workspaceId='depth:session';
const editCount=compact=>compact?197:35;
const edits=editCount(workerData?.compactHistory);
const groupId='name-field',cancel={kind:'edit',groupId,cancelGroup:true,operations:[]};
const checkpointRequest={expectedRevision:14,requestId:'save',name:'第一次校订'};
const initial={
  format:'mailuo-workspace',formatVersion:'0.5.3',id:'depth:document',exchange:{format:'mailuo-exchange',version:1},
  schema:{recordTypes:[{id:'person',version:1,label:'人物',fields:[{id:'name',label:'名称',dataType:'string',required:true}]}],relationTypes:[]},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'原稿'}}],
  relations:[],sources:[],views:[],
};
function expected(n){
  return n===0?initial:{...initial,records:[{...initial.records[0],revision:n,fields:{name:'第 '+n+' 版'}}]};
}
function rename(n){
  return {kind:'edit',operations:[{type:'record.upsert',expectedRevision:n-1,
    value:{...expected(n-1).records[0],fields:{name:'第 '+n+' 版'}}}]};
}
function restore(checkpoint){
  return {kind:'restore-checkpoint',checkpointId:checkpoint.id,checkpointDigest:checkpoint.digest};
}

// Each phase starts with a fresh module graph. Opening another store in the
// writer's isolate could otherwise hit its last verified generation in memory.
async function restart(directory,phase,previous,compactHistory=workerData?.compactHistory){
  const worker=new Worker(new URL(import.meta.url),{workerData:{historyDepth:true,compactHistory,directory,phase,previous}});
  let result;
  worker.once('message',message=>{result=message});
  const [code]=await once(worker,'exit');
  assert.equal(code,0,phase);
  assert.ok(result,phase);
  return result;
}

async function runPhase({directory,phase,previous,compactHistory}){
  const store=createNodeWorkspaceHistoryStore(directory,{compactHistory}),api=createWorkspaceHistoryApi(store);
  let session=previous?await api.loadWorkspaceSession(workspaceId):await api.startWorkspaceSession(workspaceId,initial);
  let checkpoint=previous?.checkpoint;
  async function inspect(){
    const serialized=api.serializeWorkspaceSession(session),{record,inspection}=await store.inspect();
    const digest=createHash('sha256').update(serialized).digest('hex');
    assert.deepEqual(await store.read(workspaceId),{revision:session.revision,serialized});
    assert.equal(record.serialized,serialized);
    assert.equal(inspection.digest,digest);
    assert.deepEqual(inspection.workspace,session.workspace);
    assert.equal(inspection.revision,session.revision);
    assert.deepEqual(inspection.untrustedRequestIds,[]);
    const envelope=JSON.parse(serialized);
    assert.equal(envelope.format,'mailuo-workspace-history-session');
    assert.equal(envelope.version,compactHistory?3:2);
    assert.equal(envelope.state.receipts.length,session.revision);
    assert.deepEqual(inspection.receipts,envelope.state.receipts);
    assert.equal(record.sequence,session.revision+(checkpoint?1:0));
    return {digest,past:envelope.state.past.length,future:envelope.state.future.length};
  }
  if(previous)assert.deepEqual(await inspect(),previous.snapshot,'cold reload must reproduce the previous serialized history');

  async function apply(requestId,action,expectedRevision=session.revision){
    const request={workspaceId,requestId,action,expectedRevision};
    const plan=await api.prepareHistoryAction(session,request);
    const result=await api.commitHistoryAction(session,plan);
    const replayed=expectedRevision!==session.revision;
    assert.deepEqual(result.receipt,{requestId,committedRevision:expectedRevision+1,replayed});
    if(replayed)assert.equal(api.serializeWorkspaceSession(result.session),api.serializeWorkspaceSession(session));
    else assert.equal(result.session.revision,session.revision+1);
    session=result.session;
  }

  if(phase==='read')return previous;
  if(phase==='foreign'){
    const {state}=JSON.parse(api.serializeWorkspaceSession(session));
    assert.equal(state.past.at(-1).displacedFuture.length,edits);
    await assert.rejects(api.prepareHistoryAction(session,{workspaceId,requestId:'foreign',expectedRevision:session.revision,action:cancel}),
      /group is no longer current/);
    return previous;
  }
  if(phase==='write'){
    for(let n=1;n<=edits;n++){
      await apply('edit:'+n,rename(n));
      assert.deepEqual(session.workspace,expected(n));
      if(n===checkpointRequest.expectedRevision){
        const saved=await store.checkpoint(checkpointRequest);
        assert.equal(saved.replayed,false);
        checkpoint=saved.checkpoint;
        assert.equal(checkpoint.name,checkpointRequest.name);
        assert.equal(checkpoint.revision,n);
      }
      // Saving the checkpoint advances the file sequence but not the edit
      // revision. Check periodic generations, including an archived prefix.
      if([16,17,32,33,160,161].includes(n+1)){
        await restart(directory,'read',{checkpoint,snapshot:await inspect()});
        const {record,inspection}=await createNodeWorkspaceHistoryStore(directory).inspect();
        const envelope=JSON.parse(record.serialized);
        assert.equal(envelope.version,2);
        assert.equal(inspection.digest,createHash('sha256').update(record.serialized).digest('hex'));
        for(const [i,entry] of envelope.state.past.entries()){
          assert.deepEqual(entry.before,expected(i));
          assert.deepEqual(entry.after,expected(i+1));
        }
      }
    }
  }else if(phase==='undo'){
    await apply('edit:1',rename(1),0);
    await assert.rejects(api.prepareHistoryAction(session,{workspaceId,requestId:'edit:1',expectedRevision:0,action:rename(2)}),
      /reused with different content/);
    assert.deepEqual(await store.checkpoint(checkpointRequest),{checkpoint,revision:edits,replayed:true});
    for(let n=edits-1;n>=0;n--){
      await apply('undo:'+n,{kind:'undo'});
      assert.deepEqual(session.workspace,expected(n));
      assert.equal(session.canUndo,n>0);
      assert.equal(session.canRedo,true);
      if(compactHistory&&n===edits-63){
        // The last live entry anchors a packed prefix. Cancelling a new
        // group must recover the whole redo branch before the next refill.
        await apply('branch-typing',{...rename(n+1),groupId});
        assert.equal(session.canRedo,false);
        await apply('branch-cancel',cancel);
        assert.deepEqual(session.workspace,expected(n));
        assert.equal((await inspect()).future,edits-n);
        await apply('branch-redo',{kind:'redo'});
        assert.deepEqual(session.workspace,expected(n+1));
        await apply('branch-undo',{kind:'undo'});
      }
    }
  }else if(phase==='cancel'){
    // Keep this API's focus owner through a snapshot, including the
    // in-progress group's displaced redo branch.
    for(let n=1;n<=10;n++){
      const value={...initial.records[0],fields:{name:'暂存 '+n}};
      await apply('typing:'+n,{kind:'edit',groupId,operations:[{type:'record.upsert',expectedRevision:0,value}]});
      assert.equal(session.workspace.records[0].fields.name,value.fields.name);
      assert.equal(session.canRedo,false);
    }
    const snapshot=await inspect();
    assert.equal(snapshot.past,1);
    await restart(directory,'foreign',{checkpoint,snapshot});
    await apply('cancel',cancel);
    assert.deepEqual(session.workspace,initial);
    assert.equal(session.canUndo,false);
    assert.equal(session.canRedo,true);
    assert.equal((await inspect()).future,edits);
  }else if(phase==='redo'){
    for(let n=1;n<=edits;n++){
      await apply('redo:'+n,{kind:'redo'});
      assert.deepEqual(session.workspace,expected(n));
      assert.equal(session.canUndo,true);
      assert.equal(session.canRedo,n<edits);
    }
  }else if(phase==='restore'){
    assert.deepEqual(session.workspace,expected(edits));
    const saved=await store.readCheckpoint(workspaceId,checkpoint.id);
    assert.equal(saved.digest,checkpoint.digest);
    assert.deepEqual(saved.workspace,expected(checkpointRequest.expectedRevision));
    await apply('restore',restore(checkpoint));
    assert.deepEqual(session.workspace,saved.workspace);
  }else if(phase==='retry'){
    const revision=session.revision;
    // Let a second document publish while the first transition is waiting
    // on its authoritative checkpoint. Both halves of the first transition
    // must continue to use compatible representations of the same history.
    const publish=store.compareAndSwap;
    let interleaved=false;
    store.compareAndSwap=async input=>{
      const original=api.serializeWorkspaceSession(session);
      const checked=await verifyWorkspaceHistoryTransition(original,input.nextSerialized,input.request,async (...args)=>{
        if(!interleaved){
          interleaved=true;
          const peer=createWorkspaceHistoryApi(),workspaceId='other';
          const base=await peer.startWorkspaceSession(workspaceId,initial);
          const plan=await peer.prepareHistoryAction(base,{workspaceId,requestId:'peer',expectedRevision:0,action:rename(1)});
          assert.deepEqual((await peer.commitHistoryAction(base,plan)).session.workspace,expected(1));
        }
        return store.readCheckpoint(...args);
      },input.focusOwner);
      assert.deepEqual(checked.next.workspace,expected(edits));
      return publish(input);
    };
    await apply('undo-restore',{kind:'undo'});
    assert.equal(interleaved,true);
    store.compareAndSwap=publish;
    assert.deepEqual(session.workspace,expected(edits));
    await apply('restore',restore(checkpoint),revision-1);
    assert.deepEqual(session.workspace,expected(edits));
    await apply('redo-restore',{kind:'redo'});
    assert.deepEqual(session.workspace,expected(checkpointRequest.expectedRevision));
    // An exported envelope must still replay on its own. Importing it
    // cannot promote its receipts into evidence of a local commit.
    const exported=await inspectWorkspaceHistorySession(api.serializeWorkspaceSession(session),store.readCheckpoint);
    assert.deepEqual(exported.workspace,session.workspace);
    assert.deepEqual(exported.untrustedRequestIds,exported.receipts.map(receipt=>receipt.requestId));
  }else if(phase==='archive'||phase==='nested'){
    const nested=phase==='nested';
    if(nested){
      // Move the restore into redo, then keep that branch inside a new
      // group. It still requires authority after the group leaves the tail.
      await apply('displace-restore',{kind:'undo'});
      await apply('editing-instead',{...rename(edits+1),groupId});
      const saved=JSON.parse(api.serializeWorkspaceSession(session)).state.past.at(-1);
      assert.equal(saved.displacedFuture.length,71);
      assert.equal(saved.displacedFuture.at(-1).action.kind,'restore-checkpoint');
    }
    const n=nested?edits+1:checkpointRequest.expectedRevision;
    for(let i=1;i<=70;i++)await apply(phase+':after:'+i,rename(n+i));
    const publish=store.compareAndSwap;
    let checks=0;
    store.compareAndSwap=async input=>{
      const before=api.serializeWorkspaceSession(session);
      const validate=reader=>verifyWorkspaceHistoryTransition(before,input.nextSerialized,input.request,reader,input.focusOwner);
      await assert.rejects(validate(async()=>undefined),/checkpoint is missing/);
      await validate((...args)=>{checks++;return store.readCheckpoint(...args);});
      return publish(input);
    };
    await apply(phase+':check',{kind:'undo'});
    assert.equal(checks,2,'both the current and successor history must check their archived restore');
    store.compareAndSwap=publish;
    for(let i=69;i>0;i--)await apply(phase+':back:'+i,{kind:'undo'});
    assert.deepEqual(session.workspace,expected(n));
    await apply(phase+':undo',{kind:'undo'});
    assert.deepEqual(session.workspace,expected(edits));
    await apply(phase+':redo',{kind:'redo'});
    assert.deepEqual(session.workspace,expected(n));
  }else assert.fail('unknown phase '+phase);
  return {checkpoint,snapshot:await inspect()};
}

if(workerData?.historyDepth){
  parentPort.postMessage(await runPhase(workerData));
}else for(const compactHistory of [false,true])test((compactHistory?'compact ':'public ')+'deep disk history survives cold reloads, grouped cancellation, full undo/redo and checkpoint retries',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-history-depth-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=join(root,'history');
  let previous;
  for(const phase of ['write','undo','cancel','redo','restore','retry'])previous=await restart(directory,phase,previous,compactHistory);
  assert.equal(previous.snapshot.past,editCount(compactHistory)+1);
  assert.equal(previous.snapshot.future,0);
  if(compactHistory){
    const restored=await restart(directory,'archive',previous,compactHistory);
    assert.equal(restored.snapshot.past,editCount(compactHistory)+1);
    assert.equal(restored.snapshot.future,70);
    const nested=await restart(directory,'nested',restored,compactHistory);
    assert.equal(nested.snapshot.past,editCount(compactHistory)+1);
    assert.equal(nested.snapshot.future,70);
    await restart(directory,'read',nested,compactHistory);
  }
});

if(!workerData?.historyDepth)test('a public checkpoint preserves the editor preview and both clients can continue writing',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-history-mixed-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=join(root,'history');
  const compact=createNodeWorkspaceHistoryStore(directory,{compactHistory:true});
  const standard=createNodeWorkspaceHistoryStore(directory);
  const editor=createWorkspaceHistoryApi(compact),cli=createWorkspaceHistoryApi(standard);
  const prepare=(api,session,action)=>api.prepareHistoryAction(session,{
    workspaceId,requestId:'step:'+session.revision,expectedRevision:session.revision,action});
  const first=await editor.startWorkspaceSession(workspaceId,initial);
  const {session}=await editor.commitHistoryAction(first,await prepare(editor,first,rename(1)));
  const preview=await prepare(editor,session,rename(2));
  await standard.checkpoint({expectedRevision:1,requestId:'note',name:'校订前'});
  assert.equal((await compact.read(workspaceId)).serialized,editor.serializeWorkspaceSession(session));
  const second=await editor.commitHistoryAction(session,preview);
  assert.deepEqual(second.session.workspace,expected(2));
  const opened=await cli.loadWorkspaceSession(workspaceId);
  const third=await cli.commitHistoryAction(opened,await prepare(cli,opened,rename(3)));
  assert.deepEqual(third.session.workspace,expected(3));
  const relaunch=await editor.loadWorkspaceSession(workspaceId);
  const undone=await editor.commitHistoryAction(relaunch,await prepare(editor,relaunch,{kind:'undo'}));
  assert.deepEqual(undone.session.workspace,expected(2));
  const back=await cli.loadWorkspaceSession(workspaceId);
  const result=await cli.commitHistoryAction(back,await prepare(cli,back,{kind:'redo'}));
  assert.deepEqual(result.session.workspace,expected(3));
  assert.deepEqual((await compact.inspect()).record.checkpoints[0].workspace,expected(1));
});
