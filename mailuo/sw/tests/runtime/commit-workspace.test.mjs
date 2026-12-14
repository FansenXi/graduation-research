import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {committedWorkspace} from '../../tools/commit-workspace.mjs';
import {readCommitReply,commitHeaders} from '../../apps/web-react/src/commit-workspace.ts';

test('small HTTP commit replies restore the exact authority bytes, including undo and replay',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-delta-')),token=randomUUID();
  const server=await createProjectServer({root,token});
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/api/sessions';
  const bytes=await readFile(new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url));
  const auth={Authorization:'Bearer '+token};
  const base=await (await fetch(url,{method:'POST',body:bytes,headers:{...auth,'Content-Type':'application/octet-stream'}})).json();
  const request=async(path,body,snapshot)=>{
    const res=await fetch(url+'/'+base.sessionId+'/'+path,{method:body?'POST':'GET',
      headers:{...auth,...commitHeaders(snapshot),'X-Mailuo-Client':base.clientId},body:body&&JSON.stringify(body)});
    assert.equal(res.status,200);
    return res.json();
  };
  const view=base.workspace.views[0],layer=view.authoredDisplay.layers[0];
  const intent={expectedRevision:0,requestId:randomUUID(),intent:{viewId:view.id,action:{type:'visibility',id:layer.id,visible:!layer.visible}}};
  const reply=await request('commit-layer-visibility',intent,base);
  const snapshot=await request('snapshot');
  assert.ok(reply.workspaceDelta&&!reply.workspace);
  const before=structuredClone(base);
  const exact=await readCommitReply(reply,intent,base,assert.fail);
  assert.equal(JSON.stringify(exact.workspace),JSON.stringify(snapshot.workspace));
  assert.deepEqual(base,before);
  assert.ok(JSON.stringify(reply).length<JSON.stringify(snapshot).length/10);
  console.log('visibility response bytes',Buffer.byteLength(JSON.stringify(reply)),'full',Buffer.byteLength(JSON.stringify({...exact})));
  let recovered=0;
  for(const fail of [{version:42},{baseRevision:9},{sha256:'0'.repeat(64)},{changes:['same']},{changes:['array',[]]}]){
    const corrupted={...reply,workspaceDelta:{...reply.workspaceDelta,...fail}};
    const repaired=await readCommitReply(corrupted,intent,base,async()=>{recovered++;return request('snapshot');});
    assert.deepEqual(repaired.workspace,snapshot.workspace);
  }
  assert.equal(recovered,5);
  await assert.rejects(()=>readCommitReply(reply,{...intent,requestId:randomUUID()},base,assert.fail),/回执/);
  await assert.rejects(()=>readCommitReply(reply,intent,{...base,projectId:'different'},assert.fail),/回执/);
  await assert.rejects(()=>readCommitReply(reply,intent,undefined,assert.fail),/回执/);
  const replay=await request('commit-layer-visibility',intent,base);
  assert.equal(replay.receipt.replayed,true);
  assert.deepEqual(replay.workspace,snapshot.workspace);
  const undo={expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}};
  const undone=await request('commit',undo,snapshot);
  assert.ok(undone.workspaceDelta);
  assert.deepEqual((await readCommitReply(undone,undo,snapshot,assert.fail)).workspace,base.workspace);
  await assert.rejects(()=>readCommitReply({...reply,workspaceDelta:null},intent,base,()=>request('snapshot')),/版本/);
  const full=await request('commit',{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.equal(full.workspaceDelta,undefined);
  assert.deepEqual(full.workspace,snapshot.workspace);
  assert.deepEqual(await readCommitReply(full,{},undefined,assert.fail),full);
});
test('an inefficient delta uses a detached full result',()=>{
  const session={workspaceId:'test',revision:1,workspace:{small:1}};
  const result=committedWorkspace({...session,revision:0,workspace:{small:0}},{session,receipt:{committedRevision:1,replayed:false}},'delta-v1');
  assert.deepEqual(result,{workspace:{small:1}});
  assert.notEqual(result.workspace,session.workspace);
});
