import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalProjectAuthority,offsetMatchesFocus} from '../../tools/local-project-authority.mjs';
import {readFrame} from '../../tools/history-journal.mjs';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {encodeProject,decodeProject} from '../../dist/project-files/src/project-codec.js';

async function setup(t,modify=()=>{}){
  const old=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  old.formatVersion='0.5.2';old.exchange={format:'mailuo-exchange',version:1};
  const workspace=await migrateWorkspaceV2ToV3(old),config=workspace.views[0].authoredDisplay;
  for(const [i,layer] of config.layers.entries()){
    layer.mailuoLayoutMode='manual';layer.mailuoLayerSpace={format:'mailuo-authored-layer-space',version:1,scale:.04,originX:i,originY:0,extra:'保留'};
  }
  for(const [i,node] of config.nodeDisplays.entries()){node.position={x:i*30,y:i*20,extra:{index:i}};node.fixed=true;node.opaque={unchanged:i};}
  workspace.opaque={marker:'未知字段'};modify(workspace);
  const data=Buffer.from(JSON.stringify(workspace)),manifest={format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'位移',resources:[{kind:'workspace',path:'workspace.json',size:data.length,sha256:createHash('sha256').update(data).digest('hex')}]};
  const bytes=await encodeProject({manifest,resources:new Map([['workspace.json',data]])}),directory=await mkdtemp(join(tmpdir(),'mailuo-offset-small-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(directory),opened=await authority.open(bytes);
  return {directory,authority,opened,workspace};
}
function items(workspace,ids){return ids.map(id=>{const node=workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.id===id);return {node,position:{x:node.position.x,y:node.position.y}};});}
async function apply(s,revision,intent){
  const requestId=randomUUID(),plan=await s.authority.previewPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:revision,requestId,intent});
  assert.deepEqual(plan.requiresConfirmation,[]);
  const request={expectedRevision:revision,requestId,intent:plan.intent,previewId:plan.previewId};
  return s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,request);
}
async function action(s,number){
  const root=join(s.directory,s.opened.sessionId,'history'),read=n=>readFile(join(root,String(n).padStart(16,'0')+'.json'));
  const frame=await readFrame(number,read),state=JSON.parse(frame.record.serialized).state;
  return state.past.at(-1).action;
}

test('manual offsets across layers use position operations and preserve all other content',async t=>{
  const s=await setup(t),ids=['node:a:letters','node:b:letters','node:a:people'];
  const intent={viewId:s.workspace.views[0].id,items:items(s.workspace,ids),delta:{x:11,y:-8}},result=await apply(s,0,intent);
  const expected=structuredClone(s.workspace);
  for(const node of expected.views[0].authoredDisplay.nodeDisplays)if(ids.includes(node.id)){node.position.x+=11;node.position.y-=8;node.fixed=true;}
  assert.deepEqual(result.workspace,expected);
  const edits=(await action(s,1)).operations[0].operations;
  assert.deepEqual(edits.map(op=>[op.type,op.layerId,op.items.map(item=>item.id)]),[
    ['node-displays.position','layer:letters',ids.slice(0,2)],['node-displays.position','layer:people',ids.slice(2)]]);
  const exported=await s.authority.export(s.opened.sessionId,s.opened.clientId,1),reopened=await s.authority.open(exported.bytes);
  assert.deepEqual((await decodeProject(exported.bytes)).workspace,expected);assert.deepEqual(reopened.workspace,expected);
});

test('continuous input group uses the original baseline and undoes as one edit',async t=>{
  const s=await setup(t),ids=['node:a:letters','node:a:people'],initial=items(s.workspace,ids),groupId=randomUUID();
  const first=await apply(s,0,{viewId:s.workspace.views[0].id,items:initial,delta:{x:5,y:1},groupId});
  const current=items(first.workspace,ids).map((value,i)=>({...value,position:initial[i].position}));
  const second=await apply(s,1,{viewId:s.workspace.views[0].id,items:current,delta:{x:9,y:2},groupId});
  for(const id of ids){const before=initial.find(x=>x.node.id===id).position,after=second.workspace.views[0].authoredDisplay.nodeDisplays.find(x=>x.id===id).position;
    assert.equal(after.x,before.x+9);assert.equal(after.y,before.y+2);}
  const undone=await s.authority.commit(s.opened.sessionId,s.opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,s.workspace);
  const redone=await s.authority.commit(s.opened.sessionId,s.opened.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redone.workspace,second.workspace);
});

test('a missing layer transform still freezes spaces through the original full setting',async t=>{
  const s=await setup(t,workspace=>{delete workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace;});
  const intent={viewId:s.workspace.views[0].id,items:items(s.workspace,['node:a:letters']),delta:{x:3,y:4}},result=await apply(s,0,intent);
  assert.ok(result.workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace);
  const edits=(await action(s,1)).operations[0].operations;assert.equal(edits.length,1);assert.equal(edits[0].type,'view.setting');
});

test('malformed depth remains blocked by workspace validation',async t=>{
  await assert.rejects(()=>setup(t,workspace=>{workspace.views[0].authoredDisplay.layers[0].mailuoLayerDepth={unknown:true};}),/depth/);
});

test('group continuation retains the first edit’s frozen layer spaces',async t=>{
  const s=await setup(t,workspace=>{delete workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace;}),groupId=randomUUID();
  const start=items(s.workspace,['node:a:letters']),first=await apply(s,0,{viewId:s.workspace.views[0].id,items:start,delta:{x:3,y:4},groupId});
  const frozen=first.workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace;assert.ok(frozen);
  const current=items(first.workspace,['node:a:letters']);current[0].position=start[0].position;
  const second=await apply(s,1,{viewId:s.workspace.views[0].id,items:current,delta:{x:6,y:9},groupId});
  assert.deepEqual(second.workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace,frozen);
  assert.equal(second.workspace.views[0].authoredDisplay.nodeDisplays.find(node=>node.id==='node:a:letters').position.x,start[0].position.x+6);
  assert.equal((await action(s,2)).operations[0].operations[0].type,'view.setting');
  const undone=await s.authority.commit(s.opened.sessionId,s.opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,s.workspace);
});

test('a changed selection in one group retains earlier moved displays',async t=>{
  const s=await setup(t),groupId=randomUUID(),viewId=s.workspace.views[0].id;
  const first=await apply(s,0,{viewId,items:items(s.workspace,['node:a:letters']),delta:{x:3,y:4},groupId});
  const second=await apply(s,1,{viewId,items:items(first.workspace,['node:a:people']),delta:{x:6,y:9},groupId});
  const expected=structuredClone(s.workspace);
  for(const node of expected.views[0].authoredDisplay.nodeDisplays){if(node.id==='node:a:letters'){node.position.x+=3;node.position.y+=4;}
    if(node.id==='node:a:people'){node.position.x+=6;node.position.y+=9;}}
  assert.deepEqual(second.workspace,expected);assert.equal((await action(s,2)).operations[0].operations[0].type,'view.setting');
  const undone=await s.authority.commit(s.opened.sessionId,s.opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,s.workspace);
});

test('group continuation after auto-to-manual retains the frozen positions',async t=>{
  const s=await setup(t,workspace=>{const config=workspace.views[0].authoredDisplay;config.layers[0].mailuoLayoutMode='auto';
    for(const node of config.nodeDisplays.filter(item=>item.layerId===config.layers[0].id)){delete node.position;delete node.fixed;}});
  const viewId=s.workspace.views[0].id,groupId=randomUUID(),requestId=randomUUID(),intent={viewId,items:[{nodeDisplayId:'node:a:letters'}],delta:{x:3,y:4},groupId};
  const plan=await s.authority.previewPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:0,requestId,intent});assert.equal(plan.requiresConfirmation.length,1);
  const first=await s.authority.commitPositionOffset(s.opened.sessionId,s.opened.clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent,confirmManualLayout:true});
  const current=items(first.workspace,['node:a:letters']);current[0].position={x:plan.positions[0].position.x-3,y:plan.positions[0].position.y-4};
  const second=await apply(s,1,{viewId,items:current,delta:{x:7,y:8},groupId});
  assert.equal(second.workspace.views[0].authoredDisplay.layers[0].mailuoLayoutMode,'manual');
  assert.ok(second.workspace.views[0].authoredDisplay.nodeDisplays.filter(node=>node.layerId==='layer:letters').every(node=>node.position&&node.fixed));
  assert.equal((await action(s,2)).operations[0].operations[0].type,'view.setting');
  const undone=await s.authority.commit(s.opened.sessionId,s.opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,s.workspace);
});

test('focus equivalence preserves extension and point property order',()=>{
  const base={layers:[{id:'l',visible:true,extension:{first:1,second:2}}],nodeDisplays:[
    {id:'a',layerId:'l',entityId:'record',position:{x:1,y:2,extra:{first:1,second:2}},fixed:true}],relationDisplays:[]};
  const focus={views:[{id:'v',authoredDisplay:base}]},ops=[{type:'node-displays.position',layerId:'l',items:[{id:'a',position:{x:4,y:5}}]}];
  assert.equal(offsetMatchesFocus(focus,'v',structuredClone(base),ops),true);
  const {nodeDisplays,...rest}=base;
  assert.equal(offsetMatchesFocus(focus,'v',{...rest,nodeDisplays},ops),false);
  const layerOrder=structuredClone(base);layerOrder.layers[0].extension={second:2,first:1};
  assert.equal(offsetMatchesFocus(focus,'v',layerOrder,ops),false);
  const pointOrder=structuredClone(base);pointOrder.nodeDisplays[0].position.extra={second:2,first:1};
  assert.equal(offsetMatchesFocus(focus,'v',pointOrder,ops),false);
});
