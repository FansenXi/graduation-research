import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi,prepareVersionedWorkspaceBatch as prepare,workspaceCommandRegistry,
  workspaceV2CommandRegistry,workspaceV3CommandRegistry} from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
const sourceVersions=[
  {sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'序😀甲\n复😀甲',pageExtra:{keep:true}}],versionExtra:[1,null]},
  {sourceId:'source:compare',versionId:'v2',pages:[{pageId:'p2',text:'他论：😀甲'}]},
];
const locator=(extra={})=>({sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:1,end:3,rangeExtra:'keep'},
  excerpt:'😀甲',locatorExtra:{keep:[1,null]},...extra});
const quotes=()=>[
  {id:'citation:new:1',locator:locator()},
  {id:'citation:new:2',locator:locator({range:{start:5,end:7}})},
  {id:'citation:new:3',locator:locator({sourceId:'source:compare',versionId:'v2',pageId:'p2',range:{start:3,end:5}})},
];
const command=(extra={})=>({type:'topic.extract',viewId:'default',layerId:'layer:new',parentId:null,
  recordId:'record:new',nodeId:'node:new',typeId:'record.default.extract',name:'  资料对照  ',quotes:quotes(),...extra});
function empty(version='0.5.3'){
  return {format:'mailuo-workspace',formatVersion:version,id:'extract',
    ...(version==='0.5.1'?{}:{exchange:{format:'mailuo-exchange',version:1,extra:{keep:true}}}),
    schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],
    sources:[{id:'source:letter',title:'资料一'},{id:'source:compare',title:'资料二'}],
    sourceVersions:clone(sourceVersions),views:[],opaque:{keep:[1,null]}};
}
function layered(){
  const value=clone(fixture);value.formatVersion='0.5.3';value.exchange={format:'mailuo-exchange',version:1};
  value.sources.push({id:'source:compare',title:'资料二'});value.sourceVersions=clone(sourceVersions);
  value.citations=[{id:'citation:old',target:{kind:'record',id:'person:a'},locator:locator(),originalLocator:locator(),
    status:'unverified',extra:{keep:[null,1]}}];
  const config=value.views[0].authoredDisplay;
  config.nodeDisplays[1].mailuoParentDisplayId='node:a:letters';config.nodeDisplays[0].mailuoCollapsed=true;
  config.transitions=[{id:'route:existing',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  return value;
}
const config=workspace=>workspace.views[0].authoredDisplay;
const target={viewId:'view:layers',layerId:'layer:letters'};

test('one extraction creates a default record and display with exact quotations across sources',async()=>{
  for(const version of ['0.5.2','0.5.3']){
    const before=empty(version),saved=clone(before),note='  对照资料\n\n保留原段落  ';
    const result=await prepare(before,[command({note})]),after=result.workspace;
    assert.deepEqual(before,saved);
    assert.deepEqual(result.changes,[{kind:'topic.extract',viewId:'default'}]);
    assert.equal(after.records.length,1);assert.equal(after.records[0].id,'record:new');
    assert.equal(after.records[0].fields.name,'资料对照');assert.equal(after.records[0].mailuoNote,note);
    assert.equal(after.records[0].typeId,'record.default.extract');assert.equal(after.records[0].revision,1);
    assert.equal(after.schema.recordTypes.length,1);
    assert.equal(config(after).nodeDisplays.length,1);
    assert.deepEqual(config(after).nodeDisplays[0],{id:'node:new',entityId:'record:new',layerId:'layer:new'});
    assert.deepEqual(after.citations.map(item=>item.id),quotes().map(item=>item.id));
    for(const [index,citation] of after.citations.entries()){
      assert.deepEqual(citation.target,{kind:'record',id:'record:new'});
      assert.deepEqual(citation.locator,quotes()[index].locator);
      assert.deepEqual(citation.originalLocator,quotes()[index].locator);
      assert.equal(citation.status,'unverified');assert.equal(citation.history,undefined);
    }
    assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.sources,before.sources);
    assert.deepEqual(after.opaque,before.opaque);assert.deepEqual(after.relations,[]);
    assert.deepEqual(config(after).relationDisplays,[]);assert.equal(config(after).transitions,undefined);
    assert.deepEqual((await (version==='0.5.2'?decodeWorkspaceV2:decodeWorkspaceV3)(JSON.stringify(after))).raw,after);
  }
});

test('an existing layer accepts a root or a same-layer parent and preserves relations and unknown data',async()=>{
  for(const parentId of [null,'node:a:letters']){
    const before=layered(),saved=clone(before),after=(await prepare(before,[command({...target,parentId,note:''})])).workspace;
    assert.deepEqual(before,saved);
    assert.equal(after.records.at(-1).mailuoNote,undefined);
    assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.sources,before.sources);
    assert.deepEqual(after.sourceVersions,before.sourceVersions);assert.deepEqual(after.views[1],before.views[1]);
    assert.deepEqual(after.citations[0],before.citations[0]);
    assert.deepEqual(config(after).layers,config(before).layers);
    assert.deepEqual(config(after).relationDisplays,config(before).relationDisplays);
    assert.deepEqual(config(after).transitions,config(before).transitions);
    assert.deepEqual(config(after).extension,config(before).extension);
    const oldNodes=clone(config(before).nodeDisplays);
    if(parentId)delete oldNodes[0].mailuoCollapsed;
    assert.deepEqual(config(after).nodeDisplays.slice(0,oldNodes.length),oldNodes);
    const added=config(after).nodeDisplays.at(-1);
    assert.equal(added.entityId,'record:new');assert.equal(added.layerId,'layer:letters');
    assert.equal(added.mailuoParentDisplayId??null,parentId);
    assert.equal(added.fixed,true);assert.ok(Number.isFinite(added.position.x)&&Number.isFinite(added.position.y));
    if(parentId)assert.equal(Math.abs(added.position.x-oldNodes[0].position.x),150);
    else assert.ok(added.position.y>20);
    await decodeWorkspaceV3(JSON.stringify(after));
  }
});

test('invalid operations, targets, citation identities and locations fail without changing the input',async()=>{
  const before=layered();before.extension.citationReservation='citation:reserved';
  const saved=clone(before),base=command({...target,parentId:'node:a:letters'}),q=quotes();
  const invalid=[
    {...base,extra:true},{...base,note:null},{...base,note:3},{...base,quotes:[]},{...base,quotes:null},
    {...base,quotes:[{...q[0],extra:true}]},{...base,quotes:[{id:' ',locator:q[0].locator}]},
    {...base,name:' '},{...base,typeId:'bad type'},{...base,viewId:'missing'},
    {...base,layerId:'missing'},{...base,parentId:'missing'},{...base,parentId:'node:a:people'},
    {...base,recordId:'person:a'},{...base,nodeId:'node:a:letters'},
    {...base,quotes:[q[0],{...q[1],id:q[0].id}]},
    {...base,quotes:[q[0],{id:'different',locator:locator({range:{start:1,end:3,other:'metadata'}})}]},
    {...base,quotes:[{...q[0],id:'citation:old'}]},{...base,quotes:[{...q[0],id:'citation:reserved'}]},
    {...base,quotes:[{...q[0],locator:locator({sourceId:'missing'})}]},
    {...base,quotes:[{...q[0],locator:locator({versionId:'missing'})}]},
    {...base,quotes:[{...q[0],locator:locator({pageId:'missing'})}]},
    {...base,quotes:[{...q[0],locator:locator({range:null})}]},
    {...base,quotes:[{...q[0],locator:locator({range:{start:0,end:2}})}]},
    {...base,quotes:[{...q[0],locator:locator({range:{start:5,end:8}})}]},
    {...base,quotes:[{...q[0],locator:locator({excerpt:'different'})}]},
  ];
  for(const operation of invalid)await assert.rejects(prepare(before,[operation]),JSON.stringify(operation));
  await assert.rejects(prepare(before,[base,{type:'source.upsert',value:{id:'other'}}]),/单独提交/);
  assert.deepEqual(before,saved);

  const noText=empty();delete noText.sourceVersions[0].pages[0].text;
  await assert.rejects(prepare(noText,[command()]),/正文不可用/);
  const legacy=empty('0.5.1');
  await assert.rejects(prepare(legacy,[command()]),/0\.5\.2 或 0\.5\.3/);
  const badLayerId=empty();badLayerId.opaque.reserved='layer:new';
  await assert.rejects(prepare(badLayerId,[command()]),/标识/);
  await assert.rejects(prepare(before,[{type:'topic.outline',...target,parentId:null,typeId:'record.default.extract',
    items:[{name:'主题',recordId:'record:new',nodeId:'node:new',depth:0}]}]),/父主题/);
});

test('one history edit is atomic, retryable and survives serialization, undo and redo',async()=>{
  const initial=layered(),saved=clone(initial),api=createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession('extract',initial);
  const fail={workspaceId:'extract',expectedRevision:session.revision,requestId:'bad',action:{kind:'edit',operations:[
    command({...target,parentId:'node:a:letters',quotes:[{...quotes()[0],locator:locator({excerpt:'wrong'})}]}),
  ]}};
  await assert.rejects(api.prepareHistoryAction(session,fail),/原文/);
  assert.deepEqual(session.workspace,saved);assert.equal(session.revision,0);
  const request={workspaceId:'extract',expectedRevision:session.revision,requestId:'one',action:{kind:'edit',operations:[
    command({...target,parentId:'node:a:letters',note:'  观察\n\n推测  '}),
  ]}};
  const plan=await api.prepareHistoryAction(session,request),committed=await api.commitHistoryAction(session,plan);
  assert.deepEqual(committed.receipt,{requestId:'one',committedRevision:1,replayed:false});
  session=committed.session;const created=clone(session.workspace);
  const retry=await api.commitHistoryAction(session,plan);
  assert.deepEqual(retry.receipt,{requestId:'one',committedRevision:1,replayed:true});
  assert.deepEqual(retry.session.workspace,created);
  session=await api.restoreWorkspaceSession(api.serializeWorkspaceSession(session));
  async function act(requestId,kind){
    const action={workspaceId:'extract',expectedRevision:session.revision,requestId,action:{kind}};
    session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,action))).session;
  }
  await act('undo','undo');assert.deepEqual(session.workspace,saved);
  await act('redo','redo');assert.deepEqual(session.workspace,created);
  assert.deepEqual((await decodeWorkspaceV3(JSON.stringify(created))).raw,created);
});

test('V2 history undoes and redoes the record, display and citations together',async()=>{
  const initial=empty('0.5.2'),api=createWorkspaceHistoryApi();
  let session=await api.startWorkspaceSession('extract-v2',initial);
  async function act(requestId,action){
    const request={workspaceId:'extract-v2',expectedRevision:session.revision,requestId,action};
    session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
  }
  await act('create',{kind:'edit',operations:[command()]});
  const created=clone(session.workspace);assert.equal(created.citations.length,3);
  await act('undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
  await act('redo',{kind:'redo'});assert.deepEqual(session.workspace,created);
});

test('the versioned command registries describe the strict extraction contract',()=>{
  assert.equal(workspaceCommandRegistry['topic.extract'],undefined);
  assert.equal(workspaceV2CommandRegistry['topic.extract'],workspaceV3CommandRegistry['topic.extract']);
  const input=workspaceV3CommandRegistry['topic.extract'].input;
  assert.deepEqual(input.required,['type','viewId','layerId','parentId','recordId','nodeId','typeId','name','quotes']);
  assert.equal(input.additionalProperties,false);assert.equal(input.properties.quotes.minItems,1);
  assert.equal(input.properties.quotes.items.additionalProperties,false);
  assert.deepEqual(input.properties.quotes.items.properties.locator.required,['sourceId','versionId','pageId','range','excerpt']);
  assert.equal(input.properties.note.type,'string');
});
