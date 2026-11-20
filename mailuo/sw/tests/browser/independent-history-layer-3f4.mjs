import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const target=process.env.MAILUO_TARGET_SW;
if(!target)throw Error('Set MAILUO_TARGET_SW to the candidate sw directory');
const commands=await import(pathToFileURL(join(target,'dist/workspace-commands/src/index.js')).href);
const {decodeWorkspaceVersioned}=await import(pathToFileURL(join(target,'dist/package-io/src/index.js')).href);
const fixture=JSON.parse(await readFile(join(target,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const clone=value=>structuredClone(value);
const deletion={type:'relation.layer.delete',viewId:'view:layers',displayId:'display:letter:letters',expectedRelationRevision:0};

function workspace(){
  const w=clone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  w.sources.push({id:'source:other',title:'另一来源'});
  w.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'array'});
  w.relations[0].fields.source_ids=['source:letter','source:other'];
  w.relations.push({...clone(w.relations[0]),id:'relation:other',fields:{alias:'其他关系',source_id:'source:other',source_ids:['source:other']}});
  const other=clone(w.views[0].authoredDisplay.relationDisplays[1]);other.id='display:other';other.relationId='relation:other';
  w.views[0].authoredDisplay.relationDisplays.push(other);
  w.sourceVersions=[
    {sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲证据'}]},
    {sourceId:'source:other',versionId:'v2',pages:[{pageId:'p2',text:'乙证据'}]},
  ];
  const citation=(id,target,sourceId,versionId,pageId)=>({id,target,locator:{sourceId,versionId,pageId},status:'unverified'});
  w.citations=[citation('cite:letter',{kind:'relation',id:'relation:letter'},'source:letter','v1','p1'),
    citation('cite:other',{kind:'relation',id:'relation:letter'},'source:other','v2','p2'),
    citation('cite:record',{kind:'record',id:'person:b'},'source:other','v2','p2')];
  w.extension={keep:{nullValue:null,order:[2,1]}};
  return w;
}
const expectedDelete=w=>{
  const expected=clone(w);
  expected.views[0].authoredDisplay.relationDisplays=expected.views[0].authoredDisplay.relationDisplays.filter(item=>item.id!=='display:letter:letters');
  return expected;
};
const request=(session,id,action)=>({workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action});
async function act(api,session,id,action){return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request(session,id,action)))).session;}

test('shared relation keeps both sources, two citations and all unrelated entities',async()=>{
  const before=workspace(),untouched=clone(before),preview=await commands.previewRelationLayerDeletion(before,deletion);
  assert.equal(preview.canCommit,true,JSON.stringify(preview.blockers));assert.equal(preview.mode,'remove-layer-displays');
  assert.deepEqual(preview.displayIds,['display:letter:letters']);
  assert.ok(preview.retainedBy.some(item=>item.viewId==='view:layers'&&item.displayId==='display:letter:people'));
  assert.deepEqual(preview.citations.map(item=>[item.citationId,item.action,item.sourceIds]).sort(),[
    ['cite:letter','retain',['source:letter']],['cite:other','retain',['source:other']]]);
  assert.deepEqual(preview.preservedSources.map(source=>source.id).sort(),['source:letter','source:other']);
  const result=await commands.stageRelationLayerDeletion(before,preview),expected=expectedDelete(before);
  assert.deepEqual(result.workspace,expected);assert.deepEqual(before,untouched);
  assert.deepEqual(await commands.undoRelationLayerDeletion(result.workspace,result.history),before);
  assert.deepEqual(await commands.redoRelationLayerDeletion(before,result.history),expected);
});

test('old deletion preview cannot overwrite a newer shared-relation or evidence edit',async()=>{
  const before=workspace(),preview=await commands.previewRelationLayerDeletion(before,deletion),newer=clone(before);
  newer.relations[0].fields.alias='其他入口的新关系名称';
  newer.citations[0].locator.range={start:0,end:1};newer.citations[0].locator.excerpt='甲';
  await decodeWorkspaceVersioned(JSON.stringify(newer));
  const snapshot=clone(newer);
  await assert.rejects(commands.stageRelationLayerDeletion(newer,preview),/stale|changed/i);
  assert.deepEqual(newer,snapshot);assert.deepEqual(before,workspace());
});

test('mutating nested deletion candidates or input during async preparation is rejected',async()=>{
  const before=workspace(),untouched=clone(before),preview=await commands.previewRelationLayerDeletion(before,deletion);
  const tampered=clone(preview),commit=commands.stageRelationLayerDeletion(before,tampered);
  tampered.candidate.citations[0].locator.pageId='p1-tampered';
  await assert.rejects(commit,/preview changed|stale/i);assert.deepEqual(before,untouched);
  const during=workspace(),op=clone(deletion),pending=commands.previewRelationLayerDeletion(during,op);
  during.citations[0].locator.pageId='p1-raced';op.displayId='display:other';
  await assert.rejects(pending,/stale|changed/i);
});

test('rename, shared-layer deletion and move undo and redo in user order',async()=>{
  const initial=workspace(),api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('independent:layer',initial);
  const renamed=clone(initial);renamed.records[0].fields.name='甲修订';renamed.records[0].revision=1;
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'甲修订'}}};
  session=await act(api,session,'rename',{kind:'edit',operations:[rename]});assert.deepEqual(session.workspace,renamed);
  const preview=await commands.previewRelationLayerDeletion(renamed,deletion),deleted=expectedDelete(renamed);
  session=await act(api,session,'delete',{kind:'edit',operations:[{...deletion,expectedPreviewSha256:preview.previewSha256}]});
  assert.deepEqual(session.workspace,deleted);
  const move={type:'view.edit',viewId:'view:layers',operations:[{type:'node-displays.position',layerId:'layer:letters',
    items:[{id:'node:a:letters',position:{x:43,y:37}}]}]};
  const moved=clone(deleted),node=moved.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters');
  node.position={x:43,y:37};node.fixed=true;
  session=await act(api,session,'move',{kind:'edit',operations:[move]});assert.deepEqual(session.workspace,moved);
  for(const [id,expected] of [['undo-move',deleted],['undo-delete',renamed],['undo-rename',initial]]){
    session=await act(api,session,id,{kind:'undo'});assert.deepEqual(session.workspace,expected);
  }
  for(const [id,expected] of [['redo-rename',renamed],['redo-delete',deleted],['redo-move',moved]]){
    session=await act(api,session,id,{kind:'redo'});assert.deepEqual(session.workspace,expected);
  }
});

test('an old prepared history action and async operation tampering leave authority unchanged',async()=>{
  const initial=workspace(),api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('independent:race',initial);
  const preview=await commands.previewRelationLayerDeletion(initial,deletion);
  const action={kind:'edit',operations:[{...deletion,expectedPreviewSha256:preview.previewSha256}]};
  const mutable=request(session,'mutated-delete',clone(action)),preparing=api.prepareHistoryAction(session,mutable);
  mutable.action.operations[0].displayId='display:other';
  await assert.rejects(preparing,/changed|stale/i);
  assert.deepEqual((await api.loadWorkspaceSession('independent:race')).workspace,initial);
  const old=await api.prepareHistoryAction(session,request(session,'old-delete',action));
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(initial.records[0]),fields:{name:'其他入口更新'}}};
  session=await act(api,session,'newer-rename',{kind:'edit',operations:[rename]});
  const expected=clone(initial);expected.records[0].fields.name='其他入口更新';expected.records[0].revision=1;
  await assert.rejects(api.commitHistoryAction(session,old),/stale|changed/i);
  assert.deepEqual((await api.loadWorkspaceSession('independent:race')).workspace,expected);
});

test('layer deletion preview stays immutable while the authoritative CAS is waiting',async()=>{
  let entered,release;
  const started=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const inner=commands.createInMemoryWorkspaceHistoryStore();
  const store={read:id=>inner.read(id),create:(id,serialized)=>inner.create(id,serialized),
    compareAndSwap:async input=>{entered();await gate;return inner.compareAndSwap(input);}};
  const initial=workspace(),api=commands.createWorkspaceHistoryApi(store),session=await api.startWorkspaceSession('independent:cas',initial);
  const preview=await commands.previewRelationLayerDeletion(initial,deletion);
  const action={kind:'edit',operations:[{...deletion,expectedPreviewSha256:preview.previewSha256}]};
  const plan=await api.prepareHistoryAction(session,request(session,'delete-once',action));
  const pending=api.commitHistoryAction(session,plan);await started;
  try{
    assert.throws(()=>{plan.action.operations[0].displayId='display:other';},TypeError);
    assert.throws(()=>{plan.action.operations[0].expectedPreviewSha256='0'.repeat(64);},TypeError);
    assert.throws(()=>{plan.changes[0].after.value.authoredDisplay.relationDisplays=[];},TypeError);
  }finally{release();}
  const result=await pending;assert.deepEqual(result.session.workspace,expectedDelete(initial));
  assert.equal(result.receipt.requestId,'delete-once');assert.equal(result.receipt.replayed,false);
  assert.deepEqual(initial,workspace());
});
