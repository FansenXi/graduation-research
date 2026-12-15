import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';

const original=await readFile(new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url));
const hash=workspace=>createHash('sha256').update(JSON.stringify(workspace)).digest('hex');
async function open(t){
  const directory=await mkdtemp(join(tmpdir(),'mailuo-layer-intent-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const service=new LocalProjectAuthority(directory);
  const initial=await service.open(original);
  const {sessionId,clientId}=initial;
  return {initial,request:(state,action,groupId)=>({
    direct:true,expectedRevision:state.revision,requestId:randomUUID(),expectedWorkspaceSha256:hash(state.workspace),
    intent:{viewId:state.workspace.views[0].id,action,...(groupId?{groupId}:{})},
  }),commit:r=>service.commitLayerAction(sessionId,clientId,r),
  preview:r=>service.previewLayerAction(sessionId,clientId,r),
  current:()=>service.snapshot(sessionId,clientId),
  history:(s,kind)=>service.commit(sessionId,clientId,{requestId:randomUUID(),expectedRevision:s.revision,action:{kind}})};
}

for(const autoLayout of [true,false]){
  test('single requests for a new '+(autoLayout?'automatic':'manual')+' layer and shared record display match reviewed edits',async t=>{
    const a=await open(t),b=await open(t);
    assert.equal(a.initial.capabilities.directLayerEdit,true);
    const id='layer:'+randomUUID(),entityId=a.initial.workspace.records[0].id;
    const display={id:'node:'+randomUUID(),entityId,layerId:id};
    let state=a.initial;
    for(const action of [{type:'add-layer',id,name:'观察',autoLayout},{type:'add-node',display}]){
      const input=a.request(state,action),original=structuredClone(input);
      const {requestId,expectedRevision,intent}=original,legacy={requestId,expectedRevision,intent};
      const {previewId,requiresConfirmation}=await b.preview(legacy);
      assert.deepEqual(requiresConfirmation,[]);
      const expected=await b.commit({...legacy,previewId});
      const pending=a.commit(input);
      input.intent.viewId='another-view';
      state=await pending;
      assert.deepEqual(state.workspace,expected.workspace);
      assert.deepEqual(state.receipt,expected.receipt);
      assert.equal((await a.commit(original)).receipt.replayed,true);
      await assert.rejects(a.commit(input),/reused/);
      await assert.rejects(a.commit({...original,expectedWorkspaceSha256:'b'.repeat(64)}),/reused/);
      await assert.rejects(a.commit({...original,requestId:randomUUID()}),/失效|变化/);
    }
    assert.deepEqual(state.workspace.records,a.initial.workspace.records);
    assert.deepEqual(state.workspace.relations,a.initial.workspace.relations);
    const cfg=state.workspace.views[0].authoredDisplay;
    assert.equal(cfg.layers.at(-1).mailuoLayoutMode,autoLayout?'auto':'manual');
    assert.equal(cfg.nodeDisplays.at(-1).entityId,entityId);
    assert.equal(!!cfg.nodeDisplays.at(-1).position,!autoLayout);
    const once=await a.history(state,'undo');
    assert.equal(once.workspace.views[0].authoredDisplay.layers.at(-1).id,id);
    assert.deepEqual(once.workspace.views[0].authoredDisplay.nodeDisplays,a.initial.workspace.views[0].authoredDisplay.nodeDisplays);
    const twice=await a.history(once,'undo');
    assert.deepEqual(twice.workspace,a.initial.workspace);
    assert.deepEqual((await a.history(await a.history(twice,'redo'),'redo')).workspace,state.workspace);
  });
}

test('layer name keystrokes in one group undo together and preserve the other layers',async t=>{
  const {initial,commit,request,history}=await open(t);
  const id=initial.workspace.views[0].authoredDisplay.layers[0].id;
  const key=randomUUID();
  let state=initial;
  for(const name of ['校','校订','校订层']){
    state=await commit(request(state,{type:'rename-layer',id,name},key));
    const expected=structuredClone(initial.workspace);
    expected.views[0].authoredDisplay.layers[0].name=name;
    assert.deepEqual(state.workspace,expected);
  }
  const result=await history(state,'undo');
  assert.deepEqual(result.workspace,initial.workspace);
  assert.equal(result.canUndo,false);
  assert.deepEqual((await history(result,'redo')).workspace,state.workspace);
});

test('direct layer requests cannot authorize layout, delete, insert positions or edit a different baseline',async t=>{
  const {initial,current,request,commit}=await open(t);
  const view=initial.workspace.views[0],id=view.authoredDisplay.layers[0].id;
  const display={id:'new',entityId:initial.workspace.records[0].id,layerId:id};
  const base=request(initial,{type:'rename-layer',id,name:'修改'});
  for(const change of [{previewId:'unrelated'},{expectedWorkspaceSha256:'a'.repeat(64)},{confirmManualLayout:true},
    {intent:{...base.intent,groupId:' '}},{intent:{...base.intent,initialPreviewId:'not-an-existing-view'}},
    {intent:{...base.intent,action:{type:'add-layer',id:'other',name:'添加',autoLayout:true},groupId:'rename'}}])
    await assert.rejects(commit({...base,...change}),/提交|图层|失效/);
  for(const action of [{type:'set-layout',id,mode:'auto'},{type:'remove-layer',id},{type:'visibility',id,visible:true},
    {type:'add-node',display:{...display,position:{x:1,y:2}}},{type:'add-node',display:{...display,entityId:'missing'}},
    {type:'add-layer',id,name:'重用',autoLayout:true},{type:'rename-layer',id,name:''},
    {type:'add-layer',id:'x',name:'非法',autoLayout:'yes'},{type:'rename-layer',id,name:'修改',other:true}])
    await assert.rejects(commit(request(initial,action)),/提交|图层|节点/);
  const unchecked=await current();
  assert.equal(unchecked.revision,initial.revision);
  assert.deepEqual(unchecked.workspace,initial.workspace);
  assert.equal((await commit(base)).receipt.replayed,false);
});
