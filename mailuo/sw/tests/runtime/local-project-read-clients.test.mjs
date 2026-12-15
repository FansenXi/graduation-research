import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {encodeProject} from '../../dist/project-files/src/project-codec.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

async function projectBytes(){
  const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  input.formatVersion='0.5.2';input.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(input),raw=Buffer.from(JSON.stringify(workspace));
  const manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'客户端生命周期',resources:[
    {kind:'workspace',path:'workspace.json',size:raw.length,sha256:createHash('sha256').update(raw).digest('hex')},
  ]};
  return encodeProject({manifest,resources:new Map([['workspace.json',raw]])});
}

test('readers retain independent edit focus, previews, receipts and undo across reconnects',async t=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-read-clients-'));
  const token='0123456789abcdef0123456789abcdef',server=await createProjectServer({root,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}/api/sessions`,auth={authorization:`Bearer ${token}`};
  const response=await fetch(base,{method:'POST',headers:{...auth,'content-type':'application/octet-stream'},body:await projectBytes()});
  assert.equal(response.status,200);const opened=await response.json(),endpoint=`${base}/${opened.sessionId}`;
  async function call(path,clientId,body){
    const headers={...auth,...(clientId?{'x-mailuo-client':clientId}:{}),...(body===undefined?{}:{'content-type':'application/json'})};
    const reply=await fetch(`${endpoint}/${path}`,body===undefined?{headers}:{method:'POST',headers,body:JSON.stringify(body)});
    return {status:reply.status,value:await reply.json()};
  }
  async function ok(path,clientId,body){const result=await call(path,clientId,body);assert.equal(result.status,200,JSON.stringify(result.value));return result.value;}
  const peers=await Promise.all(Array.from({length:5},()=>ok('clients',undefined,{})));
  assert.equal(new Set([opened.clientId,...peers.map(peer=>peer.clientId)]).size,6);
  const [a,b,c]=[opened.clientId,peers[0].clientId,peers[1].clientId];
  await Promise.all(peers.map(async peer=>{
    assert.deepEqual((await ok('snapshot',peer.clientId)).workspace,opened.workspace);
    assert.deepEqual(await ok('revision',peer.clientId),{revision:0});
    assert.equal((await ok('layer-targets',peer.clientId)).revision,0);
  }));
  const invalid=await call('snapshot',randomUUID());assert.equal(invalid.status,400);assert.match(invalid.value.error,/客户端不存在/);

  const groupId=randomUUID(),field=value=>({kind:'record',id:'person:a',typeId:'fixture.person',field:'name',op:'set',value});
  const intent=value=>({groupId,edits:[field(value)]});
  const request={expectedRevision:0,requestId:randomUUID(),intent:intent('第一次')};
  const preview=await ok('preview-field-intent',a,request);
  const pending={...request,intent:preview.intent,previewId:preview.previewId};
  const noChange={expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'view.edit',viewId:opened.workspace.views[0].id,operations:[{type:'position.remove',id:'absent-position'}]},
  ]}};
  assert.equal((await ok('commit',c,noChange)).status,'unchanged');
  const first=await ok('commit-field-intent',a,pending);
  assert.equal(first.workspace.records.find(record=>record.id==='person:a').fields.name,'第一次');
  assert.equal((await ok('snapshot',a)).revision,1);
  const secondRequest={expectedRevision:1,requestId:randomUUID(),intent:intent('第二次'),direct:true};
  const second=await ok('commit-field-intent',a,secondRequest);
  assert.equal(second.revision,2);
  assert.equal((await ok('snapshot',b)).revision,2);
  const third=await ok('commit-field-intent',b,{expectedRevision:2,requestId:randomUUID(),intent:intent('另一客户端'),direct:true});
  assert.equal(third.revision,3);
  const replayNoChange=await ok('commit',b,noChange);
  assert.equal(replayNoChange.status,'unchanged');assert.equal(replayNoChange.evaluatedRevision,0);assert.equal(replayNoChange.revision,3);
  const conflict=await call('commit',b,{...noChange,action:{kind:'undo'}});
  assert.equal(conflict.status,400);assert.match(conflict.value.error,/reused/);
  const undo=revision=>({expectedRevision:revision,requestId:randomUUID(),action:{kind:'undo'}});
  const undoPeer=await ok('commit',b,undo(3));assert.deepEqual(undoPeer.workspace,second.workspace);
  const undoGroup=await ok('commit',a,undo(4));assert.deepEqual(undoGroup.workspace,opened.workspace);
  const replay=await ok('commit-field-intent',c,pending);
  assert.equal(replay.receipt.replayed,true);assert.equal(replay.revision,5);assert.deepEqual(replay.workspace,opened.workspace);
  const reused=await call('commit-field-intent',a,{...pending,intent:intent('伪造')});
  assert.equal(reused.status,400);assert.match(reused.value.error,/reused/);

  const restarted=new LocalProjectAuthority(root),reconnected=await restarted.connect(opened.sessionId);
  const durable=await restarted.commitFieldIntent(opened.sessionId,reconnected.clientId,pending);
  assert.equal(durable.receipt.replayed,true);assert.equal(durable.revision,5);
  const redone=await restarted.commit(opened.sessionId,reconnected.clientId,{expectedRevision:5,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redone.workspace,second.workspace);
});
