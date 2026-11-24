import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
const operation={type:'relation.layer.delete',viewId:'view:layers',displayId:'display:letter:letters',expectedRelationRevision:0};
async function workspace({shared=true,pending=false}={}){
  const value=clone(fixture);value.formatVersion='0.5.2';value.exchange={format:'mailuo-exchange',version:1};
  value.schema.relationTypes[0].id='history.rel.correspondence';value.relations[0].typeId='history.rel.correspondence';
  value.views[1].authoredDisplay={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  if(!shared)value.views[0].authoredDisplay.relationDisplays.pop();
  value.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[
    {displayId:'display:letter:letters',style:{color:'#123456'},branches:[{branchId:'recipient',style:{name:'收信'}}]},
    ...(shared?[{displayId:'display:letter:people',style:{color:'#654321'}}]:[])]}};
  value.sources.push({id:'source:extra',title:'补充来源'});
  value.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'source-reference-list'});
  value.relations[0].fields.source_ids=['source:letter','source:extra'];
  value.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'证据'}]}];
  value.citations=[{id:'citation:r',target:{kind:'relation',id:'relation:letter'},
    locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'证据'},status:'unverified'}];
  if(pending)value.schema.relationTypes[0].roles.recipient.min=1;
  const result=await migrateWorkspaceV2ToV3(value);
  result.views[0].authoredDisplay.layers.forEach((layer,index)=>{
    layer.mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:index===0?0:-5.5};
  });
  return result;
}
function expectedDeleted(before,shared){
  const expected=clone(before),view=expected.views[0];
  view.authoredDisplay.relationDisplays=view.authoredDisplay.relationDisplays.filter(item=>item.id!=='display:letter:letters');
  view.authoredStyles.edge.displays=view.authoredStyles.edge.displays.filter(item=>item.displayId!=='display:letter:letters');
  if(!shared){expected.relations=[];expected.citations=[];}
  return expected;
}
async function summary(before,op=operation){
  const result=await commands.prepareVersionedWorkspaceBatch(before,[op],{preview:true});
  assert.equal(result.relationDeletionPreviews?.length,1);
  return result.relationDeletionPreviews[0];
}
async function act(api,session,id,action){
  const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};
  return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
}

for(const shared of [true,false])test(`layer deletion ${shared?'preserves shared relation':'removes unique relation and citation'} with bound preview and reversible CLI forwarding`,async()=>{
  const before=await workspace({shared}),original=clone(before),expected=expectedDeleted(before,shared);
  const preview=await summary(before);
  assert.equal(preview.canCommit,true,JSON.stringify(preview.blockers));
  assert.equal(preview.mode,shared?'remove-layer-displays':'delete-relation');
  assert.deepEqual(preview.citations.map(item=>[item.citationId,item.action]),[['citation:r',shared?'retain':'remove']]);
  assert.deepEqual(preview.preservedSources.map(item=>item.id),['source:letter','source:extra']);
  assert.deepEqual(before,original);
  await assert.rejects(commands.prepareVersionedWorkspaceBatch(before,[operation]),/digest/i);
  const withToken={...operation,expectedPreviewSha256:preview.previewSha256};
  await assert.rejects(commands.prepareVersionedWorkspaceBatch(before,[{...withToken,displayId:'wrong'}]),/stale|preview/i);
  const direct=await commands.prepareVersionedWorkspaceBatch(before,[withToken]);
  const cli=await prepareAnyWorkspaceBatch(before,[withToken]);
  assert.deepEqual(direct.workspace,expected);assert.deepEqual(cli.workspace,expected);
  assert.deepEqual(direct.relationDeletionPreviews[0],{...preview,operation:withToken});
  assert.equal(direct.history.format,'mailuo-relation-layer-deletion-history');
  const undo={type:'relation.layer.restore',direction:'undo',history:direct.history};
  const redo={type:'relation.layer.restore',direction:'redo',history:direct.history};
  assert.deepEqual((await commands.prepareVersionedWorkspaceBatch(expected,[undo])).workspace,before);
  assert.deepEqual((await prepareAnyWorkspaceBatch(before,[redo])).workspace,expected);
  const stale=clone(expected);stale.views[0].label='变更后';
  await assert.rejects(commands.prepareVersionedWorkspaceBatch(stale,[undo]),/stale|changed/i);
  assert.deepEqual(before,original);
});

test('a blocked relation deletion preview preserves the workspace and exposes blockers',async()=>{
  const before=await workspace();before.extension={target:'display:letter:letters'};
  const original=clone(before),result=await commands.prepareVersionedWorkspaceBatch(before,[operation],{preview:true});
  assert.equal(result.blocked,true);assert.equal(result.relationDeletionPreviews[0].canCommit,false);
  assert.ok(result.relationDeletionPreviews[0].blockers.some(item=>item.kind==='opaque-resource'));
  assert.deepEqual(result.workspace,original);assert.deepEqual(before,original);
});

test('pending relationship evidence and depth survive deletion and interleaved unified undo and redo',async()=>{
  const original=await workspace({pending:true}),remove={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const pending=(await commands.stageNodeDeletionV3(original,await commands.previewNodeDeletionV3(original,remove))).workspace;
  assert.equal(pending.relations[0].mailuoRelationCompletion.status,'incomplete');
  const api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('history:layer',pending);
  const rename={type:'record.upsert',expectedRevision:0,value:{...clone(pending.records[0]),fields:{name:'甲修订'}}};
  const renamed=clone(pending);renamed.records[0].fields.name='甲修订';renamed.records[0].revision=1;
  session=await act(api,session,'rename',{kind:'edit',operations:[rename]});assert.deepEqual(session.workspace,renamed);
  const deletion={...operation,expectedRelationRevision:1},preview=await summary(renamed,deletion);
  assert.equal(preview.mode,'remove-layer-displays');
  const deleted=expectedDeleted(renamed,true);
  session=await act(api,session,'delete',{kind:'edit',operations:[{...deletion,expectedPreviewSha256:preview.previewSha256}]});
  assert.deepEqual(session.workspace,deleted);
  const move={type:'view.edit',viewId:'view:layers',operations:[{type:'node-displays.position',layerId:'layer:letters',
    items:[{id:'node:a:letters',position:{x:45,y:30}}]}]};
  const moved=clone(deleted),node=moved.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters');
  node.position={x:45,y:30};node.fixed=true;
  session=await act(api,session,'move',{kind:'edit',operations:[move]});assert.deepEqual(session.workspace,moved);
  session=await act(api,session,'undo-move',{kind:'undo'});assert.deepEqual(session.workspace,deleted);
  session=await act(api,session,'undo-delete',{kind:'undo'});assert.deepEqual(session.workspace,renamed);
  session=await act(api,session,'undo-rename',{kind:'undo'});assert.deepEqual(session.workspace,pending);
  session=await act(api,session,'redo-rename',{kind:'redo'});assert.deepEqual(session.workspace,renamed);
  session=await act(api,session,'redo-delete',{kind:'redo'});assert.deepEqual(session.workspace,deleted);
  session=await act(api,session,'redo-move',{kind:'redo'});assert.deepEqual(session.workspace,moved);
  assert.deepEqual(moved.citations,pending.citations);assert.deepEqual(moved.sources,pending.sources);
  assert.deepEqual(moved.views[0].authoredDisplay.layers,pending.views[0].authoredDisplay.layers);
  assert.equal(moved.relations[0].mailuoRelationCompletion.status,'incomplete');
});
