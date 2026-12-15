import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi,CutPasteHistoryController} from '../../dist/workspace-commands/src/index.js';
const clone=structuredClone;
const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const dir=process.env.CUT_EVIDENCE;
async function initial(){
  const v=clone(fixture);v.formatVersion='0.5.2';v.exchange={format:'mailuo-exchange',version:1};
  v.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  v.views[0].authoredDisplay.relationDisplays=[];
  v.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{layers:[{layerId:'layer:letters',style:{fill:'#111111'}},{layerId:'layer:people',style:{fill:'#00aa00'}}],displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#123456'}}]}};
  v.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'通信依据'}]}];
  v.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'通信'},status:'unverified'}];
  return migrateWorkspaceV2ToV3(v);
}
const ids=['node:a:letters','node:b:letters'];
const cut=(controller,session,sessionKey='opened:one')=>controller.cut({sessionKey,session,projectId:'same-project',viewId:'view:layers',displayIds:ids});
const targets=(layer,duplicate)=>ids.map((id,i)=>({id,targetLayerId:layer,x:35+i*100,y:35,...(duplicate?{duplicate:'keep-both'}:{})}));
const history=async(api,session,action,id)=>{const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;};
async function save(name,data){if(dir){await mkdir(dir,{recursive:true});await writeFile(`${dir}/${name}.json`,JSON.stringify(data,null,2));}}
for(const layer of ['layer:letters','layer:people'])test(`unified history: ${layer}`,async()=>{
 const before=await initial(),api=createWorkspaceHistoryApi(),ctl=new CutPasteHistoryController(api);let s=await api.startWorkspaceSession('cache:one',before);
 const initialHistory=api.serializeWorkspaceSession(s);await save('input',before);await cut(ctl,s);
 assert.deepEqual(s.workspace,before);assert.equal(api.serializeWorkspaceSession(s),initialHistory);
 if(layer==='layer:people'){
   const blocked=await ctl.preview({sessionKey:'opened:one',session:s,targets:targets(layer),requestId:'blocked'});
   assert.equal(blocked.canCommit,false);assert.equal(blocked.conflicts[0].kind,'duplicate-node-display');
   await assert.rejects(ctl.commit({sessionKey:'opened:one',session:s,preview:blocked}),/stale|invalid/);
 }
 const p=await ctl.preview({sessionKey:'opened:one',session:s,targets:targets(layer,layer==='layer:people'),requestId:'move'});
 assert.equal(p.canCommit,true,JSON.stringify(p.conflicts));assert.deepEqual(s.workspace,before);assert.equal(api.serializeWorkspaceSession(s),initialHistory);
 const moved=(await ctl.commit({sessionKey:'opened:one',session:s,preview:p})).session;assert.equal(ctl.selection,null);
 const expected=clone(before);for(const [i,id] of ids.entries()){const n=expected.views[0].authoredDisplay.nodeDisplays.find(x=>x.id===id);n.layerId=layer;n.position={x:35+i*100,y:35};n.fixed=true;}
 assert.deepEqual(moved.workspace,expected);assert.equal(JSON.parse(api.serializeWorkspaceSession(moved)).state.past.length,1);
 await save(`${layer.replace(':','-')}-moved`,{workspace:moved.workspace,history:JSON.parse(api.serializeWorkspaceSession(moved))});
 const undone=await history(api,moved,{kind:'undo'},'undo');assert.deepEqual(undone.workspace,before);
 const redone=await history(api,undone,{kind:'redo'},'redo');assert.deepEqual(redone.workspace,expected);
 await save(`${layer.replace(':','-')}-undo`,{workspace:undone.workspace,history:JSON.parse(api.serializeWorkspaceSession(undone))});
 await save(`${layer.replace(':','-')}-redo`,{workspace:redone.workspace,history:JSON.parse(api.serializeWorkspaceSession(redone))});
});
test('cancel, staleness, distinct session and failed publish preserve data and mark',async()=>{
 const before=await initial(),api=createWorkspaceHistoryApi(),controller=new CutPasteHistoryController(api);
 let s=await api.startWorkspaceSession('cache:one',before);const other=await api.startWorkspaceSession('cache:two',before);
 const initialHistory=api.serializeWorkspaceSession(s);await cut(controller,s);controller.cancelPaste();assert.ok(controller.selection);controller.cancel();assert.equal(controller.selection,null);
 assert.deepEqual(s.workspace,before);assert.equal(api.serializeWorkspaceSession(s),initialHistory);await cut(controller,s);
 await assert.rejects(controller.preview({sessionKey:'opened:two',session:other,targets:targets('layer:letters'),requestId:'wrong'}),/session/);
 const p=await controller.preview({sessionKey:'opened:one',session:s,targets:targets('layer:letters'),requestId:'old'});
 await assert.rejects(controller.commit({sessionKey:'opened:two',session:other,preview:p}),/session/);
 const newer=await history(api,s,{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:{...clone(before.records[0]),fields:{name:'新甲'}}}]},'other-tab');
 await assert.rejects(controller.commit({sessionKey:'opened:one',session:s,preview:p}),/stale/);
 assert.ok(controller.selection);assert.deepEqual((await api.loadWorkspaceSession('cache:one')).workspace,newer.workspace);
 await assert.rejects(controller.commit({sessionKey:'opened:one',session:newer,preview:p}),/stale/);
 assert.ok(controller.selection);await save('stale',{workspace:newer.workspace,history:JSON.parse(api.serializeWorkspaceSession(newer))});
});

test('a newer plan is stale and a cross-layer move cannot rewrite an existing relationship',async()=>{
 const before=await initial(),api=createWorkspaceHistoryApi(),ctl=new CutPasteHistoryController(api),session=await api.startWorkspaceSession('policy',before);
 before.views[0].authoredDisplay.relationDisplays=clone(fixture.views[0].authoredDisplay.relationDisplays);
 const live=await api.startWorkspaceSession('policy-live',before);
 await ctl.cut({sessionKey:'policy-open',session:live,projectId:'same-project',viewId:'view:layers',displayIds:['node:a:letters']});
 const cross=[{id:'node:a:letters',targetLayerId:'layer:people',x:35,y:35,duplicate:'keep-both'}];
 const blocked=await ctl.preview({sessionKey:'policy-open',session:live,targets:cross,requestId:'cross'});
 assert.equal(blocked.canCommit,false);
 assert.ok(blocked.conflicts.some(item=>item.kind==='relation-display-layer-mismatch'));
 await assert.rejects(ctl.commit({sessionKey:'policy-open',session:live,preview:blocked}),/conflict|unresolved|invalid/i);
 const same=[{id:'node:a:letters',targetLayerId:'layer:letters',x:35,y:35}];
 const old=await ctl.preview({sessionKey:'policy-open',session:live,targets:same,requestId:'first'});
 await history(api,live,{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:{...clone(before.records[0]),fields:{name:'并发改名'}}}]},'concurrent');
 await assert.rejects(ctl.commit({sessionKey:'policy-open',session:live,preview:old}),/stale/);
 assert.ok(ctl.selection);assert.deepEqual(before.views[0].authoredDisplay.relationDisplays,fixture.views[0].authoredDisplay.relationDisplays);
});

test('publication failure leaves the mark, while a lost acknowledgement is recovered by the same receipt',async()=>{
 const before=await initial(),api=createWorkspaceHistoryApi();let fail='before';
 const wrapper={...api,async commitHistoryAction(session,prepared){
   if(fail==='before')throw Error('injected before publication');
   const result=await api.commitHistoryAction(session,prepared);
   if(fail==='after')throw Error('injected acknowledgement failure');
   return result;
 }};
 const ctl=new CutPasteHistoryController(wrapper),session=await api.startWorkspaceSession('fault',before);
 await cut(ctl,session,'fault-open');
 const plan=await ctl.preview({sessionKey:'fault-open',session,targets:targets('layer:letters'),requestId:'one-request'});
 const baseline=api.serializeWorkspaceSession(session);
 await assert.rejects(ctl.commit({sessionKey:'fault-open',session,preview:plan}),/injected before publication/);
 assert.equal(api.serializeWorkspaceSession(await api.loadWorkspaceSession('fault')),baseline);assert.ok(ctl.selection);
 fail='after';const result=await ctl.commit({sessionKey:'fault-open',session,preview:plan});
 assert.equal(result.receipt.requestId,'one-request');assert.equal(result.receipt.replayed,true);assert.equal(result.session.revision,1);
 assert.equal(JSON.parse(api.serializeWorkspaceSession(result.session)).state.receipts.length,1);assert.equal(ctl.selection,null);
 await assert.rejects(ctl.commit({sessionKey:'fault-open',session,preview:plan}),/session|stale|invalid/);
});

test('when publication and receipt lookup both fail the outcome is reported as uncertain',async()=>{
 const before=await initial(),api=createWorkspaceHistoryApi();let unavailable=false;
 const wrapper={...api,async commitHistoryAction(session,prepared){await api.commitHistoryAction(session,prepared);unavailable=true;throw Error('lost acknowledgement');},
   async loadWorkspaceSession(id){if(unavailable)throw Error('injected read failure');return api.loadWorkspaceSession(id);}};
 const ctl=new CutPasteHistoryController(wrapper),session=await api.startWorkspaceSession('uncertain',before);await cut(ctl,session,'uncertain-open');
 const plan=await ctl.preview({sessionKey:'uncertain-open',session,targets:targets('layer:letters'),requestId:'uncertain-request'});
 await assert.rejects(ctl.commit({sessionKey:'uncertain-open',session,preview:plan}),/结果暂时无法确认/);
 assert.ok(ctl.selection);assert.equal((await api.loadWorkspaceSession('uncertain')).revision,1);
});

test('only a validated immutable V3 history root can supply the cut graph and view',async()=>{
  const {checkedHistoryDocumentV3}=await import('../../dist/workspace-commands/src/workspace-history.js');
  const before=await initial(),api=createWorkspaceHistoryApi(),ctl=new CutPasteHistoryController(api);
  const s=await api.startWorkspaceSession('history:cut',before);
  assert.equal(checkedHistoryDocumentV3(s.workspace),s.workspace);
  const freeze=value=>{
    if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
    return value;
  };
  const duplicate=clone(before);
  duplicate.records.push(duplicate.records[0]);
  assert.equal(checkedHistoryDocumentV3(freeze(duplicate)),undefined);
  await assert.rejects(cut(ctl,{...s,workspace:duplicate}),/duplicate record/);
  assert.equal(ctl.selection,null);
  assert.equal(checkedHistoryDocumentV3(freeze(clone(before))),undefined);
  await cut(ctl,s);
  const key='opened:one';
  const plan=await ctl.preview({sessionKey:key,session:s,targets:targets('layer:letters'),requestId:'first'});
  assert.equal(plan.canCommit,true);
  const other=clone(before);other.sources[0].title='另一封信';
  await assert.rejects(ctl.commit({sessionKey:key,session:{...s,workspace:other},preview:plan}),/stale/);
  assert.deepEqual(s.workspace,before);
  const result=await ctl.commit({sessionKey:key,session:s,preview:plan});
  assert.deepEqual(result.session.workspace.records,before.records);
  assert.deepEqual(s.workspace,before);
  assert.deepEqual((await history(api,result.session,{kind:'undo'},'undo')).workspace,before);
});

test('unified paste publishes the checked move, independent of edits to the returned preview or its targets',async()=>{
  const base=await initial(),api=createWorkspaceHistoryApi(),ctl=new CutPasteHistoryController(api);
  const session=await api.startWorkspaceSession('paste:private',base);
  await cut(ctl,session);
  const ctx={sessionKey:'opened:one',session},items=targets('layer:letters');
  const preview=await ctl.preview({...ctx,targets:items,requestId:'mark-once'});
  items[0].x=8000;
  preview.command.operations[0].items[1].x=9000;
  const moved=await ctl.commit({...ctx,preview});
  const nodes=moved.session.workspace.views[0].authoredDisplay.nodeDisplays;
  assert.deepEqual(ids.map(id=>nodes.find(n=>n.id===id).position.x),[35,135]);
  assert.equal(moved.session.revision,1);
  assert.equal(ctl.selection,null);
  assert.deepEqual((await history(api,moved.session,{kind:'undo'},'undo-paste')).workspace,base);
});

test('a substituted history move cannot pass the dynamic paste check or consume the mark',async()=>{
  const base=await initial(),api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession('paste:swap',base);
  let calls=0;
  const ctl=new CutPasteHistoryController({...api,
    async prepareHistoryAction(s,req){
      const spoof=clone(req);spoof.action.operations.at(-1).operations[0].items[0].x=999;
      return api.prepareHistoryAction(s,spoof);
    },
    async commitHistoryAction(...args){calls++;return api.commitHistoryAction(...args);}
  });
  await cut(ctl,session);
  const ctx={sessionKey:'opened:one',session};
  const preview=await ctl.preview({...ctx,targets:targets('layer:letters'),requestId:'swap'});
  await assert.rejects(ctl.commit({...ctx,preview}),/prepared command/);
  assert.equal(calls,0);
  assert.ok(ctl.selection);
  assert.deepEqual((await api.loadWorkspaceSession('paste:swap')).workspace,base);
});
