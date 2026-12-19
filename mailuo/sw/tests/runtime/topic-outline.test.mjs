import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2,decodeWorkspaceV3,importPack} from '../../dist/package-io/src/index.js';
import {applyTopicOutline} from '../../dist/workspace-commands/src/topic-outline.js';
import {createWorkspaceHistoryApi,prepareVersionedWorkspaceBatch,workspaceCommandRegistry} from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
function empty(version='0.5.3'){
  return {format:'mailuo-workspace',formatVersion:version,id:'outline',
    ...(version==='0.5.1'?{}:{exchange:{format:'mailuo-exchange',version:1}}),
    schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[]};
}
function layered(version='0.5.3'){
  const value=clone(fixture);value.id='outline';value.formatVersion=version;
  if(version!=='0.5.1')value.exchange={format:'mailuo-exchange',version:1};
  return value;
}
const makeItems=()=>[
  {name:'  相同  ',recordId:'record:1',nodeId:'node:1',depth:0},
  {name:'子项',recordId:'record:2',nodeId:'node:2',depth:1},
  {name:'细节',recordId:'record:3',nodeId:'node:3',depth:2},
  {name:'另一子项',recordId:'record:4',nodeId:'node:4',depth:1},
  {name:'相同',recordId:'record:5',nodeId:'node:5',depth:0},
  {name:'末项',recordId:'record:6',nodeId:'node:6',depth:1},
];
const command=(extra={})=>({type:'topic.outline',viewId:'default',parentId:null,typeId:'record.default.outline',layerId:'layer:new',items:makeItems(),...extra});
const config=workspace=>workspace.views[0].authoredDisplay;
const parents=nodes=>nodes.map(node=>node.mailuoParentDisplayId??null);
async function decode(workspace){
  if(workspace.formatVersion==='0.5.1')return importPack(workspace);
  return (workspace.formatVersion==='0.5.2'?decodeWorkspaceV2:decodeWorkspaceV3)(JSON.stringify(workspace));
}

test('an empty project creates an ordered forest and one quick-record type in every supported format',async()=>{
  for(const version of ['0.5.1','0.5.2','0.5.3']){
    const before=empty(version),snapshot=clone(before),result=await prepareVersionedWorkspaceBatch(before,[command()]);
    assert.deepEqual(before,snapshot);
    assert.deepEqual(result.changes,[{kind:'topic.outline',viewId:'default'}]);
    const workspace=result.workspace,nodes=config(workspace).nodeDisplays;
    assert.deepEqual(nodes.map(node=>node.id),makeItems().map(item=>item.nodeId));
    assert.deepEqual(parents(nodes),[null,'node:1','node:2','node:1',null,'node:5']);
    assert.deepEqual(workspace.records.map(record=>record.fields.name),['相同','子项','细节','另一子项','相同','末项']);
    assert.deepEqual(workspace.records.map(record=>record.typeId),Array(6).fill('record.default.outline'));
    assert.equal(workspace.schema.recordTypes.length,1);
    assert.notEqual(nodes[0].entityId,nodes[4].entityId);
    assert.deepEqual(workspace.relations,[]);assert.deepEqual(workspace.sources,[]);
    assert.deepEqual(config(workspace).relationDisplays,[]);assert.equal(config(workspace).transitions,undefined);
    assert.ok(nodes.every(node=>!Object.hasOwn(node,'fixed')&&!Object.hasOwn(node,'position')));
    await decode(workspace);
  }
});

test('an existing empty manual layer retains its own settings and receives readable positions',async()=>{
  const before=empty();before.views=[{id:'default',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
    layers:[{id:'kept-layer',name:'已有图层',visible:false,mailuoLayoutMode:'manual',extension:{keep:true}}],
    nodeDisplays:[],relationDisplays:[],extension:{keep:['data']}}}];
  const saved=clone(before),output=(await prepareVersionedWorkspaceBatch(before,[command({layerId:'kept-layer'})])).workspace;
  assert.deepEqual(before,saved);
  assert.deepEqual(config(output).layers,saved.views[0].authoredDisplay.layers);
  assert.deepEqual(config(output).extension,{keep:['data']});
  assert.deepEqual(config(output).nodeDisplays.map(node=>node.position),[
    {x:0,y:0},{x:150,y:78},{x:300,y:156},{x:150,y:234},{x:0,y:312},{x:150,y:390}]);
  assert.ok(config(output).nodeDisplays.every(node=>node.fixed===true));
  await decode(output);
});

test('attaching to a folded parent opens only its path and preserves unrelated data and manual coordinates',async()=>{
  const before=layered(),c=config(before),[a,b]=c.nodeDisplays;
  b.mailuoParentDisplayId=a.id;a.mailuoCollapsed=true;b.mailuoCollapsed=true;
  c.nodeDisplays.push({id:'node:existing-child',entityId:'person:a',layerId:'layer:letters',
    mailuoParentDisplayId:b.id,position:{x:260,y:20},fixed:true});
  c.transitions=[{id:'route:existing',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  c.layers[1].mailuoLayoutMode='manual';delete c.nodeDisplays[2].position;
  c.layers[0].visible=false;
  const snapshot=clone(before),cmd=command({viewId:'view:layers',parentId:b.id,layerId:'layer:letters'});
  const after=(await prepareVersionedWorkspaceBatch(before,[cmd])).workspace;
  assert.deepEqual(before,snapshot);
  for(const key of ['relations','sources'])assert.deepEqual(after[key],snapshot[key]);
  assert.deepEqual(after.views[1],snapshot.views[1]);
  assert.deepEqual(config(after).layers,snapshot.views[0].authoredDisplay.layers);
  assert.deepEqual(config(after).relationDisplays,snapshot.views[0].authoredDisplay.relationDisplays);
  assert.deepEqual(config(after).transitions,snapshot.views[0].authoredDisplay.transitions);
  assert.deepEqual(config(after).extension,snapshot.views[0].authoredDisplay.extension);
  for(const node of snapshot.views[0].authoredDisplay.nodeDisplays){
    const out=config(after).nodeDisplays.find(item=>item.id===node.id);
    const expected=clone(node);if(node.id===a.id||node.id===b.id)delete expected.mailuoCollapsed;
    assert.deepEqual(out,expected);
  }
  const added=config(after).nodeDisplays.slice(-6);
  assert.deepEqual(parents(added),[b.id,'node:1','node:2','node:1',b.id,'node:5']);
  assert.ok(added.every(node=>node.fixed&&node.position));
  const first=added[0],child=added[1];
  assert.equal(child.position.x,first.position.x+150);
  assert.equal(new Set(added.map(node=>JSON.stringify(node.position))).size,added.length);
  await decode(after);
});

test('automatic layers retain their layout settings and reuse the existing safe default type',async()=>{
  const before=layered(),c=config(before);c.layers[0].mailuoLayoutMode='auto';
  before.schema.recordTypes.push({id:'record.default.previous',label:'默认空类型',version:1,
    fields:[{id:'name',label:'名称',dataType:'string'}]});
  const result=(await prepareVersionedWorkspaceBatch(before,[command({viewId:'view:layers',parentId:'node:a:letters',
    layerId:'layer:letters',typeId:'fixture.person'})])).workspace;
  assert.equal(result.schema.recordTypes.length,before.schema.recordTypes.length);
  assert.deepEqual(result.records.slice(-6).map(record=>record.typeId),Array(6).fill('record.default.previous'));
  assert.deepEqual(config(result).nodeDisplays.slice(0,c.nodeDisplays.length),c.nodeDisplays);
  assert.ok(config(result).nodeDisplays.slice(-6).every(node=>!Object.hasOwn(node,'position')&&!Object.hasOwn(node,'fixed')));
});

test('malformed outlines, stale or mismatched targets and reserved IDs are rejected atomically',async()=>{
  const before=layered();before.extension={reservation:'node:reserved'};
  const snapshot=clone(before),base=command({viewId:'view:layers',parentId:'node:a:letters',layerId:'layer:letters'});
  const bad=[
    {...base,unknown:true},{...base,items:[]},{...base,items:null},{...base,typeId:'bad type'},
    {...base,typeId:'fixture.person'},
    {...base,parentId:null},{...base,parentId:'missing'},{...base,parentId:'node:a:people'},
    {...base,layerId:'missing'},{...base,viewId:'missing'},{...base,parentId:undefined},
    {...base,items:[{...base.items[0],extra:'x'}]},
    {...base,items:[{...base.items[0],name:' '}]},
    {...base,items:[{...base.items[0],depth:1}]},
    {...base,items:[base.items[0],{...base.items[1],depth:2}]},
    {...base,items:[{...base.items[0],depth:-1}]},
    {...base,items:[{...base.items[0],depth:0.5}]},
    {...base,items:[{...base.items[0],recordId:'person:a'}]},
    {...base,items:[{...base.items[0],nodeId:'node:a:letters'}]},
    {...base,items:[{...base.items[0],nodeId:'node:reserved'}]},
    {...base,items:[base.items[0],{...base.items[1],recordId:base.items[0].recordId}]},
    {...base,items:[base.items[0],{...base.items[1],nodeId:base.items[0].nodeId}]},
  ];
  for(const operation of bad)await assert.rejects(prepareVersionedWorkspaceBatch(before,[operation]),JSON.stringify(operation));
  await assert.rejects(prepareVersionedWorkspaceBatch(before,[base,{type:'source.upsert',value:{id:'extra'}}]),/单独提交/);
  assert.deepEqual(before,snapshot);
  const blank=empty();blank.extension={reserved:'layer:new'};
  await assert.rejects(prepareVersionedWorkspaceBatch(blank,[command()]),/标识/);
  const unavailable=empty();unavailable.views=[{id:'default',positions:{},authoredDisplay:{format:'other'}}];
  await assert.rejects(prepareVersionedWorkspaceBatch(unavailable,[command()]),/图层/);
});

test('a large outline uses one manual placement pass and has no fixed candidate-grid limit',()=>{
  const before=layered(),count=10001;
  const items=Array.from({length:count},(_,index)=>({name:'节点',recordId:`large:r:${index}`,nodeId:`large:n:${index}`,depth:0}));
  const output=applyTopicOutline(before,command({viewId:'view:layers',layerId:'layer:letters',parentId:'node:a:letters',items}));
  const added=config(output).nodeDisplays.slice(-count);
  assert.equal(added.length,count);
  assert.equal(added[0].mailuoParentDisplayId,'node:a:letters');
  assert.equal(new Set(added.map(node=>JSON.stringify(node.position))).size,count);
  assert.ok(added.every(node=>Math.abs(node.position.x-config(before).nodeDisplays[0].position.x)===150));
  assert.deepEqual(config(output).nodeDisplays.slice(0,4),config(before).nodeDisplays);
  const again=applyTopicOutline(output,command({viewId:'view:layers',layerId:'layer:letters',parentId:'node:a:letters',
    items:[{name:'追加',recordId:'large:later-record',nodeId:'large:later-node',depth:0}]}));
  assert.ok(config(again).nodeDisplays.at(-1).position);
});

test('one history action produces one receipt, retries safely, and round-trips through undo and redo',async()=>{
  const initial=empty(),api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('outline',initial);
  const request={workspaceId:'outline',expectedRevision:session.revision,requestId:'outline:one',action:{kind:'edit',operations:[command()]}};
  const prepared=await api.prepareHistoryAction(session,request),committed=await api.commitHistoryAction(session,prepared);
  assert.deepEqual(committed.receipt,{requestId:'outline:one',committedRevision:1,replayed:false});
  session=committed.session;const created=clone(session.workspace);
  const retry=await api.commitHistoryAction(session,prepared);
  assert.deepEqual(retry.receipt,{requestId:'outline:one',committedRevision:1,replayed:true});
  assert.deepEqual(retry.session.workspace,created);
  session=await api.restoreWorkspaceSession(api.serializeWorkspaceSession(session));
  async function act(requestId,kind){
    const next={workspaceId:'outline',expectedRevision:session.revision,requestId,action:{kind}};
    return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,next))).session;
  }
  session=await act('undo','undo');assert.deepEqual(session.workspace,initial);
  session=await act('redo','redo');assert.deepEqual(session.workspace,created);
  assert.deepEqual((await decodeWorkspaceV3(JSON.stringify(created))).raw,created);
});

test('undo restores folded ancestors and redo restores the whole attached forest',async()=>{
  const initial=layered(),c=config(initial),[a,b]=c.nodeDisplays;
  b.mailuoParentDisplayId=a.id;a.mailuoCollapsed=true;b.mailuoCollapsed=true;
  c.nodeDisplays.push({id:'node:existing-child',entityId:'person:a',layerId:'layer:letters',
    mailuoParentDisplayId:b.id,position:{x:260,y:20}});
  const api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('outline',initial);
  const op=command({viewId:'view:layers',parentId:b.id,layerId:'layer:letters'});
  async function act(requestId,action){
    const request={workspaceId:'outline',expectedRevision:session.revision,requestId,action};
    return (await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
  }
  session=await act('create',{kind:'edit',operations:[op]});
  const created=clone(session.workspace);
  assert.equal(config(created).nodeDisplays[0].mailuoCollapsed,undefined);
  assert.equal(config(created).nodeDisplays[1].mailuoCollapsed,undefined);
  session=await act('undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
  session=await act('redo',{kind:'redo'});assert.deepEqual(session.workspace,created);
});

test('the workspace registry describes the strict outline command',()=>{
  const input=workspaceCommandRegistry['topic.outline'].input;
  assert.deepEqual(input.required,['type','viewId','parentId','typeId','layerId','items']);
  assert.equal(input.additionalProperties,false);
  assert.equal(input.properties.items.items.additionalProperties,false);
});
