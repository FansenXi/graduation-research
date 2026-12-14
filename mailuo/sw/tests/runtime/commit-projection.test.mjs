import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../../',import.meta.url));
const bundle=await build({stdin:{resolveDir:root,loader:'ts',contents:`
  export {parseWorkspace,materializeWorkspace} from './apps/web-react/src/workspace.ts';
  export {readCommitReply,CommitWorkspaceText,confirmsEditGroup} from './apps/web-react/src/commit-workspace.ts';
  export {diffJson} from './packages/workspace-commands/src/history-json-delta.ts';
`},bundle:true,platform:'node',format:'esm',write:false});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const input=JSON.parse(await readFile(new URL('../fixtures/context-restore-refresh-v3.json',import.meta.url),'utf8'));
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const baseFor=workspace=>({projectId:workspace.id,revision:7,workspace,canUndo:true,canRedo:false,readOnly:false});
const request={requestId:'request',expectedRevision:7};
const delta=(base,next)=>({projectId:base.projectId,revision:8,status:'committed',
  receipt:{requestId:'request',committedRevision:8,replayed:false},
  workspaceDelta:{version:1,baseRevision:7,changes:api.diffJson(base.workspace,next),sha256:digest(next)}});

test('a focus confirmation belongs only to its original receipt, snapshot, revision and group',async()=>{
  const base=baseFor(input),next=structuredClone(input);
  next.records[0].fields.name='名称甲';
  const groupId='focus',intent={...request,intent:{groupId}};
  const proposed={...base,...delta(base,next),activeEditGroupId:groupId};
  delete proposed.workspace;
  const full={...proposed,workspace:next};delete full.workspaceDelta;
  const read=(reply,req=intent,from=base)=>api.readCommitReply(reply,req,from,()=>assert.fail('unexpected read repair'));
  for(const [reply,req] of [[proposed,intent],[full,{...request,action:{kind:'edit',groupId}}]]){
    const result=await read(structuredClone(reply),req);
    assert.ok(api.confirmsEditGroup(result,groupId));
    assert.ok(!api.confirmsEditGroup(result,'other'));
    assert.ok(!api.confirmsEditGroup(structuredClone(result),groupId));
    result.revision++;
    assert.ok(!api.confirmsEditGroup(result,groupId));
  }
  const receipt=full.receipt;
  for(const override of [{activeEditGroupId:undefined},{readOnly:true},{canRedo:true},{canUndo:false},
      {projectId:'elsewhere'},{status:'unchanged'},{revision:9},{receipt:undefined},
      {receipt:{...receipt,replayed:true}},{receipt:{...receipt,requestId:'other'}},{receipt:{...receipt,committedRevision:7}}]){
    const result=await read({...full,...override});
    assert.ok(!api.confirmsEditGroup(result,groupId));
  }
  for(const req of [request,{...request,intent:{groupId:'other'}},{...intent,expectedRevision:9},
      {...request,action:{kind:'edit',groupId,cancelGroup:true}},{...request,action:{kind:'undo',groupId}}]){
    assert.ok(!api.confirmsEditGroup(await read({...full},req),groupId));
  }
  const repaired=await api.readCommitReply({...proposed,workspaceDelta:{...proposed.workspaceDelta,sha256:'0'.repeat(64)}},
    intent,base,async()=>({...full}));
  assert.ok(!api.confirmsEditGroup(repaired,groupId));
  const recovered=await api.readCommitReply({...full},intent,undefined,()=>assert.fail());
  assert.ok(!api.confirmsEditGroup(recovered,groupId));
});

test('verified incremental and repaired full replies publish independent validated workspaces',async()=>{
  const original=structuredClone(input),base=baseFor(original),next=structuredClone(original);
  next.views[0].authoredDisplay.layers[0].visible=false;
  next.contexts[0].context.label='修订后的专题';
  for(const repair of [false,true]){
    const reply=delta(base,next),capture=new api.CommitWorkspaceText();
    if(repair)reply.workspaceDelta.sha256='0'.repeat(64);
    let refreshed=0;
    const result=await api.readCommitReply(reply,request,base,async()=>{refreshed++;return {...base,revision:8,workspace:structuredClone(next)};},capture);
    assert.equal(refreshed,repair?1:0);
    const workspace=await api.parseWorkspace(capture.take(result));
    assert.deepEqual(await api.materializeWorkspace(workspace),next);
    assert.equal(workspace.contexts[0].context.label,'修订后的专题');
    assert.equal(workspace.view.authoredDisplay.layers[0].visible,false);
    workspace.editor.snapshot.records.get('p1').fields.name='临时输入';
    workspace.contexts[0].context.label='专题草稿';
    assert.deepEqual(await api.materializeWorkspace(workspace),next);
    assert.deepEqual(base.workspace,input);
  }
});

test('a matching digest does not bypass graph, source, context or exchange validation',async()=>{
  for(const [change,pattern] of [
    [raw=>raw.relations[0].roles.writer=['missing'],/dangling ref/],
    [raw=>{raw.schema.recordTypes.find(type=>type.id==='person').fields.push({id:'proof',dataType:'source-reference'});
      raw.records[0].fields.proof='missing';},/missing/],
    [raw=>raw.contexts[0].context.focusRecordIds=['missing'],/missing record/],
    [raw=>raw.exchange.origin={kind:'workspace',name:'original.json',size:1,sha256:'0'.repeat(64),base64:'YQ=='},/checksum mismatch/],
  ]){
    const base=baseFor(structuredClone(input)),next=structuredClone(base.workspace);change(next);
    const capture=new api.CommitWorkspaceText();
    const result=await api.readCommitReply(delta(base,next),request,base,assert.fail,capture);
    await assert.rejects(api.parseWorkspace(capture.take(result)),pattern);
    assert.deepEqual(base.workspace,input);
  }
});
