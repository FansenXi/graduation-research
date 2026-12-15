import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalProjectAuthority,httpWorkspaceReply} from '../../tools/local-project-authority.mjs';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {committedWorkspace} from '../../tools/commit-workspace.mjs';

test('HTTP-only workspace sharing checks nested data and leaves direct replies detached',()=>{
  const workspace=Object.freeze({rows:[{text:'mutable'}]});
  const result={session:{workspaceId:'w',revision:1,workspace},receipt:{committedRevision:1,replayed:false}};
  const base={workspaceId:'w',revision:0,workspace:{rows:[]}};
  const guarded=committedWorkspace(base,result,httpWorkspaceReply);
  guarded.workspace.rows[0].text='changed';
  assert.equal(workspace.rows[0].text,'mutable');
  const frozen=Object.freeze({rows:Object.freeze([Object.freeze({text:'frozen'})])});
  const direct=committedWorkspace(base,{...result,session:{...result.session,workspace:frozen}});
  direct.workspace.rows[0].text='detached';
  assert.equal(frozen.rows[0].text,'frozen');
});

test('HTTP replies and retries preserve peer state, while direct authority callers can edit their copy',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-http-detached-'));
  const token=randomUUID(),server=await createProjectServer({root,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}/api/sessions`;
  const auth={authorization:`Bearer ${token}`,'content-type':'application/json'};
  const open=await (await fetch(base,{method:'POST',headers:auth,body:JSON.stringify({name:'测试项目'})})).json();
  const headers={...auth,'x-mailuo-client':open.clientId};
  async function request(path,input,more={}){
    const response=await fetch(`${base}/${open.sessionId}/${path}`,{method:input?'POST':'GET',headers:{...headers,...more},body:input&&JSON.stringify(input)});
    assert.equal(response.status,200);return response.json();
  }
  const peer=await (await fetch(`${base}/${open.sessionId}/clients`,{method:'POST',headers:auth,body:'{}'})).json();
  const requestId=randomUUID(),intent={viewId:'default',input:{target:{kind:'initial'},position:{x:12,y:34},name:'主题'}};
  const preview=await request('preview-canvas-node',{expectedRevision:0,requestId,intent});
  const input={expectedRevision:0,requestId,previewId:preview.previewId,intent:preview.intent};
  const first=await request('commit-canvas-node',input);
  assert.equal(first.workspace.records[0].fields.name,'主题');
  first.workspace.records[0].fields.name='客户端本地修改';
  const peerState=await request('snapshot',undefined,{'x-mailuo-client':peer.clientId});
  assert.equal(peerState.workspace.records[0].fields.name,'主题');
  const replay=await request('commit-canvas-node',input);
  assert.equal(replay.receipt.replayed,true);
  assert.deepEqual(replay.workspace,peerState.workspace);
  const undone=await request('commit',{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,open.workspace);
  const redone=await request('commit',{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redone.workspace,peerState.workspace);

  const local=new LocalProjectAuthority(join(root,'direct'));
  const direct=await local.create('直接调用'),localId=randomUUID();
  const localIntent={viewId:'default',input:{target:{kind:'initial'},position:{x:2,y:3},name:'独立副本'}};
  const plan=await local.previewCanvasNode(direct.sessionId,direct.clientId,{expectedRevision:0,requestId:localId,intent:localIntent});
  const saved=await local.commitCanvasNode(direct.sessionId,direct.clientId,{expectedRevision:0,requestId:localId,previewId:plan.previewId,intent:plan.intent});
  saved.workspace.records[0].fields.name='可修改';
  assert.equal((await local.snapshot(direct.sessionId,direct.clientId)).workspace.records[0].fields.name,'独立副本');
});
