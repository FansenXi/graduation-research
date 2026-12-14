import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalProjectAuthority,ProjectOutcomeUnknown} from '../../tools/local-project-authority.mjs';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {encodeProject,decodeProject} from '../../dist/project-files/src/project-codec.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/workspace-history.js';
import {applyJsonDelta} from '../../tools/history-json-delta.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const field=(value,id='person:a')=>({kind:'record',id,typeId:'fixture.person',field:'name',op:'set',value});
async function fixture(){
  const input=JSON.parse(await fs.readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  input.formatVersion='0.5.2';input.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(input);
  workspace.extension=JSON.parse('{"__proto__":{"keep":"未知扩展"},"rows":[2,1]}');
  workspace.relations[0].opaque={origin:'需要保留'};
  const raw=Buffer.from(JSON.stringify(workspace)),attachment=Buffer.from([0,1,255,42]);
  const resource=(kind,path,bytes)=>({kind,path,size:bytes.length,sha256:hash(bytes)});
  const manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'字段项目',resources:[resource('workspace','workspace.json',raw),resource('attachment','attachments/a.bin',attachment)]};
  return {workspace,attachment,bytes:await encodeProject({manifest,resources:new Map([['workspace.json',raw],['attachments/a.bin',attachment]])})};
}
async function temporary(t){const root=await fs.mkdtemp(join(tmpdir(),'mailuo-direct-field-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
const direct=(revision,intent,requestId=randomUUID())=>({expectedRevision:revision,requestId,intent,direct:true});

test('direct and two-step field submissions share receipts, focus groups and undo boundaries',async t=>{
  const root=await temporary(t),sample=await fixture(),authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes);
  assert.deepEqual(opened.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
  const id=opened.sessionId,client=opened.clientId,groupId=randomUUID(),intent={groupId,edits:[field('名称一')]};
  const req=direct(0,intent),preview=await authority.previewFieldIntent(id,client,req);
  const applied=await authority.commitFieldIntent(id,client,req);
  assert.equal(applied.activeEditGroupId,groupId);
  assert.ok(!Object.hasOwn(await authority.snapshot(id,client),'activeEditGroupId'));
  assert.equal(applied.receipt.replayed,false);assert.deepEqual(applied.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
  assert.equal(applied.workspace.records.find(x=>x.id==='person:a').fields.name,'名称一');
  assert.deepEqual(applied.workspace.relations,sample.workspace.relations);
  assert.deepEqual(applied.workspace.extension,sample.workspace.extension);
  const legacy={expectedRevision:0,requestId:req.requestId,intent:preview.intent,previewId:preview.previewId};
  assert.equal((await authority.commitFieldIntent(id,client,legacy)).receipt.replayed,true);
  assert.equal((await authority.commitFieldIntent(id,client,req)).receipt.replayed,true);
  await assert.rejects(()=>authority.commitFieldIntent(id,client,{...req,intent:{...intent,edits:[field('改写重试')]}}),/reused/);
  await assert.rejects(()=>authority.commitFieldIntent(id,client,{...req,previewId:preview.previewId}),/不能同时指定预览/);
  for(const flag of [undefined,false,'true']){
    const invalid={expectedRevision:0,requestId:req.requestId,intent,...(flag===undefined?{}:{direct:flag})};
    await assert.rejects(()=>authority.commitFieldIntent(id,client,invalid),/预览已失效/);
  }
  const changed=await authority.commitFieldIntent(id,client,direct(1,{groupId,edits:[field('名称二')]}));
  assert.equal(changed.activeEditGroupId,groupId);
  assert.equal(changed.workspace.records.find(x=>x.id==='person:a').fields.name,'名称二');
  await assert.rejects(()=>authority.commitFieldIntent(id,client,direct(2,{groupId,edits:[field('另一个目标','person:b')]})),/焦点目标/);
  assert.deepEqual((await authority.snapshot(id,client)).workspace,changed.workspace);
  const cancel={expectedRevision:2,requestId:randomUUID(),action:{kind:'edit',groupId,cancelGroup:true,operations:[]}};
  const cancelled=await authority.commit(id,client,cancel);assert.deepEqual(cancelled.workspace,sample.workspace);
  assert.ok(!Object.hasOwn(cancelled,'activeEditGroupId'));
  assert.equal((await authority.commit(id,client,cancel)).receipt.replayed,true);

  const relation={groupId:randomUUID(),edits:[{kind:'relation',id:'relation:letter',typeId:'fixture.correspondence',field:'alias',op:'set',value:'重新命名'}]};
  const nextReq={expectedRevision:3,requestId:randomUUID(),intent:relation},nextPreview=await authority.previewFieldIntent(id,client,nextReq);
  const two=await authority.commitFieldIntent(id,client,{...nextReq,previewId:nextPreview.previewId});
  assert.equal(two.activeEditGroupId,relation.groupId);
  assert.equal((await authority.commitFieldIntent(id,client,{...nextReq,direct:true})).receipt.replayed,true);
  assert.deepEqual(two.workspace.relations[0].roles,sample.workspace.relations[0].roles);
  assert.deepEqual(two.workspace.relations[0].opaque,sample.workspace.relations[0].opaque);
  const undone=await authority.commit(id,client,{expectedRevision:4,requestId:randomUUID(),action:{kind:'undo'}});
  assert.ok(!Object.hasOwn(undone,'activeEditGroupId'));
  assert.deepEqual(undone.workspace,sample.workspace);
  const redone=await authority.commit(id,client,{expectedRevision:5,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redone.workspace,two.workspace);
  const source={groupId:randomUUID(),edits:[{kind:'source',id:'source:letter',field:'title',op:'set',value:'更新后的来源'}]};
  const sourceEdit=await authority.commitFieldIntent(id,client,direct(6,source));
  assert.equal(sourceEdit.workspace.sources[0].title,'更新后的来源');
  const sourceUndo=await authority.commit(id,client,{expectedRevision:7,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(sourceUndo.workspace,two.workspace);
  const sourceRedo=await authority.commit(id,client,{expectedRevision:8,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(sourceRedo.workspace,sourceEdit.workspace);
  const exported=await decodeProject((await authority.export(id,client,9)).bytes);
  assert.deepEqual(Buffer.from(exported.resources.get('attachments/a.bin')),sample.attachment);
  assert.deepEqual(exported.workspace,sourceRedo.workspace);
});

test('a confirmed group cannot cancel another writer or authorize a stale edit',async t=>{
  const root=await temporary(t),sample=await fixture(),authority=new LocalProjectAuthority(root);
  const {sessionId,clientId}=await authority.open(sample.bytes),peer=await authority.connect(sessionId);
  const groupId=randomUUID(),record=structuredClone(sample.workspace.records.find(r=>r.id==='person:a'));
  record.fields.name='修改甲';
  const request={expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',groupId,
    operations:[{type:'record.upsert',value:record}]}};
  const first=await authority.commit(sessionId,clientId,request);
  assert.equal(first.activeEditGroupId,groupId);
  assert.ok(!Object.hasOwn(await authority.commit(sessionId,clientId,request),'activeEditGroupId'));
  assert.ok(!Object.hasOwn(await authority.snapshot(sessionId,peer.clientId),'activeEditGroupId'));
  const cancel=revision=>({expectedRevision:revision,requestId:randomUUID(),
    action:{kind:'edit',groupId,cancelGroup:true,operations:[]}});
  await assert.rejects(()=>authority.commit(sessionId,peer.clientId,cancel(1)),/no longer current/);
  const second=await authority.commitFieldIntent(sessionId,peer.clientId,direct(1,{groupId:randomUUID(),edits:[field('修改乙')]}));
  await assert.rejects(()=>authority.commit(sessionId,clientId,cancel(1)),/revision|修订|变化|失效/);
  await assert.rejects(()=>authority.commit(sessionId,clientId,cancel(2)),/no longer current/);
  assert.deepEqual((await authority.snapshot(sessionId,clientId)).workspace,second.workspace);
});

test('competing authorities preserve one winner and identical direct requests replay',async t=>{
  const root=await temporary(t),sample=await fixture(),left=new LocalProjectAuthority(root),opened=await left.open(sample.bytes);
  const right=new LocalProjectAuthority(root),peer=await right.connect(opened.sessionId),id=opened.sessionId;
  const a=direct(0,{groupId:randomUUID(),edits:[field('甲方')]}),b=direct(0,{groupId:randomUUID(),edits:[field('乙方')]});
  const race=await Promise.allSettled([left.commitFieldIntent(id,opened.clientId,a),right.commitFieldIntent(id,peer.clientId,b)]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.match(race.find(x=>x.status==='rejected').reason.message,/stale|变化|失效/);
  const winner=race.find(x=>x.status==='fulfilled').value,snapshot=await left.snapshot(id,opened.clientId);
  assert.deepEqual(snapshot.workspace,winner.workspace);assert.equal(snapshot.revision,1);
  const same=direct(1,{groupId:randomUUID(),edits:[field('共同请求')]});
  const both=await Promise.all([left.commitFieldIntent(id,opened.clientId,same),right.commitFieldIntent(id,peer.clientId,same)]);
  assert.deepEqual(both.map(x=>x.receipt.replayed).sort(),[false,true]);
  assert.deepEqual(both[0].workspace,both[1].workspace);assert.equal((await left.snapshot(id,opened.clientId)).revision,2);
  await assert.rejects(()=>right.commitFieldIntent(id,peer.clientId,direct(1,{groupId:randomUUID(),edits:[field('过期')]})),/变化|失效/);
});

test('a separate process publishes one direct edit and its receipt replays in the original process',async t=>{
  const root=await temporary(t),sample=await fixture(),authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes);
  const req=direct(0,{groupId:randomUUID(),edits:[field('另一进程')]});
  const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
  const script=`
    import {LocalProjectAuthority} from ${JSON.stringify(new URL('../../tools/local-project-authority.mjs',import.meta.url).href)};
    const [root,id,raw]=process.argv.slice(1),authority=new LocalProjectAuthority(root),client=await authority.connect(id);
    const result=await authority.commitFieldIntent(id,client.clientId,JSON.parse(raw));
    console.log(JSON.stringify({receipt:result.receipt,revision:result.revision}));
  `;
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',script,root,opened.sessionId,JSON.stringify(req)]);
  const published=JSON.parse(stdout);assert.equal(published.revision,1);assert.equal(published.receipt.replayed,false);
  const replay=await authority.commitFieldIntent(opened.sessionId,opened.clientId,req);
  assert.equal(replay.receipt.replayed,true);assert.equal(replay.workspace.records[0].fields.name,'另一进程');
  await assert.rejects(()=>authority.commitFieldIntent(opened.sessionId,opened.clientId,direct(0,{groupId:randomUUID(),edits:[field('过期')]})),/变化|失效/);
  await assert.rejects(()=>authority.commitFieldIntent(opened.sessionId,opened.clientId,{...req,intent:{...req.intent,edits:[field('伪造')]}}),/reused/);
  assert.equal((await authority.snapshot(opened.sessionId,opened.clientId)).revision,1);
});

for(const warm of [false,true])test(`a replacement at the same revision is rechecked before publication (warm=${warm})`,async t=>{
  const root=await temporary(t),sample=await fixture(),authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes);
  const replacement=structuredClone(sample.workspace);replacement.extension={external:'另一份基线'};
  const api=createWorkspaceHistoryApi(),other=await api.startWorkspaceSession(opened.projectId,replacement);
  const path=join(root,opened.sessionId,'history','0000000000000000.json'),record=JSON.parse(await fs.readFile(path,'utf8'));
  record.serialized=api.serializeWorkspaceSession(other);
  // A cold plan first reads the session. A warm plan uses the private
  // candidate. In both cases replace the file at the final CAS read.
  if(!warm)await authority.create('另一项目');
  const publicationRead=warm?1:2;
  const originalRead=fs.readFile;let checks=0;
  fs.readFile=async (...args)=>{
    if(String(args[0])===path&&++checks===publicationRead)await fs.writeFile(path,JSON.stringify(record)+'\n');
    return originalRead(...args);
  };
  syncBuiltinESMExports();
  t.after(()=>{fs.readFile=originalRead;syncBuiltinESMExports();});
  const req=direct(0,{groupId:randomUUID(),edits:[field('不应写入')]});
  await assert.rejects(()=>authority.commitFieldIntent(opened.sessionId,opened.clientId,req),/操作预览已失效，请重新预览/);
  assert.ok(checks>=publicationRead);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,replacement);
  assert.deepEqual(await fs.readdir(join(root,opened.sessionId,'history')),['0000000000000000.json']);
});

test('direct field submissions keep unverified-resource projects read-only',async t=>{
  const root=await temporary(t),sample=await fixture(),project=await decodeProject(sample.bytes);
  const bytes=Buffer.from('{"opaque":true}'),path='snapshots/unverified.json';
  project.manifest.resources.push({kind:'snapshot',path,size:bytes.length,sha256:hash(bytes),required:false});
  project.resources.set(path,bytes);
  const archive=await encodeProject(project,{verifySnapshot:async()=>{}}),authority=new LocalProjectAuthority(root);
  const opened=await authority.open(archive);assert.equal(opened.readOnly,true);
  const req=direct(0,{groupId:randomUUID(),edits:[field('只读')]});
  await assert.rejects(()=>authority.commitFieldIntent(opened.sessionId,opened.clientId,req),/只读/);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,opened.workspace);
});

test('real HTTP capability, delta replies, replay and legacy preview checks',async t=>{
  const root=await temporary(t),sample=await fixture(),token=randomUUID(),server=await createProjectServer({root,token});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}/api/sessions`;
  assert.equal((await fetch(base)).status,401);
  const auth={authorization:`Bearer ${token}`};
  const response=await fetch(base,{method:'POST',headers:{...auth,'content-type':'application/octet-stream'},body:sample.bytes});assert.equal(response.status,200);
  const opened=await response.json();assert.deepEqual(opened.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
  const endpoint=`${base}/${opened.sessionId}`,headers={...auth,'content-type':'application/json','x-mailuo-client':opened.clientId};
  async function post(path,input,options={}){const r=await fetch(`${endpoint}/${path}`,{method:'POST',headers:{...headers,...options},body:JSON.stringify(input)});return {status:r.status,body:await r.json()};}
  const req=direct(0,{groupId:randomUUID(),edits:[field('一次提交')]});
  const published=await post('commit-field-intent',req,{'x-mailuo-workspace':'delta-v1'});
  assert.equal(published.body.activeEditGroupId,req.intent.groupId);
  assert.equal(published.status,200);assert.ok(published.body.workspaceDelta);assert.deepEqual(published.body.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
  const delta=published.body.workspaceDelta,workspace=applyJsonDelta(opened.workspace,delta.changes);
  assert.equal(delta.baseRevision,0);assert.equal(hash(JSON.stringify(workspace)),delta.sha256);
  const snapshotResponse=await fetch(`${endpoint}/snapshot`,{headers}),snapshot=await snapshotResponse.json();
  assert.equal(snapshotResponse.status,200);assert.deepEqual(snapshot.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});assert.deepEqual(snapshot.workspace,workspace);
  const replay=await post('commit-field-intent',req);assert.equal(replay.status,200);assert.equal(replay.body.receipt.replayed,true);
  assert.ok(!Object.hasOwn(replay.body,'activeEditGroupId'));
  assert.deepEqual(replay.body.workspace,workspace);assert.deepEqual(replay.body.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
  const legacyMissing=await post('commit-field-intent',{expectedRevision:0,requestId:req.requestId,intent:req.intent});
  assert.equal(legacyMissing.status,400);assert.match(legacyMissing.body.error,/预览已失效/);
  const stale=await post('commit-field-intent',direct(0,{groupId:randomUUID(),edits:[field('过期')]}));
  assert.equal(stale.status,400);assert.match(stale.body.error,/失效|变化/);
  const invalid=await post('commit-field-intent',direct(1,{groupId:randomUUID(),edits:[field(123)]}));
  assert.equal(invalid.status,400);
  assert.deepEqual((await (await fetch(`${endpoint}/snapshot`,{headers})).json()).workspace,workspace);

  // The link has completed but the first proof read fails. The HTTP client
  // must retain the exact request and reconcile it instead of issuing an edit
  // with a new identity.
  const originalLink=fs.link,originalRead=fs.readFile;let inject=true,failProof=false;
  fs.link=async (...args)=>{const value=await originalLink(...args);if(inject){inject=false;failProof=true;throw Error('simulated response loss');}return value;};
  fs.readFile=async (...args)=>{if(failProof&&String(args[0]).includes('/history/')){failProof=false;throw Object.assign(Error('simulated proof read failure'),{code:'EIO'});}return originalRead(...args);};
  syncBuiltinESMExports();
  try{
    const lost=direct(1,{groupId:randomUUID(),edits:[field('恢复请求')]});
    const uncertain=await post('commit-field-intent',lost);
    assert.equal(uncertain.status,503);assert.equal(uncertain.body.code,'result-unknown');
    const confirmed=await post('commit-field-intent',lost);
    assert.equal(confirmed.status,200);assert.equal(confirmed.body.receipt.replayed,true);
    assert.equal(confirmed.body.receipt.committedRevision,2);
    assert.equal(confirmed.body.workspace.records.find(x=>x.id==='person:a').fields.name,'恢复请求');
    assert.deepEqual(confirmed.body.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});
  }finally{fs.link=originalLink;fs.readFile=originalRead;syncBuiltinESMExports();}
});

test('unknown outcomes for apply and cancel reconcile their original receipts after reload',async t=>{
  const root=await temporary(t),sample=await fixture(),authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes),id=opened.sessionId,client=opened.clientId;
  const originalLink=fs.link,originalRead=fs.readFile;let inject=false,failProof=false;
  fs.link=async (...args)=>{const value=await originalLink(...args);if(inject){inject=false;failProof=true;throw Error('simulated loss after publication');}return value;};
  fs.readFile=async (...args)=>{if(failProof&&String(args[0]).includes('/history/')){failProof=false;throw Object.assign(Error('simulated proof read failure'),{code:'EIO'});}return originalRead(...args);};
  syncBuiltinESMExports();
  t.after(()=>{fs.link=originalLink;fs.readFile=originalRead;syncBuiltinESMExports();});
  const groupId=randomUUID(),req=direct(0,{groupId,edits:[field('待核对')]});
  inject=true;await assert.rejects(()=>authority.commitFieldIntent(id,client,req),ProjectOutcomeUnknown);
  const replay=await authority.commitFieldIntent(id,client,req);assert.equal(replay.receipt.replayed,true);assert.equal(replay.workspace.records[0].fields.name,'待核对');
  const cancel={expectedRevision:1,requestId:randomUUID(),action:{kind:'edit',groupId,cancelGroup:true,operations:[]}};
  inject=true;await assert.rejects(()=>authority.commit(id,client,cancel),ProjectOutcomeUnknown);
  const restarted=new LocalProjectAuthority(root),reopened=await restarted.connect(id);
  assert.deepEqual(reopened.capabilities,{directFieldIntent:true,directCanvasNode:true,directRecordCreation:true,directCanvasLink:true,directPositionOffset:true,directPositionOffsetFreeze:true});assert.deepEqual(reopened.workspace,sample.workspace);
  const reconciled=await restarted.commit(id,reopened.clientId,cancel);assert.equal(reconciled.receipt.replayed,true);
  assert.deepEqual(reconciled.workspace,sample.workspace);
  const replayApply=await restarted.commitFieldIntent(id,reopened.clientId,req);assert.equal(replayApply.receipt.replayed,true);
  assert.equal(replayApply.receipt.committedRevision,1);assert.deepEqual(replayApply.workspace,sample.workspace);
});
