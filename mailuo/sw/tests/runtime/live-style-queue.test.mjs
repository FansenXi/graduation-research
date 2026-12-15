import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {LiveInputCoordinator} from '../../apps/web-react/src/live-input-coordinator.ts';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {inspectLiveStyle} from '../../dist/workspace-commands/src/live-style-intent.js';

const bundle=await build({entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/project-service.ts',import.meta.url))],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {ProjectService}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const sample=await readFile(new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url));

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'mailuo-style-queue-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(dir),opened=await authority.open(sample);
  const {sessionId,clientId}=opened;
  const host={sessionId,cacheKey:'remote:'+sessionId,revision:0,draftRevision:0,pendingDraft:false,readOnly:false};
  const service=new ProjectService(()=>host);
  const client={sessionId,pending:()=>undefined,acknowledge:()=>{},
    post:(path,request)=>{
      assert.equal(path,'preview-live-style');
      return authority.previewLiveStyle(sessionId,clientId,request);
    },
    commitPlan:(path,request)=>{
      assert.equal(path,'commit-live-style');
      return authority.commitLiveStyle(sessionId,clientId,request);
    },
    commit:request=>authority.commit(sessionId,clientId,request),
    async commitAction(action,base){
      const request={requestId:crypto.randomUUID(),expectedRevision:base.revision,action:structuredClone(action)};
      return {request,result:await this.commit(request)};
    }};
  host.workspace=await service.bindRemote(client,opened,opened.name);
  const view=opened.workspace.views[0],displayId=view.authoredDisplay.relationDisplays[0].id;
  const anchor={kind:'edge',displayId};
  const change=(property,value)=>{
    const operation={type:'view.style.set',viewId:view.id,kind:'edge',target:{scope:'display',displayId},property,value};
    return {operation,anchor,before:inspectLiveStyle(opened.workspace,operation,anchor)};
  };
  const snapshot=()=>authority.snapshot(sessionId,clientId);
  return {host,client,service,change,snapshot,authority};
}

test('a delayed line edit and the next colour commit in order, then undo independently',async t=>{
  const {host,client,service,change,snapshot}=await fixture(t);
  const inputs=new LiveInputCoordinator(),gate=Promise.withResolvers(),post=client.post;
  client.post=async(...args)=>{await gate.promise;return post(...args);};
  const width=change('widthPx',6),colour=change('color','#feb833');
  const queue=intent=>{
    const {viewId,target,property}=intent.operation;
    host.draftRevision++;host.pendingDraft=true;
    const item=inputs.accept({session:host.sessionId,kind:'style',path:[viewId,'edge',target,property]},property,intent);
    return inputs.schedule(item,async()=>{
      const plan=await service.previewLiveStyle(item.value,item.groupId,()=>inputs.isPublishing(item));
      const result=await service.commitLiveStyle(plan);
      host.workspace=result.workspace;
      inputs.settle(item,'applied');
      host.pendingDraft=inputs.pending(host.sessionId).length>0;
    });
  };
  const first=queue(width),fileChoice=service.choice(),second=queue(colour);
  assert.equal(service.choiceCurrent(fileChoice),false);
  assert.equal(service.choiceCurrent(service.choice(),true),false);
  gate.resolve();
  await Promise.all([first,second]);
  const read=async intent=>inspectLiveStyle((await snapshot()).workspace,intent.operation,intent.anchor);
  assert.equal((await read(width)).value,6);
  assert.equal((await read(colour)).value,'#feb833');
  const history=async kind=>{
    const choice=service.choice();
    host.workspace=(await service.edit({kind},()=>service.choiceCurrent(choice,true))).workspace;
  };
  await history('undo');
  assert.equal((await read(width)).value,6);
  assert.equal((await read(colour)).present,false);
  await history('redo');
  assert.equal((await read(colour)).value,'#feb833');
});

test('a stale style preview cannot cross a project, view, revision, permission or ownership change',async t=>{
  const {host,service,change,snapshot}=await fixture(t);
  const style=change('widthPx',6);
  for(const patch of [{sessionId:'other'},{cacheKey:'other'},{revision:1},{readOnly:true},
    {workspace:{...host.workspace,view:{id:'other'}}}]){
    const prior={...host};
    const preview=service.previewLiveStyle(style,'line',()=>true);
    Object.assign(host,patch);
    await assert.rejects(preview,/工作区已变化/);
    Object.assign(host,prior);
  }
  await assert.rejects(service.previewLiveStyle(style,'line',()=>false),/工作区已变化/);
  assert.equal((await snapshot()).revision,0);
});

test('another client editing the same property invalidates the preview without overwriting that client',async t=>{
  const {host,service,change,snapshot,authority}=await fixture(t);
  const local=await service.previewLiveStyle(change('widthPx',6),'mine',()=>true);
  const {sessionId,clientId}=await authority.connect(host.sessionId);
  const other=change('widthPx',8),requestId=crypto.randomUUID();
  const plan=await authority.previewLiveStyle(sessionId,clientId,{intent:other,groupId:'theirs',expectedRevision:0,requestId});
  await authority.commitLiveStyle(sessionId,clientId,{intent:plan.intent,previewId:plan.previewId,expectedRevision:0,requestId});
  await assert.rejects(service.commitLiveStyle(local),/预览已失效/);
  const actual=await snapshot();
  assert.equal(actual.revision,1);
  assert.equal(inspectLiveStyle(actual.workspace,other.operation,other.anchor).value,8);
});

test('only the running receipt owns publication, including after retry and during composition',async()=>{
  const inputs=new LiveInputCoordinator(),target={session:'a',kind:'style',path:['view','edge','name']};
  const item=inputs.accept(target,'name','信件');
  let attempts=0;
  const publication=inputs.schedule(item,async()=>{
    assert.equal(inputs.isPublishing(item),true);
    assert.equal(inputs.isPublishing({...item}),false);
    if(++attempts===1)throw Error('暂时不可用');
    const composing=inputs.accept(target,'next','通信',true);
    assert.equal(inputs.isPublishing(composing),false);
    assert.equal(inputs.isPublishing(item),true);
    inputs.settle(item,'applied');
    assert.equal(inputs.latest(target),composing);
  },()=>inputs.settle(item,'failed'));
  await assert.rejects(publication,/暂时不可用/);
  assert.equal(inputs.isPublishing(item),false);
  assert.equal(inputs.retryScheduled(item),true);
  await inputs.idle();
  assert.equal(attempts,2);
  assert.equal(inputs.state(target),'composing');
  assert.equal(inputs.isPublishing(item),false);
});

test('two same-turn history actions cannot both reserve the same revision',async t=>{
  const {host,client,service,change,snapshot}=await fixture(t);
  const plan=await service.previewLiveStyle(change('widthPx',6),'width',()=>true);
  host.workspace=(await service.commitLiveStyle(plan)).workspace;
  const gate=Promise.withResolvers(),commit=client.commit,atServer=[];
  client.commit=async request=>{
    atServer.push(request);
    await gate.promise;
    return commit(request);
  };
  const both=Promise.allSettled([service.edit({kind:'undo'}),service.edit({kind:'undo'})]);
  await new Promise(resolve=>setImmediate(resolve));
  gate.resolve();
  const results=await both;
  assert.equal(atServer.length,1,'only one request may reach the transport');
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
  host.workspace=results[0].value.workspace;
  assert.equal((await snapshot()).revision,2);
  assert.equal(service.historyState().canRedo,true);
  const redo=await service.edit({kind:'redo'});
  assert.equal(redo.state.revision,3);
});

test('a divergent display copy still blocks editing before the first request',async t=>{
  const {host,client,service}=await fixture(t);
  let calls=0;
  client.commit=async()=>{calls++;throw Error('unexpected write');};
  host.workspace.exchangeState.raw.records[0].fields.name='local change';
  await assert.rejects(service.edit({kind:'undo'}),/工作区与项目服务不一致/);
  assert.equal(calls,0);
});
