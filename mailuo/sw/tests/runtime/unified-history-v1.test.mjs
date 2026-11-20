import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
const viewMove={type:'view.edit',viewId:'view:layers',operations:[{type:'node-displays.position',layerId:'layer:letters',
  items:[{id:'node:a:letters',position:{x:45,y:30}}]}]};
function legacy(){
  const workspace=clone(fixture);
  workspace.records[0].legacyMetadata={review:{state:'kept'}};
  workspace.views[0].authoredDisplay.nodeDisplays[0].position.pressure=0.6;
  workspace.sourceVersions=[{sourceId:'source:letter',vendorResource:{page:'p1'}}];
  workspace.citations=[{id:'citation:legacy',target:{kind:'relation',id:'relation:letter'},vendorLocator:{page:'p1'}}];
  workspace.exchange={vendorOpaque:['must','remain']};
  workspace.otherExtension={unrecognized:{order:[3,2,1]}};
  return workspace;
}
async function apply(api,session,id,action){
  const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:id,action};
  return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
}

test('legacy operations preserve metadata, unknown exchange and evidence without migration',async()=>{
  const initial=legacy(),rename={type:'record.upsert',expectedRevision:0,
    value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'甲修订'}}};
  const renamed=clone(initial);renamed.records[0].fields.name='甲修订';renamed.records[0].revision=1;
  const moved=clone(renamed),node=moved.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters');
  node.position={x:45,y:30,pressure:0.6};node.fixed=true;
  const batch=await commands.prepareVersionedWorkspaceBatch(initial,[rename]);
  assert.deepEqual(batch.workspace,renamed);
  const changed=await commands.prepareVersionedWorkspaceBatch(renamed,[viewMove]);
  assert.deepEqual(changed.workspace,moved);
  const api=commands.createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession('legacy',initial);
  session=await apply(api,session,'rename',{kind:'edit',operations:[rename]});
  assert.deepEqual(session.workspace,renamed);
  session=await apply(api,session,'move',{kind:'edit',operations:[viewMove]});
  assert.deepEqual(session.workspace,moved);
  session=await apply(api,session,'undo-move',{kind:'undo'});assert.deepEqual(session.workspace,renamed);
  session=await apply(api,session,'undo-rename',{kind:'undo'});assert.deepEqual(session.workspace,initial);
  session=await apply(api,session,'redo-rename',{kind:'redo'});assert.deepEqual(session.workspace,renamed);
  session=await apply(api,session,'redo-move',{kind:'redo'});assert.deepEqual(session.workspace,moved);
  assert.equal(session.workspace.formatVersion,'0.5.1');assert.deepEqual(initial,legacy());
});

test('a new empty legacy session edits and undoes without a version upgrade',async()=>{
  const initial=legacy();initial.records=[];initial.relations=[];initial.sources=[];initial.views=[];
  delete initial.sourceVersions;delete initial.citations;
  const api=commands.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('empty',initial);
  const create={type:'record.upsert',value:{id:'person:new',typeId:'fixture.person',schemaVersion:1,fields:{name:'新人'}}};
  const expected=clone(initial);expected.records.push({...clone(create.value),revision:1});
  session=await apply(api,session,'create',{kind:'edit',operations:[create]});assert.deepEqual(session.workspace,expected);
  session=await apply(api,session,'undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
});
