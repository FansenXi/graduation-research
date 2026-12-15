import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../../',import.meta.url));
const bundle=await build({stdin:{resolveDir:root,loader:'ts',contents:`
  export {readPanelData} from './apps/web-react/src/editor-panel-data.ts';
  export {parseWorkspace,materializeWorkspace,createProjectWorkspaceReader,readExchange,selectWorkspaceView} from './apps/web-react/src/workspace.ts';
  export {readCommitReply,CommitWorkspaceText,confirmsEditGroup,snapshotSha256} from './apps/web-react/src/commit-workspace.ts';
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

test('a service reader detaches mutable inputs and publishes independent maps over fixed, verified rows',async()=>{
  const source=structuredClone(input),connection={...baseFor(source),capabilities:{directCanvasNode:true}};
  const reader=api.createProjectWorkspaceReader(),opened=await reader.open(connection);
  const {snapshot:base,workspace:initial}=opened;
  source.records[0].fields.name='changed by caller';
  connection.capabilities.directCanvasNode=false;
  assert.equal(base.capabilities.directCanvasNode,true);
  assert.deepEqual(base.workspace,input);
  assert.deepEqual(initial.exchangeState.raw,input);
  const original=api.readPanelData(initial.editor);
  const next=structuredClone(input);
  next.records[0].fields.name='校时';
  next.records[0].extension={letter:['独立副本']};
  const payload=delta(base,next),body=new api.CommitWorkspaceText('projection');
  const reply=await api.readCommitReply(payload,request,base,assert.fail,body);
  payload.workspaceDelta.changes.length=0;
  next.records[0].extension.letter[0]='original changed';
  assert.equal(reply.workspace.records[0].extension.letter[0],'独立副本');
  next.records[0].extension.letter[0]='独立副本';
  const edited=await reader.consume(reply,body,initial);
  assert.notStrictEqual(edited.editor,initial.editor);
  const panel=api.readPanelData(edited.editor),again=api.readPanelData(edited.editor);
  assert.notEqual(panel.snapshot.records,again.snapshot.records);
  const a=input.records[0].id,b=input.records[1].id;
  assert.notStrictEqual(original.snapshot.records.get(a),panel.snapshot.records.get(a));
  assert.strictEqual(original.snapshot.records.get(b),panel.snapshot.records.get(b));
  assert.throws(()=>{panel.snapshot.records.get(a).extension.letter[0]='tampered';},TypeError);
  panel.snapshot.records.clear();
  const draft=edited.editor.snapshot;
  draft.records.get(a).extension.letter.push('草稿');
  edited.view.authoredDisplay.layers[0].name='draft layer';
  edited.contexts[0].context.label='draft context';
  assert.deepEqual([...again.snapshot.records.values()],next.records);
  assert.deepEqual(await api.materializeWorkspace(edited),next);
  edited.exchangeState.raw.records[0].fields.name='local raw change';
  assert.deepEqual(reply.workspace,next);
  assert.deepEqual(initial.exchangeState.raw,input);
});

test('opening and applying a verified projection do not parse an extra editable copy of each document',async t=>{
  const reader=api.createProjectWorkspaceReader(),origin=baseFor(input),text=JSON.stringify(input);
  const next=structuredClone(input);
  next.records[0].fields.name='提案';
  const nextText=JSON.stringify(next),parse=JSON.parse;
  const documents=[];
  t.mock.method(JSON,'parse',function(s,...args){
    if(s===text||s===nextText)documents.push(s);
    return parse(s,...args);
  });
  const {snapshot:base,workspace:initial}=await reader.open(origin);
  const body=new api.CommitWorkspaceText('projection');
  const reply=await api.readCommitReply(delta(base,next),request,base,assert.fail,body);
  const updated=await reader.consume(reply,body,initial);
  const copy=await api.materializeWorkspace(updated);
  assert.deepEqual(copy,next);copy.records[0].fields.name='other';
  assert.equal(documents.filter(v=>v===text).length,1,'only the transport capture needs to parse the opening document');
  assert.equal(documents.filter(v=>v===nextText).length,0,'the delta is already a validated tree');
  assert.deepEqual(updated.exchangeState.raw,next);
  assert.deepEqual(initial.exchangeState.raw,input);
});

test('read-only access stops using transport identity as soon as editable data can escape',async()=>{
  const source=structuredClone(input);
  source.views.push({...structuredClone(source.views[0]),id:'another'});
  const reader=api.createProjectWorkspaceReader(),{snapshot,workspace}=await reader.open(baseFor(source));
  const selected=api.selectWorkspaceView(workspace,'another');
  assert.notEqual(selected,workspace);
  assert.equal(api.readExchange(selected.exchangeState),snapshot.workspace);
  assert.equal(api.readExchange(workspace.exchangeState),snapshot.workspace);
  const copy=await api.materializeWorkspace(selected);
  copy.records[0].fields.name='exported';
  assert.equal(api.readExchange(workspace.exchangeState),snapshot.workspace);
  const local=workspace.exchangeState.raw;
  assert.notEqual(local,snapshot.workspace);
  assert.equal(api.readExchange(selected.exchangeState),local);
  local.records[0].fields.name='local';
  assert.equal(api.readExchange(selected.exchangeState).records[0].fields.name,'local');
  assert.deepEqual((await api.materializeWorkspace(selected)),local);
  assert.deepEqual(snapshot.workspace,source);
  const {workspace:second}=await reader.open(baseFor(source));
  Object.defineProperty(second.exchangeState,'raw',{value:local});
  assert.equal(api.readExchange(second.exchangeState),local);
  const {workspace:third}=await reader.open(baseFor(source));
  third.exchangeState.raw=local;
  assert.equal(api.readExchange(third.exchangeState),local);
  const plain=await api.parseWorkspace(JSON.stringify(source));
  assert.equal(api.readExchange(plain.exchangeState),plain.exchangeState.raw);
});

test('only the exact immutable result reuses its UTF-8 digest and its single-use input',async t=>{
  const reader=api.createProjectWorkspaceReader(),{snapshot:base,workspace}=await reader.open(baseFor(input));
  const next=structuredClone(input);
  next.views[0].authoredDisplay.layers[0].visible=false;
  next.note=JSON.parse('{"__proto__":"字","b":"🪐","a":1}');
  const body=new api.CommitWorkspaceText('projection'),payload=delta(base,next);
  const reply=await api.readCommitReply(payload,request,base,assert.fail,body);
  const result=await reader.consume(reply,body,workspace);
  assert.strictEqual(result.editor,workspace.editor);
  assert.deepEqual(result.exchangeState.raw,next);
  assert.equal(body.consume(reply).workspace,undefined);
  const spy=t.mock.method(crypto.subtle,'digest');
  assert.equal(await api.snapshotSha256(reply),digest(next));
  assert.equal(spy.mock.callCount(),0);
  const detached=structuredClone(reply);
  detached.workspace.note={a:1,b:'🪐'};
  assert.equal(await api.snapshotSha256(detached),digest(detached.workspace));
  assert.equal(spy.mock.callCount(),1);
  const other=new api.CommitWorkspaceText('projection');
  const replacement=await api.readCommitReply(payload,request,base,assert.fail,other);
  replacement.workspace=detached.workspace;
  assert.throws(()=>other.consume(replacement),/工作区内容发生变化/);
});

test('verified bytes still undergo domain validation and failed reads never authorize the next edit',async()=>{
  const reader=api.createProjectWorkspaceReader(),{snapshot:base}=await reader.open(baseFor(input));
  for(const [change,pattern] of [
    [w=>w.relations[0].roles.writer=['missing'],/dangling ref/],
    [w=>w.records.splice(0,1),/dangling ref|missing record/],
    [w=>w.views[0].positions={bad:{x:'not a number',y:0}},/invalid position/],
    [w=>w.contexts[0].context.focusRecordIds=['missing'],/missing record/],
    [w=>w.exchange.origin={kind:'workspace',name:'original.json',size:1,sha256:'0'.repeat(64),base64:'YQ=='},/checksum mismatch/]
  ]){
    const broken=structuredClone(input);
    change(broken);
    const body=new api.CommitWorkspaceText('projection');
    const reply=await api.readCommitReply(delta(base,broken),request,base,assert.fail,body);
    await assert.rejects(reader.consume(reply,body),pattern);
    const good=new api.CommitWorkspaceText('projection');
    const valid=await api.readCommitReply(delta(base,input),request,base,assert.fail,good);
    assert.deepEqual((await reader.consume(valid,good)).exchangeState.raw,input);
  }
});

test('full replies and damaged deltas restart from fresh owned data without carrying a hash',async t=>{
  const reader=api.createProjectWorkspaceReader(),{snapshot:base}=await reader.open(baseFor(input));
  const next=structuredClone(input);
  next.records[0].fields.name='核对';
  for(const repair of [false,true]){
    const body=new api.CommitWorkspaceText('projection'),payload=delta(base,next);
    const full={...payload,workspace:structuredClone(next)};
    delete full.workspaceDelta;
    payload.workspaceDelta.sha256='0'.repeat(64);
    let reads=0;
    const reply=await api.readCommitReply(repair?payload:full,request,base,async()=>{reads++;return full;},body);
    assert.equal(reads,repair?1:0);
    full.workspace.records[0].fields.name='changed outside';
    const result=await reader.consume(reply,body);
    assert.deepEqual(result.exchangeState.raw,next);
    const spy=t.mock.method(crypto.subtle,'digest');
    assert.equal(await api.snapshotSha256(reply),digest(next));
    assert.equal(spy.mock.callCount(),1);
    spy.mock.restore();
  }
});
