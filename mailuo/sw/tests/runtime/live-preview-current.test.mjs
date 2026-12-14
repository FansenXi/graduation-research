import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {LiveInputCoordinator} from '../../apps/web-react/src/live-input-coordinator.ts';

const bundle=await build({entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/project-service.ts',import.meta.url))],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const sample=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url)));
const intent={groupId:'edit',edits:[{kind:'record',id:'person:a',typeId:'fixture.person',field:'name',op:'set',value:'E'}]};

async function fixture(){
  const host={sessionId:'current',cacheKey:'file-a',revision:5,draftRevision:1,pendingDraft:true,readOnly:false};
  const service=new ProjectService(()=>host);
  const client={sessionId:host.sessionId,pending:()=>undefined,
    post:async(_,request)=>({revision:request.expectedRevision,previewId:'plan',intent:request.intent})};
  const workspace={...structuredClone(sample),formatVersion:'0.5.3',exchange:{format:'mailuo-exchange',version:1}};
  host.workspace=await service.bindRemote(client,{workspace,projectId:workspace.id,revision:5},'initial');
  return {host,client,service};
}

test('a queued keystroke can be followed by another draft while its own preview is in flight',async()=>{
  const {host,service}=await fixture();
  const queue=new LiveInputCoordinator(),target={session:host.sessionId,kind:'record',path:['person:a','name']};
  const receipt=queue.accept(target,'edit','E');
  const running=queue.scheduleLatest(receipt,async()=>{
    const result=await service.previewFieldIntent(intent,()=>queue.isPublishing(receipt));
    assert.equal(result.intent.edits[0].value,'E');
    queue.settle(receipt,'applied');
  });
  host.draftRevision++;
  const later=queue.accept(target,'edit','Equipment');
  queue.close('edit');
  await running;
  assert.equal(queue.latest(target),later);
  await assert.rejects(service.previewFieldIntent(intent,()=>queue.isPublishing(receipt)),/工作区已变化/);
});

test('field, position, layer and context previews keep the project fence and require an active owner',async()=>{
  const {host,client,service}=await fixture();
  for(const preview of [
    owner=>service.previewFieldIntent(intent,owner),
    owner=>service.previewPositionOffset({viewId:host.workspace.view.id,items:[],delta:{x:0,y:1}},owner),
    owner=>service.previewLayerAction(host.workspace.view.id,undefined,{type:'rename-layer',id:'layer',name:'修订'},'edit',owner),
    owner=>service.previewContext({kind:'save',proposed:{}},'edit',undefined,owner),
  ]){
    const pending=preview(()=>true);host.draftRevision++;await pending;
    const manual=preview();host.draftRevision++;await assert.rejects(manual,/工作区已变化/);
    await assert.rejects(preview(()=>false),/工作区已变化/);
    for(const patch of [{sessionId:'other'},{revision:host.revision+1},{cacheKey:'other'},{readOnly:true},
      {workspace:{...host.workspace,id:'other'}}]){
      const prior={...host},stale=preview(()=>true);Object.assign(host,patch);
      await assert.rejects(stale,/工作区已变化/);Object.assign(host,prior);
    }
    const post=client.post;client.post=async()=>({revision:6});
    await assert.rejects(preview(()=>true),/工作区已变化/);client.post=post;
  }
});

test('a canvas target takes candidates and the editable baseline from one remote read',async()=>{
  const {host,service,client}=await fixture();
  const original=structuredClone(host.workspace.exchangeState.raw);
  let reads=0;
  client.snapshot=async()=>({workspace:original,revision:5,count:++reads});
  client.post=async()=>{throw Error('a separate candidate lookup would race the verified read');};
  const answer=await service.verifiedCanvasTarget('person:b','person:a');
  assert.equal(reads,1);
  assert.deepEqual(answer.candidates,[original.relations[0]]);
  assert.deepEqual(answer.baseline,original);
  // A caller may retain its own modal state. Do not lend out the private
  // session, editor state or the service response.
  answer.baseline.relations[0].fields.alias='different';
  assert.notEqual(original.relations[0].fields.alias,'different');
  assert.deepEqual((await service.verifiedSnapshot()).relations,original.relations);
  assert.deepEqual((await service.verifiedCanvasTarget('person:a','person:a')).candidates,[]);
});

test('canvas target reads reject stale revision, changed contents and superseded choices',async()=>{
  for(const change of ['revision','same revision','draft','workspace']){
    const {host,client,service}=await fixture();
    client.snapshot=async()=>{
      const workspace=structuredClone(host.workspace.exchangeState.raw);
      if(change==='same revision')workspace.relations[0].fields.extra='tampered';
      if(change==='draft')host.draftRevision++;
      if(change==='workspace')host.revision++;
      return {workspace,revision:change==='revision'?6:5};
    };
    await assert.rejects(service.verifiedCanvasTarget('person:b','person:a'),/工作区已变化/,change);
  }
});
