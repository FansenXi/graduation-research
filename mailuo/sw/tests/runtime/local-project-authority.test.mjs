import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {encodeProject, decodeProject, replaceProjectWorkspace} from '../../dist/project-files/src/project-codec.js';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi} from '../../dist/workspace-commands/src/workspace-history.js';
import {inspectLiveStyle} from '../../dist/workspace-commands/src/live-style-intent.js';
import {inspectLiveContextPin} from '../../dist/workspace-commands/src/live-context-pin.js';
import {layeredLayout} from '../../dist/layout-engine/src/local-layout.js';

const encoder = new TextEncoder();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('canvas node planning belongs to the service and rejects an outdated picked position',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-canvas-node-')));
  const opened=await authority.create('画布测试'),requestId=randomUUID();
  const intent={viewId:'default',input:{target:{kind:'initial'},position:{x:12,y:34},name:'画布节点'}};
  const preview=await authority.previewCanvasNode(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.equal(preview.intent.input.position.x,12);
  const request={previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent};
  const created=await authority.commitCanvasNode(opened.sessionId,opened.clientId,request);
  assert.equal(created.workspace.records.find(record=>record.id===preview.recordId).fields.name,'画布节点');
  assert.equal(created.workspace.views[0].authoredDisplay.nodeDisplays.find(display=>display.id===preview.displayId).position.y,34);
  await assert.rejects(()=>authority.previewCanvasNode(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),intent}),/画布已变化/);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,opened.workspace);
});

test('record creation plans its schema and display inside one service transaction',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-record-create-'))),opened=await authority.create('空项目'),requestId=randomUUID();
  const intent={viewId:'default',recordId:`user:${randomUUID()}`,fields:{},name:'表单节点'};
  const plan=await authority.previewRecordCreation(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,opened.workspace);
  const result=await authority.commitRecordCreation(opened.sessionId,opened.clientId,{previewId:plan.previewId,expectedRevision:0,requestId,intent:plan.intent});
  assert.equal(result.workspace.records[0].fields.name,'表单节点');
  assert.equal(result.workspace.views[0].authoredDisplay.nodeDisplays[0].entityId,intent.recordId);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,opened.workspace);
});

async function fixture(configureDisplay) {
  const input = JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json', import.meta.url), 'utf8'));
  input.formatVersion = '0.5.2';
  input.exchange = {format:'mailuo-exchange',version:1};
  const workspace = await migrateWorkspaceV2ToV3(input);
  configureDisplay?.(workspace.views[0].authoredDisplay);
  const raw = encoder.encode(JSON.stringify(workspace)), attachment = Uint8Array.of(0, 255, 11, 42);
  const resource = (kind,path,bytes) => ({kind,path,size:bytes.length,sha256:digest(bytes)});
  const manifest = {format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'研究项目',
    resources:[resource('workspace','workspace.json',raw), resource('attachment','attachments/a.bin',attachment)]};
  return {workspace,attachment,bytes:await encodeProject({manifest,resources:new Map([['workspace.json',raw],['attachments/a.bin',attachment]])})};
}

test('view impact previews use the current authoritative revision',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-view-preview-'))),sample=await fixture();
 sample.workspace.views[0].authoredDisplay.relationDisplays=[];sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));const opened=await authority.open(sample.bytes),view=opened.workspace.views.find(item=>item.id==='view:layers');
  const operation={type:'node-display.move',id:'node:b:letters',targetLayerId:'layer:people',x:240,y:80,expectedEntityId:'person:b',duplicate:'keep-both'};
  const move=await authority.previewViewAction(opened.sessionId,opened.clientId,{expectedRevision:0,kind:'move-display',viewId:view.id,operation});
  assert.ok(move.move);
  const removal=await authority.previewViewAction(opened.sessionId,opened.clientId,{expectedRevision:0,kind:'remove-layer',viewId:view.id,layerId:'layer:people',config:view.authoredDisplay});
  assert.ok(Array.isArray(removal.blockers));
  await assert.rejects(()=>authority.previewViewAction(opened.sessionId,opened.clientId,{expectedRevision:1,kind:'move-display',viewId:view.id,operation}),/工作区已变化/);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,sample.workspace);
});

test('layer actions are planned and published by the project authority',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layer-action-'))),sample=await fixture();
  const opened=await authority.open(sample.bytes),view=sample.workspace.views.find(item=>item.id==='view:layers'),requestId=randomUUID();
  const intent={viewId:view.id,initial:view.authoredDisplay,action:{type:'add-layer',id:`layer:${randomUUID()}`,name:'服务图层'}};
  const plan=await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,sample.workspace);
  const result=await authority.commitLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent});
  assert.ok(result.workspace.views.find(item=>item.id===view.id).authoredDisplay.layers.some(layer=>layer.id===intent.action.id));
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('layer naming keeps same-focus edits in one history group',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layer-name-'))),sample=await fixture(),opened=await authority.open(sample.bytes),groupId=randomUUID();
  async function rename(revision,name){const requestId=randomUUID(),intent={viewId:'view:layers',groupId,action:{type:'rename-layer',id:'layer:letters',name}};
    const plan=await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,intent});
    return authority.commitLayerAction(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,previewId:plan.previewId,intent:plan.intent});}
  await rename(0,'通信一');const changed=await rename(1,'通信二');
  assert.equal(changed.workspace.views[0].authoredDisplay.layers[0].name,'通信二');
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('the first explicit layer on an empty canvas has no placeholder sibling and undoes to the original view',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-first-layer-'))),sample=await fixture();
  sample.workspace.views=[{id:'view:plain',positions:{}}];
  const bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const {sessionId,clientId}=await authority.open(bytes),viewId='view:plain';
  const initial=await authority.previewInitialLayer(sessionId,clientId,{expectedRevision:0,viewId,projection:{nodes:[],edges:[]}});
  assert.deepEqual(initial.config.layers,[]);
  const action={type:'add-layer',id:'layer:opening',name:'第一幕',autoLayout:false};
  const requestId=randomUUID(),intent={viewId,initialPreviewId:initial.previewId,action};
  const plan=await authority.previewLayerAction(sessionId,clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitLayerAction(sessionId,clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent});
  const config=result.workspace.views[0].authoredDisplay;
  assert.deepEqual(config.layers.map(({id,name,mailuoLayoutMode,visible})=>({id,name,mailuoLayoutMode,visible})),
    [{id:action.id,name:action.name,mailuoLayoutMode:'manual',visible:true}]);
  assert.equal(config.layers[0].mailuoLayerDepth.depth,0);
  assert.ok(config.layers[0].mailuoLayerSpace.scale>0);
  assert.deepEqual(config.nodeDisplays,[]);assert.deepEqual(config.relationDisplays,[]);
  assert.deepEqual(result.workspace.records,sample.workspace.records);
  const undone=await authority.commit(sessionId,clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('a view without layers receives its initial configuration from the authority',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-initial-layer-'))),sample=await fixture();
  sample.workspace.views=[{id:'view:plain',positions:{'person:a':{x:7,y:8}}}];
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const opened=await authority.open(sample.bytes),projection={nodes:[{kind:'record',entityId:'person:a',renderId:'a'},{kind:'record',entityId:'person:b',renderId:'b'}],edges:[{relationId:'relation:letter',source:'a',target:'b'}]};
  const initial=await authority.previewInitialLayer(opened.sessionId,opened.clientId,{expectedRevision:0,viewId:'view:plain',projection});
  assert.equal(initial.config.nodeDisplays.length,2);assert.equal(initial.config.relationDisplays.length,1);
  const requestId=randomUUID(),intent={viewId:'view:plain',initialPreviewId:initial.previewId,action:{type:'add-layer',id:`layer:${randomUUID()}`,name:'新图层'}};
  const plan=await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent});
  const config=result.workspace.views[0].authoredDisplay;assert.equal(config.nodeDisplays.length,2);assert.equal(config.relationDisplays.length,1);assert.equal(config.layers.length,2);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
  await assert.rejects(()=>authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),intent}),/初始预览已失效/);
});

test('implicit manual offsets skip confirmation while checking display identities and preserving focus history',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-offset-'))),sample=await fixture(),opened=await authority.open(sample.bytes);
  const view=sample.workspace.views.find(item=>item.id==='view:layers'),nodes=view.authoredDisplay.nodeDisplays.filter(node=>node.layerId==='layer:letters');
  const items=nodes.map(node=>({node,position:node.position})),groupId=randomUUID();
  async function apply(expectedRevision,values,delta){const requestId=randomUUID(),intent={viewId:view.id,items:values,delta,groupId};
    const plan=await authority.previewPositionOffset(opened.sessionId,opened.clientId,{expectedRevision,requestId,intent});
    assert.deepEqual(plan.requiresConfirmation,[]);
    return authority.commitPositionOffset(opened.sessionId,opened.clientId,{expectedRevision,requestId,previewId:plan.previewId,intent:plan.intent});}
  const first=await apply(0,items,{x:10,y:0});
  const current=first.workspace.views.find(item=>item.id===view.id).authoredDisplay.nodeDisplays;
  const second=await apply(1,items.map(item=>({...item,node:current.find(node=>node.id===item.node.id)})),{x:20,y:0});
  assert.equal(second.workspace.views.find(item=>item.id===view.id).authoredDisplay.nodeDisplays.find(node=>node.id===nodes[0].id).position.x,nodes[0].position.x+20);
  await assert.rejects(()=>apply(2,items,{x:30,y:0}),/位置已变化/);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('first move on a layer without coordinates requires confirmation and freezes only its layer in one undoable action',async()=>{
  const sample=await fixture(display=>{
    for(const node of display.nodeDisplays.filter(n=>n.layerId==='layer:letters')){
      delete node.position;
      delete node.fixed;
    }
  });
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layer-manual-'))),opened=await authority.open(sample.bytes);
  const second=await authority.connect(opened.sessionId),requestId=randomUUID(),intent={viewId:'view:layers',items:[{nodeDisplayId:'node:a:letters'}],delta:{x:12,y:8}};
  const plan=await authority.previewPositionOffset(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual(plan.requiresConfirmation.map(x=>x.id),['layer:letters']);
  const request={expectedRevision:0,requestId,intent:plan.intent,previewId:plan.previewId};
  await assert.rejects(()=>authority.commitPositionOffset(opened.sessionId,opened.clientId,request),/请先确认/);
  assert.deepEqual((await authority.snapshot(opened.sessionId,second.clientId)).workspace,sample.workspace);
  const moved=await authority.commitPositionOffset(opened.sessionId,opened.clientId,{...request,confirmManualLayout:true});
  const config=moved.workspace.views.find(v=>v.id==='view:layers').authoredDisplay;
  assert.equal(config.layers.find(l=>l.id==='layer:letters').mailuoLayoutMode,'manual');
  assert(config.nodeDisplays.filter(n=>n.layerId==='layer:letters').every(n=>n.position));
  assert.deepEqual(config.nodeDisplays.filter(n=>n.layerId==='layer:people'),sample.workspace.views[0].authoredDisplay.nodeDisplays.filter(n=>n.layerId==='layer:people'));
  assert.deepEqual((await authority.snapshot(opened.sessionId,second.clientId)).workspace,moved.workspace);
  assert.equal((await authority.commitPositionOffset(opened.sessionId,opened.clientId,{...request,confirmManualLayout:true})).receipt.replayed,true);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
  const noChange=await authority.previewPositionOffset(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),intent:{...intent,delta:{x:0,y:0}}});
  assert.equal(noChange.unchanged,true);assert.deepEqual(noChange.requiresConfirmation,[]);
  assert.equal((await authority.snapshot(opened.sessionId,opened.clientId)).canRedo,true);
  const redone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redone.workspace,moved.workspace);
  assert.deepEqual((await decodeProject((await authority.export(opened.sessionId,opened.clientId,3)).bytes)).workspace,moved.workspace);
});

test('a copied display in a manual layer keeps its preview position after another relation',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-manual-copy-'))),sample=await fixture(),opened=await authority.open(sample.bytes);
  const createId=randomUUID(),createIntent={viewId:'view:layers',action:{type:'add-layer',id:'layer:manual',name:'手动',autoLayout:false}};
  const create=await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:createId,intent:createIntent});
  await authority.commitLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:createId,intent:create.intent,previewId:create.previewId});
  const request={viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters'],targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:manual'}],recordLabels:{'person:a':'甲','person:b':'乙'}};
  const input={expectedRevision:1,requestId:randomUUID(),request},preview=await authority.previewCopy(opened.sessionId,opened.clientId,input);
  assert.equal(preview.canCommit,true);const newDisplay=preview.nodes.find(node=>!node.reused);assert(newDisplay.position);
  const copied=await authority.commitCopy(opened.sessionId,opened.clientId,{...input,previewId:preview.previewId});
  const saved=copied.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===newDisplay.newDisplayId);assert.deepEqual(saved.position,newDisplay.position);
  const intent={viewId:'view:layers',action:{type:'add-relation',display:{id:'display:new',relationId:'relation:letter',layerId:'layer:manual',branches:[{id:'branch:new',role:'sender',participantId:'person:a',nodeDisplayId:saved.id}]}}};
  const requestId=randomUUID(),plan=await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:2,requestId,intent});
  const linked=await authority.commitLayerAction(opened.sessionId,opened.clientId,{expectedRevision:2,requestId,intent:plan.intent,previewId:plan.previewId});
  assert.deepEqual(linked.workspace.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===saved.id).position,newDisplay.position);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,copied.workspace);
  const redone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:4,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redone.workspace,linked.workspace);
});

for(const automatic of [true,false])test(automatic
  ?'cross-layer display moves confirm and freeze an explicit automatic target even with saved coordinates'
  :'cross-layer display moves preserve implicit manual neighbors without confirmation',async()=>{
  const sample=await fixture(display=>{
    display.relationDisplays=[];
    if(automatic)display.layers.find(l=>l.id==='layer:people').mailuoLayoutMode='auto';
  });
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layer-transfer-')));
  const opened=await authority.open(sample.bytes);
  const operation={type:'node-display.move',id:'node:b:letters',targetLayerId:'layer:people',x:240,y:80,expectedEntityId:'person:b',duplicate:'keep-both'};
  const intent={viewId:'view:layers',operation},requestId=randomUUID();
  const preview=await authority.previewDisplayMove(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.equal(preview.move.canCommit,true);
  assert.deepEqual(preview.requiresConfirmation.map(x=>x.id),automatic?['layer:people']:[]);
  const request={expectedRevision:0,requestId,intent:preview.intent,previewId:preview.previewId};
  if(automatic){
    await assert.rejects(()=>authority.commitDisplayMove(opened.sessionId,opened.clientId,request),/请先确认/);
    request.confirmManualLayout=true;
  }
  const moved=await authority.commitDisplayMove(opened.sessionId,opened.clientId,request);
  const config=moved.workspace.views[0].authoredDisplay;
  if(automatic)assert.equal(config.layers.find(l=>l.id==='layer:people').mailuoLayoutMode,'manual');
  else assert.deepEqual(config.nodeDisplays.filter(n=>n.id!==operation.id),sample.workspace.views[0].authoredDisplay.nodeDisplays.filter(n=>n.id!==operation.id));
  assert.deepEqual(config.nodeDisplays.find(n=>n.id===operation.id).position,{x:240,y:80});
  assert(config.nodeDisplays.filter(n=>n.layerId==='layer:people').every(n=>n.position));
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,sample.workspace);
});

test('cross-view cut freezes the automatic destination and preserves its existing displays',async()=>{
  const sample=await fixture();sample.workspace.views[1]={id:'view:target',label:'目标',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
    layers:[{id:'layer:target',name:'目标层',visible:true}],nodeDisplays:[{id:'target:b',entityId:'person:b',layerId:'layer:target'}],relationDisplays:[]}};
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-manual-cross-cut-'))),opened=await authority.open(sample.bytes);
  await authority.markCut(opened.sessionId,opened.clientId,{expectedRevision:0,viewId:'view:layers',displayIds:['node:a:letters']});
  const requestId=randomUUID(),preview=await authority.previewCut(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,targetViewId:'view:target',targets:[{id:'node:a:letters',targetLayerId:'layer:target',x:40,y:60}]});
  assert.equal(preview.canCommit,true);assert.deepEqual(preview.requiresConfirmation.map(l=>l.id),['layer:target']);
  const request={previewId:preview.previewId,expectedRevision:0,requestId,intent:preview.intent};
  await assert.rejects(()=>authority.commitCut(opened.sessionId,opened.clientId,request),/请先确认/);
  const moved=await authority.commitCut(opened.sessionId,opened.clientId,{...request,confirmManualLayout:true});
  const config=moved.workspace.views.find(view=>view.id==='view:target').authoredDisplay;
  assert.equal(config.layers[0].mailuoLayoutMode,'manual');assert(config.nodeDisplays.find(n=>n.id==='target:b').position);
  assert.deepEqual(config.nodeDisplays.find(n=>n.entityId==='person:a').position,{x:40,y:60});
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,sample.workspace);
  const redone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(redone.workspace,moved.workspace);
});

test('relation creation resolves participant displays in the authority and is reversible',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-relation-create-'))),sample=await fixture(),opened=await authority.open(sample.bytes),requestId=randomUUID();
  const draft={id:`relation:${randomUUID()}`,typeId:'fixture.correspondence',schemaVersion:1,roles:{sender:['person:a'],author:['person:a'],recipient:['person:b']},fields:{alias:'新关系'}};
  const intent={viewId:'view:layers',draft,defaultType:false,layerId:'layer:letters',bindings:{}};
  const candidates=await authority.relationCandidates(opened.sessionId,opened.clientId,{expectedRevision:0,participants:['person:a','person:a','person:b'],canvas:false});
  assert.equal(candidates[0].id,'relation:letter');
  const plan=await authority.previewRelationCreation(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitRelationCreation(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent});
  const display=result.workspace.views.find(view=>view.id==='view:layers').authoredDisplay.relationDisplays.find(item=>item.relationId===draft.id);
  assert.deepEqual(display.branches.map(branch=>branch.nodeDisplayId),['node:a:letters','node:a:letters','node:b:letters']);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('relation creation with a new default type binds the selected displays in one layer',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-relation-default-'))),sample=await fixture(),opened=await authority.open(sample.bytes),requestId=randomUUID();
  const draft={id:`relation:${randomUUID()}`,typeId:'',schemaVersion:1,roles:{source:['person:a'],target:['person:b']},fields:{}};
  const intent={viewId:'view:layers',draft,defaultType:true,bindings:{},canvas:{layerId:'layer:letters',sourceRecordId:'person:a',targetRecordId:'person:b',sourceDisplayId:'node:a:letters',targetDisplayId:'node:b:letters'}};
  const plan=await authority.previewRelationCreation(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitRelationCreation(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent});
  const display=result.workspace.views.find(view=>view.id==='view:layers').authoredDisplay.relationDisplays.find(item=>item.relationId===draft.id);
  assert.deepEqual(display.branches.map(branch=>branch.nodeDisplayId),['node:a:letters','node:b:letters']);
  assert.equal(result.workspace.mailuoEditorPreferences.defaultCanvasRelationTypeId,plan.typeId);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('schema migration and related style changes are one server-owned transaction',async()=>{
  const sample=await fixture();sample.workspace.views=sample.workspace.views.filter(view=>view.id==='view:layers');
  const type=sample.workspace.schema.recordTypes[0];type.fields.push({id:'note',dataType:'string'});
  sample.workspace.records[0].fields.note='注释';
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-schema-plan-'))),opened=await authority.open(sample.bytes),requestId=randomUUID();
  const intent={next:{...type,version:type.version+1,fields:type.fields.filter(field=>field.id!=='note')},drop:['note'],defaults:{},disableReminder:false};
  const plan=await authority.previewSchemaMigration(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,sample.workspace);
  const result=await authority.commitSchemaMigration(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent});
  assert.equal(Object.hasOwn(result.workspace.records[0].fields,'note'),false);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('an independent store keeps one authoritative history and project resources across restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-authority-'));
  const sample = await fixture(), authority = new LocalProjectAuthority(root);
  const first = await authority.open(sample.bytes);
  const second = await authority.connect(first.sessionId);
  assert.notEqual(first.clientId, second.clientId);
  assert.deepEqual(first.workspace, sample.workspace);
  const original = sample.workspace.records[0];
  const request = {expectedRevision:first.revision, requestId:randomUUID(), action:{kind:'edit',operations:[
    {type:'record.upsert',expectedRevision:original.revision ?? 0,value:{...original,fields:{...original.fields,name:'新的名字'}}},
  ]}};
  const preview = await authority.preview(first.sessionId, first.clientId, request);
  assert.equal(preview.revision, 0);
  assert.deepEqual((await authority.snapshot(first.sessionId, second.clientId)).workspace, sample.workspace);
  const edited = await authority.commit(first.sessionId, first.clientId, request);
  assert.equal(edited.revision, 1);
  assert.equal((await authority.snapshot(first.sessionId, second.clientId)).workspace.records[0].fields.name, '新的名字');
  const restarted = new LocalProjectAuthority(root), reconnected = await restarted.connect(first.sessionId);
  const replay = await restarted.commit(first.sessionId, reconnected.clientId, request);
  assert.equal(replay.receipt.replayed, true);
  assert.equal(replay.revision, 1);
  await assert.rejects(() => restarted.commit(first.sessionId, reconnected.clientId,
    {...request,action:{kind:'undo'}}), /request ID was reused/);
  const undone = await restarted.commit(first.sessionId, reconnected.clientId,
    {expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace, sample.workspace);
  assert.equal(undone.canRedo, true);
  const redone = await restarted.commit(first.sessionId, reconnected.clientId,
    {expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redone.workspace, edited.workspace);
  const output = await restarted.export(first.sessionId, reconnected.clientId, redone.revision);
  const reopened = await decodeProject(output.bytes);
  assert.deepEqual(reopened.workspace, redone.workspace);
  assert.deepEqual(reopened.resources.get('attachments/a.bin'), sample.attachment);
  assert.deepEqual(reopened.workspace.relations, sample.workspace.relations);
  assert.deepEqual(reopened.workspace.sources, sample.workspace.sources);
  await assert.rejects(() => restarted.export(first.sessionId, reconnected.clientId, 0), /工作区已变化/);
});

test('separate openings of the same bytes remain separate sessions', async () => {
  const authority = new LocalProjectAuthority(await mkdtemp(join(tmpdir(), 'mailuo-authority-')));
  const sample = await fixture(), a = await authority.open(sample.bytes), b = await authority.open(sample.bytes);
  assert.notEqual(a.sessionId, b.sessionId);
  assert.equal(a.projectId, b.projectId);
  const listed=await authority.list();assert.deepEqual(new Set(listed.map(item=>item.sessionId)),new Set([a.sessionId,b.sessionId]));
  const record = sample.workspace.records[0];
  await authority.commit(a.sessionId, a.clientId, {expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'record.upsert',expectedRevision:record.revision ?? 0,value:{...record,fields:{...record.fields,name:'另一份'}}},
  ]}});
  assert.deepEqual((await authority.snapshot(b.sessionId, b.clientId)).workspace, sample.workspace);
  assert.equal((await authority.snapshot(b.sessionId, b.clientId)).revision, 0);
});

test('session lineage records only the selected checkpoint and survives restart',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-session-lineage-')),authority=new LocalProjectAuthority(root),sample=await fixture();
  const first=await authority.open(sample.bytes),second=await authority.open(sample.bytes);
  const sameNameA=await authority.create('同名项目'),sameNameB=await authority.create('同名项目');
  assert.notEqual(sameNameA.projectId,sameNameB.projectId);
  const checkpoint=await authority.createCheckpoint(first.sessionId,first.clientId,{expectedRevision:0,requestId:randomUUID(),name:'阶段一'});
  const record=sample.workspace.records[0];
  const changed=await authority.commit(first.sessionId,first.clientId,{expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:{...record.fields,name:'后续版本'}}}]}});
  const fork=await authority.restoreCheckpoint(first.sessionId,first.clientId,{id:checkpoint.id,expectedRevision:changed.revision});
  const restarted=new LocalProjectAuthority(root),list=await restarted.list(),byId=new Map(list.map(item=>[item.sessionId,item]));
  for(const item of [first,second,sameNameA,sameNameB,fork]){
    const info=byId.get(item.sessionId);assert.ok(info);assert.equal(new Date(info.createdAt).toISOString(),info.createdAt);
    assert.equal((await restarted.connect(item.sessionId)).projectId,item.projectId);
  }
  assert.equal(byId.get(first.sessionId).source.kind,'file');assert.equal(byId.get(second.sessionId).source.kind,'file');
  assert.equal(byId.get(sameNameA.sessionId).source.kind,'new');
  assert.deepEqual(byId.get(fork.sessionId).source,{kind:'checkpoint',parentSessionId:first.sessionId,checkpointId:checkpoint.id,sourceRevision:0});
  assert.equal(byId.get(first.sessionId).checkpoints[0].revision,0);
  assert.equal(byId.get(first.sessionId).checkpoints[0].createdAt,checkpoint.createdAt);
  assert.deepEqual((await restarted.connect(fork.sessionId)).workspace,sample.workspace);
});

test('legacy metadata remains unknown and is retained when a new checkpoint upgrades history',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-session-v1-')),authority=new LocalProjectAuthority(root),sample=await fixture(),opened=await authority.open(sample.bytes);
  const old=await authority.createCheckpoint(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),name:'旧快照'});
  const dir=join(root,opened.sessionId),sessionFile=join(dir,'session.json'),metadata=JSON.parse(await readFile(sessionFile,'utf8'));
  await writeFile(sessionFile,JSON.stringify({version:1,projectId:metadata.projectId,sha256:metadata.sha256}));
  const history=join(dir,'history');for(const name of await readdir(history)){const file=join(history,name),record=JSON.parse(await readFile(file,'utf8'));record.version=1;for(const item of record.checkpoints)delete item.createdAt;await writeFile(file,JSON.stringify(record));}
  const sessionBytes=await readFile(sessionFile),oldGeneration=await readFile(join(history,'0000000000000001.json'));
  const restarted=new LocalProjectAuthority(root),listing=(await restarted.list()).find(item=>item.sessionId===opened.sessionId);
  assert.equal(listing.createdAt,null);assert.deepEqual(listing.source,{kind:'unknown'});assert.equal(listing.checkpoints[0].createdAt,null);
  const connected=await restarted.connect(opened.sessionId),preview=await restarted.previewCheckpoint(opened.sessionId,connected.clientId,{id:old.id,expectedRevision:0});
  assert.equal(preview.snapshot.createdAt,null);assert.deepEqual((await decodeProject(await restarted.exportCheckpoint(opened.sessionId,connected.clientId,{id:old.id}))).workspace,sample.workspace);
  assert.deepEqual((await restarted.restoreCheckpoint(opened.sessionId,connected.clientId,{id:old.id,expectedRevision:0})).workspace,sample.workspace);
  assert.deepEqual((await restarted.restoreCheckpoint(opened.sessionId,connected.clientId,{id:old.id})).workspace,sample.workspace);
  await restarted.createCheckpoint(opened.sessionId,connected.clientId,{expectedRevision:0,requestId:randomUUID(),name:'新快照'});
  assert.deepEqual(await readFile(sessionFile),sessionBytes);assert.deepEqual(await readFile(join(history,'0000000000000001.json')),oldGeneration);
  const latest=JSON.parse(await readFile(join(history,'0000000000000002.json'),'utf8'));assert.equal(latest.version,2);assert.equal(latest.checkpoints[0].createdAt,null);assert.ok(latest.checkpoints[1].createdAt);
});

test('importing a workspace or schema keeps the exact source as a project resource',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-authority-import-'))),sample=await fixture();
  const workspaceBytes=encoder.encode(JSON.stringify(sample.workspace));
  const imported=await authority.importWorkspace(workspaceBytes,'原工作区.json');
  assert.deepEqual(imported.workspace,sample.workspace);
  const exported=await authority.export(imported.sessionId,imported.clientId,0),project=await decodeProject(exported.bytes);
  assert.deepEqual(project.resources.get('original/input'),workspaceBytes);
  const schemaBytes=encoder.encode(JSON.stringify(sample.workspace.schema));
  const schemaProject=await authority.importWorkspace(schemaBytes,'类型定义.json');
  assert.deepEqual(schemaProject.workspace.schema,sample.workspace.schema);assert.deepEqual(schemaProject.workspace.records,[]);
  const out=await authority.export(schemaProject.sessionId,schemaProject.clientId,0),decoded=await decodeProject(out.bytes);
  assert.deepEqual(decoded.resources.get('original/input'),schemaBytes);
});

test('an unchanged field does not add history or discard redo', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-authority-'));
  const authority = new LocalProjectAuthority(root);
  const sample = await fixture(), opened = await authority.open(sample.bytes), record = sample.workspace.records[0];
  await authority.commit(opened.sessionId, opened.clientId, {expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'record.upsert',expectedRevision:record.revision ?? 0,value:{...record,fields:{...record.fields,name:'临时修改'}}},
  ]}});
  const undone = await authority.commit(opened.sessionId, opened.clientId, {expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  const request = {expectedRevision:undone.revision,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'record.upsert',expectedRevision:record.revision ?? 0,value:record},
  ]}};
  const beforeGenerations = await readdir(join(root,opened.sessionId,'history'));
  const unchanged = await authority.commit(opened.sessionId, opened.clientId, request);
  assert.equal(unchanged.status, 'unchanged');
  assert.equal(unchanged.revision, undone.revision);
  assert.equal(unchanged.canRedo, true);
  assert.deepEqual(unchanged.workspace, undone.workspace);
  assert.equal((await authority.commit(opened.sessionId, opened.clientId, request)).status, 'unchanged');
  assert.deepEqual(await readdir(join(root,opened.sessionId,'history')), beforeGenerations);
  await assert.rejects(() => authority.commit(opened.sessionId, opened.clientId, {...request,action:{kind:'undo'}}), /request ID was reused/);
});

test('copy is planned by the service and its original intent survives restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-authority-copy-'));
  const sample = await fixture(), authority = new LocalProjectAuthority(root), opened = await authority.open(sample.bytes);
  const request = {viewId:'view:layers',selectedNodeDisplayIds:['node:a:letters'],targets:[{sourceLayerId:'layer:letters',
    newLayer:{id:'layer:copy',name:'副本',visible:true,mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:-5.5}}}],recordLabels:{'person:a':'甲'}};
  const input = {expectedRevision:0,requestId:randomUUID(),request};
  const preview = await authority.previewCopy(opened.sessionId, opened.clientId, input);
  assert.equal(preview.canCommit, true);
  assert.equal('baseline' in preview, false);
  assert.equal((await authority.snapshot(opened.sessionId, opened.clientId)).revision, 0);
  const submitted = {...input,previewId:preview.previewId};
  const committed = await authority.commitCopy(opened.sessionId, opened.clientId, submitted);
  assert.equal(committed.revision, 1);
  const restarted = new LocalProjectAuthority(root), reconnected = await restarted.connect(opened.sessionId);
  const replay = await restarted.commitCopy(opened.sessionId, reconnected.clientId, submitted);
  assert.equal(replay.receipt.replayed, true);
  assert.deepEqual(replay.workspace, committed.workspace);
  await assert.rejects(() => restarted.commitCopy(opened.sessionId, reconnected.clientId,
    {...submitted,request:{...request,viewId:'different'}}), /request ID was reused/);
});

test('a cut survives unrelated edits and pastes into an implicit manual layer without disturbing neighbors or requesting confirmation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-authority-cut-'));
  const sample = await fixture(), authority = new LocalProjectAuthority(root), opened = await authority.open(sample.bytes);
  await authority.markCut(opened.sessionId,opened.clientId,{expectedRevision:0,viewId:'view:layers',displayIds:['node:a:letters']});
  const other = sample.workspace.records.find(item=>item.id==='person:b');
  const edit = await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'record.upsert',expectedRevision:other.revision ?? 0,value:{...other,fields:{...other.fields,name:'乙修改'}}},
  ]}});
  const requestId = randomUUID();
  const preview = await authority.previewCut(opened.sessionId,opened.clientId,{expectedRevision:edit.revision,requestId,
    targets:[{id:'node:a:letters',targetLayerId:'layer:letters',x:45,y:30}]});
  assert.equal(preview.canCommit,true);
  assert.deepEqual(preview.requiresConfirmation,[]);
  assert.equal('token' in preview,false);
  const request = {previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent};
  const moved = await authority.commitCut(opened.sessionId,opened.clientId,request);
  assert.equal(moved.revision,2);
  assert.deepEqual(moved.workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters').position,{x:45,y:30});
  const neighbors=workspace=>workspace.views[0].authoredDisplay.nodeDisplays.filter(n=>n.id!=='node:a:letters');
  assert.deepEqual(neighbors(moved.workspace),neighbors(edit.workspace));
  const restarted = new LocalProjectAuthority(root), reconnected = await restarted.connect(opened.sessionId);
  assert.equal((await restarted.commitCut(opened.sessionId,reconnected.clientId,request)).receipt.replayed,true);
  const undoMove = await restarted.commit(opened.sessionId,reconnected.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undoMove.workspace,edit.workspace);
  const undoEdit = await restarted.commit(opened.sessionId,reconnected.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undoEdit.workspace,sample.workspace);
});

test('display deletion is planned and committed by the authority with stale preview protection', async () => {
  const root=await mkdtemp(join(tmpdir(),'mailuo-authority-delete-')),sample=await fixture();
  const authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes),requestId=randomUUID();
  const preview=await authority.previewDeletion(opened.sessionId,opened.clientId,{kind:'display',expectedRevision:0,requestId,
    intent:{viewId:'view:layers',displayIds:['node:a:letters']}});
  assert.equal(preview.nodes.length,1);assert.equal('operations' in preview,false);assert.equal('baseline' in preview,false);
  const request={previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent};
  const deleted=await authority.commitDeletion(opened.sessionId,opened.clientId,request);
  assert.equal(deleted.workspace.views[0].authoredDisplay.nodeDisplays.some(item=>item.id==='node:a:letters'),false);
  assert.deepEqual(deleted.workspace.records,sample.workspace.records);
  const restarted=new LocalProjectAuthority(root),client=await restarted.connect(opened.sessionId);
  assert.equal((await restarted.commitDeletion(opened.sessionId,client.clientId,request)).receipt.replayed,true);
  const restored=await restarted.commit(opened.sessionId,client.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(restored.workspace,sample.workspace);
  const staleId=randomUUID(),old=await restarted.previewDeletion(opened.sessionId,client.clientId,{kind:'display',expectedRevision:2,requestId:staleId,intent:{viewId:'view:layers',displayIds:['node:a:letters']}});
  await restarted.commit(opened.sessionId,client.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  await assert.rejects(()=>restarted.commitDeletion(opened.sessionId,client.clientId,{previewId:old.previewId,expectedRevision:old.revision,requestId:staleId,intent:old.intent}),/预览已失效/);
});

test('individual record and relation removal use service plans and reversible history', async () => {
  const sample=await fixture();
  // This project has one authored view; an opaque second view correctly blocks structural deletion.
  sample.workspace.views=sample.workspace.views.filter(view=>view.id==='view:layers');
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  for(const [kind,intent] of [
    ['record',{type:'record.delete-linked',id:'person:b',expectedRevision:0}],
    ['relation',{type:'relation.delete-with-displays',id:'relation:letter',expectedRelationRevision:0}],
    ['relation',{type:'relation.display.remove',viewId:'view:layers',displayId:'display:letter:letters',expectedRelationRevision:0}],
  ]){
    const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-authority-single-delete-'))),opened=await authority.open(sample.bytes),requestId=randomUUID();
    const plan=await authority.previewDeletion(opened.sessionId,opened.clientId,{kind,intent,expectedRevision:0,requestId});
    assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
    assert.equal('baseline' in plan,false);assert.equal('operation' in plan,false);
    const removed=await authority.commitDeletion(opened.sessionId,opened.clientId,{previewId:plan.previewId,expectedRevision:plan.revision,requestId,intent:plan.intent});
    if(kind==='record')assert.equal(removed.workspace.records.some(item=>item.id==='person:b'),false);
    else if(intent.type==='relation.delete-with-displays')assert.equal(removed.workspace.relations.some(item=>item.id==='relation:letter'),false);
    else assert.equal(removed.workspace.views[0].authoredDisplay.relationDisplays.some(item=>item.id===intent.displayId),false);
    assert.deepEqual(removed.workspace.sources,sample.workspace.sources);
    const restored=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
    assert.deepEqual(restored.workspace,sample.workspace);
    const again=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
    assert.deepEqual(again.workspace,removed.workspace);
    const exported=await authority.export(opened.sessionId,opened.clientId,3),decoded=await decodeProject(exported.bytes);
    assert.deepEqual(decoded.resources.get('attachments/a.bin'),sample.attachment);
  }
});

test('relation participant changes are planned by the service and remain one history action',async()=>{
  const sample=await fixture();sample.workspace.views=sample.workspace.views.filter(view=>view.id==='view:layers');
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const root=await mkdtemp(join(tmpdir(),'mailuo-authority-participants-')),authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes);
  const draft=structuredClone(sample.workspace.relations[0]);draft.roles.recipient=[];
  const requestId=randomUUID(),intent={draft,choices:{}},preview=await authority.previewParticipants(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.equal(preview.ready,true);assert.equal(preview.impacts.length,2);assert.equal('operations' in preview,false);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,sample.workspace);
  const request={previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent};
  const changed=await authority.commitParticipants(opened.sessionId,opened.clientId,request);
  assert.deepEqual(changed.workspace.relations[0].roles.recipient,[]);
  assert.ok(changed.workspace.views[0].authoredDisplay.relationDisplays.every(display=>display.branches.every(branch=>branch.role!=='recipient')));
  assert.deepEqual(changed.workspace.sources,sample.workspace.sources);
  const restarted=new LocalProjectAuthority(root),client=await restarted.connect(opened.sessionId);
  assert.equal((await restarted.commitParticipants(opened.sessionId,client.clientId,request)).receipt.replayed,true);
  const undo=await restarted.commit(opened.sessionId,client.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undo.workspace,sample.workspace);
  await assert.rejects(()=>restarted.previewParticipants(opened.sessionId,client.clientId,{expectedRevision:2,requestId:randomUUID(),intent:{draft:{...draft,revision:99},choices:{}}}),/关系已变化/);
});

test('a participant review accepts only the displayed choices in a single verified commit',async()=>{
  const sample=await fixture(config=>{
    for(const id of ['first','second'])config.nodeDisplays.push({
      id:'node:c:'+id,entityId:'person:c',layerId:'layer:people',position:{x:id==='first'?250:400,y:30},
    });
  });
  sample.workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  sample.workspace.views=sample.workspace.views.filter(view=>view.id==='view:layers');
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const root=await mkdtemp(join(tmpdir(),'mailuo-participant-confirm-'));
  const authority=new LocalProjectAuthority(root),{sessionId,clientId}=await authority.open(sample.bytes);
  const peer=await authority.connect(sessionId);
  const draft=structuredClone(sample.workspace.relations[0]);
  draft.roles.recipient=['person:c'];
  const intent={draft,choices:{}};
  async function review(){
    const requestId=randomUUID(),expectedRevision=0;
    const p=await authority.previewParticipants(sessionId,clientId,{requestId,expectedRevision,intent});
    assert.equal(p.ready,false);
    assert.equal(p.resolveOnCommit,true);
    const letters=p.impacts.find(i=>i.layerId==='layer:letters');
    const people=p.impacts.find(i=>i.layerId==='layer:people');
    assert.equal(letters.targets.length,0);
    assert.equal(people.targets.length,2);
    return {requestId,expectedRevision,previewId:p.previewId,intent:p.intent,
      resolutions:{[letters.key]:'__hide__',[people.key]:'node:c:second'}};
  }
  const old=await review(),request=await review();
  const submit=(input,client=clientId)=>authority.commitParticipants(sessionId,client,input);
  await assert.rejects(submit(old),/预览已失效/);
  await assert.rejects(submit(request,peer.clientId),/预览已失效/);
  const [key,other]=Object.keys(request.resolutions);
  for(const resolutions of [undefined,null,[],{}, {[key]:'__hide__'},{...request.resolutions,extra:'__hide__'},
    {...request.resolutions,[other]:'node:a:people'},{...request.resolutions,[key]:'node:c:second'}]){
    await assert.rejects(submit({...request,resolutions}),/预览|分支|显示|选择/);
  }
  const altered=structuredClone(request);altered.intent.draft.roles.recipient=[];
  await assert.rejects(submit(altered),/预览已失效/);
  assert.deepEqual((await authority.snapshot(sessionId,clientId)).workspace,sample.workspace);
  const received=structuredClone(request),pending=submit(received);
  received.resolutions[other]='__hide__';
  const result=await pending;
  assert.equal(result.revision,1);
  assert.deepEqual(result.workspace.relations[0].roles.recipient,['person:c']);
  const displays=result.workspace.views[0].authoredDisplay.relationDisplays;
  assert.equal(displays.find(d=>d.layerId==='layer:letters').branches.some(b=>b.role==='recipient'),false);
  assert.equal(displays.find(d=>d.layerId==='layer:people').branches.find(b=>b.role==='recipient').nodeDisplayId,'node:c:second');
  assert.deepEqual(result.workspace.sources,sample.workspace.sources);
  const restart=new LocalProjectAuthority(root),again=await restart.connect(sessionId);
  assert.equal((await restart.commitParticipants(sessionId,again.clientId,request)).receipt.replayed,true);
  await assert.rejects(restart.commitParticipants(sessionId,again.clientId,received),/reused/);
  const undo=await restart.commit(sessionId,again.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undo.workspace,sample.workspace);
  const redo=await restart.commit(sessionId,again.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.deepEqual(redo.workspace,result.workspace);
});

test('instance import validates and allocates identities in the service',async()=>{
  const sample=await fixture(),root=await mkdtemp(join(tmpdir(),'mailuo-authority-import-instances-'));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes),requestId=randomUUID();
  const intent={content:{records:[{id:'input-person',typeId:'fixture.person',schemaVersion:1,fields:{name:'导入对象'}}],sources:[{id:'input-source',title:'导入来源'}],relations:[]}};
  const plan=await authority.previewInstanceImport(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual(plan.counts,{records:1,relations:0,sources:1});assert.equal('operations' in plan,false);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,sample.workspace);
  const imported=await authority.commitInstanceImport(opened.sessionId,opened.clientId,{previewId:plan.previewId,expectedRevision:plan.revision,requestId,intent:plan.intent});
  const added=imported.workspace.records.find(item=>item.fields.name==='导入对象');assert.ok(added);assert.notEqual(added.id,'input-person');
  assert.equal(imported.workspace.sources.find(item=>item.title==='导入来源')?.id==='input-source',false);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,sample.workspace);
  const restored=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});assert.deepEqual(restored.workspace,imported.workspace);
});

test('service checkpoints preview and reopen a separate session without changing original history',async()=>{
  const sample=await fixture(),root=await mkdtemp(join(tmpdir(),'mailuo-authority-checkpoint-'));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes);
  const checkpoint=await authority.createCheckpoint(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),name:'保存的阶段'});
  const record=sample.workspace.records[0];
  const changed=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),action:{kind:'edit',operations:[{type:'record.upsert',expectedRevision:0,value:{...record,fields:{...record.fields,name:'后续修改'}}}]}});
  const preview=await authority.previewCheckpoint(opened.sessionId,opened.clientId,{id:checkpoint.id,expectedRevision:changed.revision});
  assert.ok(preview.changes.some(item=>item.resource==='records'));
  const restored=await authority.restoreCheckpoint(opened.sessionId,opened.clientId,{id:preview.id,expectedRevision:preview.revision});
  assert.notEqual(restored.sessionId,opened.sessionId);assert.deepEqual(restored.workspace,sample.workspace);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,changed.workspace);
  const output=await decodeProject((await authority.export(restored.sessionId,restored.clientId,0)).bytes);
  assert.deepEqual(output.resources.get('attachments/a.bin'),sample.attachment);
  await assert.rejects(()=>authority.restoreCheckpoint(opened.sessionId,opened.clientId,{id:preview.id,expectedRevision:0}),/工作区在快照预览后发生变化/);
});

test('style input is planned against the service and preserves focus history',async()=>{
  const sample=await fixture(),root=await mkdtemp(join(tmpdir(),'mailuo-authority-style-'));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes),groupId=randomUUID(),anchor={kind:'node',nodeDisplayId:'node:a:letters'};
  const edit=(value)=>({type:'view.style.set',viewId:'view:layers',kind:'node',target:{scope:'node-display',nodeDisplayId:'node:a:letters'},property:'shape',value});
  const firstOp=edit('triangle'),firstIntent={operation:firstOp,anchor,before:inspectLiveStyle(sample.workspace,firstOp,anchor)};
  const requestId=randomUUID(),preview=await authority.previewLiveStyle(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,groupId,intent:firstIntent});
  const first=await authority.commitLiveStyle(opened.sessionId,opened.clientId,{previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent});
  assert.equal(first.revision,1);
  const nextOp=edit('diamond'),nextIntent={operation:nextOp,anchor,before:inspectLiveStyle(first.workspace,nextOp,anchor)},nextId=randomUUID();
  const nextPlan=await authority.previewLiveStyle(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:nextId,groupId,intent:nextIntent});
  const second=await authority.commitLiveStyle(opened.sessionId,opened.clientId,{previewId:nextPlan.previewId,expectedRevision:nextPlan.revision,requestId:nextId,intent:nextPlan.intent});
  assert.equal(inspectLiveStyle(second.workspace,nextOp,anchor).value,'diamond');
  const undo=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undo.workspace,sample.workspace);
});

test('topic plans preserve same-client focus history and reject stale restoration',async()=>{
  const workspace=JSON.parse(await readFile(new URL('../fixtures/record-fusion-context-v3.json',import.meta.url),'utf8'));
  const raw=encoder.encode(JSON.stringify(workspace)),attachment=Uint8Array.of(9,0,3),resource=(kind,path,bytes)=>({kind,path,size:bytes.length,sha256:digest(bytes)});
  const bytes=await encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'专题测试',resources:[resource('workspace','workspace.json',raw),resource('attachment','attachments/a.bin',attachment)]},resources:new Map([['workspace.json',raw],['attachments/a.bin',attachment]])});
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-authority-context-'))),opened=await authority.open(bytes),groupId=randomUUID();
  let proposed=structuredClone(workspace.contexts);proposed[0].context.label='第一步';proposed[0].context.version=3;proposed[0].context.updatedAt='2026-11-27T00:00:00Z';
  const firstId=randomUUID(),firstPlan=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:firstId,groupId,intent:{kind:'save',proposed}});
  const first=await authority.commitContext(opened.sessionId,opened.clientId,{previewId:firstPlan.previewId,expectedRevision:firstPlan.revision,requestId:firstId,intent:firstPlan.intent});
  proposed=structuredClone(first.workspace.contexts);proposed[0].context.label='第二步';const secondId=randomUUID();
  const secondPlan=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:secondId,groupId,intent:{kind:'save',proposed}});
  const second=await authority.commitContext(opened.sessionId,opened.clientId,{previewId:secondPlan.previewId,expectedRevision:secondPlan.revision,requestId:secondId,intent:secondPlan.intent});
  assert.equal(second.workspace.contexts[0].context.label,'第二步');assert.equal(second.workspace.contexts[0].context.version,3);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,workspace);
  const restoreId=randomUUID(),preview=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:3,requestId:restoreId,intent:{kind:'restore',contextId:'ctx:one',version:1,timestamp:'2026-11-27T00:00:00Z'}});
  assert.equal(preview.summary.canCommit,true);
  await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'redo'}});
  await assert.rejects(()=>authority.commitContext(opened.sessionId,opened.clientId,{previewId:preview.previewId,expectedRevision:preview.revision,requestId:restoreId,intent:preview.intent}),/预览已失效/);
});

test('topic fixed-position intent uses service-observed focus baselines',async()=>{
  const workspace=JSON.parse(await readFile(new URL('../fixtures/record-fusion-context-v3.json',import.meta.url),'utf8'));
  const raw=encoder.encode(JSON.stringify(workspace)),resource={kind:'workspace',path:'workspace.json',size:raw.length,sha256:digest(raw)};
  const bytes=await encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:'专题坐标',resources:[resource]},resources:new Map([['workspace.json',raw]])});
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-authority-pin-'))),opened=await authority.open(bytes),groupId=randomUUID();
  const pin={viewId:'view:one',contextId:'ctx:one',recordId:'a',axis:'x',rawX:'22',rawY:'21',focusInitial:'11'},before=inspectLiveContextPin(workspace,pin);
  const firstId=randomUUID(),preview=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:firstId,groupId,intent:{kind:'pin',pin},before});
  const first=await authority.commitContext(opened.sessionId,opened.clientId,{previewId:preview.previewId,expectedRevision:0,requestId:firstId,intent:preview.intent});
  const laterPin={...pin,rawX:'27'},nextId=randomUUID(),next=await authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:nextId,groupId,intent:{kind:'pin',pin:laterPin},before});
  const changed=await authority.commitContext(opened.sessionId,opened.clientId,{previewId:next.previewId,expectedRevision:1,requestId:nextId,intent:next.intent});
  assert.equal(changed.workspace.views[0].contextLayouts['ctx:one'].fixed.a.x,27);
  const undo=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undo.workspace,workspace);
  const stale={...pin,rawX:'31'};
  await assert.rejects(()=>authority.previewContext(opened.sessionId,opened.clientId,{expectedRevision:3,requestId:randomUUID(),groupId:randomUUID(),intent:{kind:'pin',pin:stale},before:inspectLiveContextPin(first.workspace,pin)}),/固定位置已变化/);
});

test('canvas link binds the chosen displays in one layer and creates one reversible transaction',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-authority-link-')),sample=await fixture();
  const authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes);
  const intent={viewId:'view:layers',sourceDisplayId:'node:a:letters',targetDisplayId:'node:b:letters',selection:{kind:'new'}};
  const requestId=randomUUID(),preview=await authority.previewCanvasLink(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.equal(preview.requiresDetails,false);
  const request={previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent};
  const linked=await authority.commitCanvasLink(opened.sessionId,opened.clientId,request);
  assert.equal(linked.revision,1);
  const added=linked.workspace.views[0].authoredDisplay.relationDisplays.find(item=>!sample.workspace.views[0].authoredDisplay.relationDisplays.some(old=>old.id===item.id));
  assert.deepEqual(added.branches.map(item=>item.nodeDisplayId),['node:a:letters','node:b:letters']);
  const reopened=new LocalProjectAuthority(root),client=await reopened.connect(opened.sessionId);
  assert.equal((await reopened.commitCanvasLink(opened.sessionId,client.clientId,request)).receipt.replayed,true);
  const undone=await reopened.commit(opened.sessionId,client.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
  const needs=await reopened.previewCanvasLink(opened.sessionId,client.clientId,{expectedRevision:2,requestId:randomUUID(),
    intent:{...intent,selection:{kind:'type',id:'fixture.correspondence'}}});
  assert.equal(needs.requiresDetails,true);
});

test('referencing an existing multi-role relation binds all branches to the chosen appearances in its layer',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-authority-reference-')),sample=await fixture();
  const authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes),requestId=randomUUID();
  const intent={viewId:'view:layers',relationId:'relation:letter',layerId:'layer:letters',bindings:{},
    canvas:{sourceDisplayId:'node:a:letters',targetDisplayId:'node:b:letters'}};
  const preview=await authority.previewRelationReference(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const request={previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent};
  const added=await authority.commitRelationReference(opened.sessionId,opened.clientId,request);
  assert.deepEqual(added.workspace.relations,sample.workspace.relations);
  const display=added.workspace.views[0].authoredDisplay.relationDisplays.find(item=>!sample.workspace.views[0].authoredDisplay.relationDisplays.some(old=>old.id===item.id));
  assert.deepEqual(display.branches.map(item=>[item.role,item.nodeDisplayId]),[['sender','node:a:letters'],['recipient','node:b:letters'],['author','node:a:letters']]);
  const restarted=new LocalProjectAuthority(root),client=await restarted.connect(opened.sessionId);
  assert.equal((await restarted.commitRelationReference(opened.sessionId,client.clientId,request)).receipt.replayed,true);
  const undone=await restarted.commit(opened.sessionId,client.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
});

test('fusion preview remains server-owned and one undo restores the complete workspace',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-authority-fusion-')),sample=await fixture();
  // The shared fixture deliberately contains an unsupported view extension;
  // this case uses only the fully understood view so fusion is actionable.
  sample.workspace.views=sample.workspace.views.filter(view=>view.id==='view:layers');
  sample.workspace.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{displays:[{nodeDisplayId:'node:a:letters',style:{shape:'diamond',fill:'#123456'}}]}};
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes),requestId=randomUUID();
  const intent={type:'record.fuse',viewId:'view:layers',displayIds:['node:a:letters','node:b:letters'],keepRecordId:'person:a',
    keepDisplayId:'node:a:letters',positionFromDisplayId:'node:a:letters',styleFromDisplayId:'node:a:letters',fields:{name:'合并对象'},branchChoices:[]};
  const preview=await authority.previewFusion(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.equal(preview.canCommit,true,JSON.stringify(preview.blockers));assert.equal('candidate' in preview,false);assert.equal('baseline' in preview,false);
  assert.equal(preview.appearance?.shape,'diamond');assert.equal(preview.appearance?.fill,'#123456');
  const request={previewId:preview.previewId,expectedRevision:preview.revision,requestId,intent:preview.intent};
  const fused=await authority.commitFusion(opened.sessionId,opened.clientId,request);
  assert.equal(fused.workspace.records.length,sample.workspace.records.length-1);
  const reopened=new LocalProjectAuthority(root),client=await reopened.connect(opened.sessionId);
  assert.equal((await reopened.commitFusion(opened.sessionId,client.clientId,request)).receipt.replayed,true);
  const undone=await reopened.commit(opened.sessionId,client.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,sample.workspace);
  const exported=await reopened.export(opened.sessionId,client.clientId,undone.revision),project=await decodeProject(exported.bytes);
  assert.deepEqual(project.resources.get('attachments/a.bin'),sample.attachment);
});

test('field intents are planned against the authority and preserve focus and redo semantics',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-field-intent-')),sample=await fixture(),authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes),groupId=randomUUID();
  const publish=async(revision,edits)=>{const requestId=randomUUID(),intent={groupId,edits},p=await authority.previewFieldIntent(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,intent});return authority.commitFieldIntent(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,previewId:p.previewId,intent:p.intent});};
  const field=value=>({kind:'record',id:'person:a',typeId:'fixture.person',field:'name',op:'set',value});
  await publish(0,[field('名称一')]);const changed=await publish(1,[field('名称二')]);
  assert.equal(changed.workspace.records.find(item=>item.id==='person:a').fields.name,'名称二');
  await assert.rejects(()=>publish(2,[{...field('不同对象'),id:'person:b'}]),/焦点目标/);
  const cancelled=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'edit',groupId,cancelGroup:true,operations:[]}});
  assert.deepEqual(cancelled.workspace,sample.workspace);
  const peer=await authority.connect(opened.sessionId),source=sample.workspace.sources[0];
  const requestId=randomUUID(),intent={groupId:randomUUID(),edits:[{kind:'source',id:source.id,field:'title',op:'set',value:'新来源'}]};
  const p=await authority.previewFieldIntent(opened.sessionId,opened.clientId,{expectedRevision:3,requestId,intent});
  const request={previewId:p.previewId,expectedRevision:3,requestId,intent:p.intent};
  const applied=await authority.commitFieldIntent(opened.sessionId,opened.clientId,request);
  assert.equal(applied.workspace.sources.find(item=>item.id===source.id).title,'新来源');
  const restarted=new LocalProjectAuthority(root),reconnected=await restarted.connect(opened.sessionId);
  assert.equal((await restarted.commitFieldIntent(opened.sessionId,reconnected.clientId,request)).receipt.replayed,true);
  await assert.rejects(()=>restarted.commitFieldIntent(opened.sessionId,reconnected.clientId,{...request,intent:{...intent,edits:[{...intent.edits[0],value:'伪造'}]}}),/reused/);
  await assert.rejects(()=>authority.previewFieldIntent(opened.sessionId,peer.clientId,{expectedRevision:3,requestId:randomUUID(),intent}),/已变化/);
  const undo=await restarted.commit(opened.sessionId,reconnected.clientId,{expectedRevision:4,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undo.workspace,sample.workspace);
});

test('source-list intent treats a missing constructor field as absent',async()=>{
  const {planFieldIntent}=await import('../../tools/field-intent-plan.mjs'),sample=await fixture(),workspace=sample.workspace;
  workspace.schema.recordTypes.find(type=>type.id==='fixture.person').fields.push({id:'constructor',dataType:'source-reference-list'});
  const record=workspace.records.find(item=>item.id==='person:a'),source=workspace.sources[0];
  assert.equal(Object.hasOwn(record.fields,'constructor'),false);
  const operations=planFieldIntent(workspace,{edits:[{kind:'record',id:record.id,field:'constructor',op:'add-source',value:source.id}]});
  assert.deepEqual(operations[0].value.fields.constructor,[source.id]);assert.equal(Object.hasOwn(record.fields,'constructor'),false);
});

test('source authoring plans field evidence and source import in the authority',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-source-authoring-')),sample=await fixture(),authority=new LocalProjectAuthority(root),opened=await authority.open(sample.bytes);
  async function publish(revision,intent){const requestId=randomUUID(),plan=await authority.previewSourceAuthoring(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,intent});const request={previewId:plan.previewId,expectedRevision:revision,requestId,intent:plan.intent};return {plan,request,result:await authority.commitSourceAuthoring(opened.sessionId,opened.clientId,request)};}
  const first=await publish(0,{kind:'field-literature',value:{recordId:'person:a',fieldId:'name',action:{kind:'create',title:'历史材料'}}});
  assert.equal(first.result.workspace.sources.find(item=>item.id===first.plan.summary.sourceId).title,'历史材料');
  assert.ok(JSON.stringify(first.result.workspace.records.find(item=>item.id==='person:a').mailuoFieldSources).includes(first.plan.summary.sourceId));
  const second=await publish(1,{kind:'source-import',value:{jsonl:JSON.stringify({id:'source:imported',title:'导入材料'})}});
  assert.equal(second.result.workspace.sources.find(item=>item.id==='source:imported').title,'导入材料');
  const restarted=new LocalProjectAuthority(root),client=await restarted.connect(opened.sessionId);
  assert.equal((await restarted.commitSourceAuthoring(opened.sessionId,client.clientId,first.request)).receipt.replayed,true);
  await assert.rejects(()=>restarted.commitFieldIntent(opened.sessionId,client.clientId,{...first.request,intent:{groupId:'other',edits:[{kind:'record',id:'person:a',field:'name',op:'set',value:'伪造'}]}}),/reused/);
  const undone=await restarted.commit(opened.sessionId,client.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undone.workspace,first.result.workspace);
});

test('type publishing and source creation are planned by the service and undo independently',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-types-source-'))),opened=await authority.create('类型和来源');
  const requestId=randomUUID(),intent={mode:'publish',target:'record',value:{label:'研究对象',version:1,fields:[{id:'name',dataType:'string'}]}};
  const schema=await authority.previewSchemaMigration(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const published=await authority.commitSchemaMigration(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:schema.previewId,intent:schema.intent});
  assert.equal(published.workspace.schema.recordTypes.find(type=>type.id===schema.typeId).label,'研究对象');
  const sourceRequest=randomUUID(),sourceIntent={kind:'source-save',value:{title:'资料标题',locator:'uri',location:'urn:example'}};
  const sourcePlan=await authority.previewSourceAuthoring(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:sourceRequest,intent:sourceIntent});
  const withSource=await authority.commitSourceAuthoring(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:sourceRequest,previewId:sourcePlan.previewId,intent:sourcePlan.intent});
  assert.equal(withSource.workspace.sources.find(source=>source.id===sourcePlan.summary.sourceId).uri,'urn:example');
  const undoSource=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undoSource.workspace,published.workspace);
  const undoSchema=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undoSchema.workspace,opened.workspace);
});

test('manual to auto preview requires confirmation and rejected commits change nothing',async()=>{
  const sample=await fixture(),layer=sample.workspace.views[0].authoredDisplay.layers.find(item=>item.id==='layer:letters');
  layer.mailuoLayoutMode='manual';
  sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layout-confirm-'))),opened=await authority.open(sample.bytes);
  const before=await authority.snapshot(opened.sessionId,opened.clientId),requestId=randomUUID();
  const intent={viewId:'view:layers',action:{type:'set-layout',id:'layer:letters',mode:'auto'}};
  const plan=await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual(plan.requiresConfirmation,[{id:'layer:letters',name:'通信'}]);
  assert.deepEqual((await authority.snapshot(opened.sessionId,opened.clientId)).workspace,before.workspace);
  const request={previewId:plan.previewId,expectedRevision:0,requestId,intent:plan.intent};
  await assert.rejects(()=>authority.commitLayerAction(opened.sessionId,opened.clientId,request),/请先确认/);
  const afterMissing=await authority.snapshot(opened.sessionId,opened.clientId);
  await assert.rejects(()=>authority.commitLayerAction(opened.sessionId,opened.clientId,{...request,confirmManualLayout:false}),/请先确认/);
  const afterFalse=await authority.snapshot(opened.sessionId,opened.clientId);
  for(const rejected of [afterMissing,afterFalse]){
    assert.deepEqual(rejected.workspace,before.workspace);
    assert.equal(rejected.revision,before.revision);
    assert.equal(rejected.canUndo,before.canUndo);
    assert.equal(rejected.canRedo,before.canRedo);
  }
  // The rejected attempts must not consume the preview or write a replay receipt: the same
  // previewId plus the same requestId still commits once, as a fresh (non-replayed) result.
  const committed=await authority.commitLayerAction(opened.sessionId,opened.clientId,{...request,confirmManualLayout:true});
  assert.equal(committed.revision,before.revision+1);
  assert.notEqual(committed.receipt?.replayed,true);
  const config=committed.workspace.views[0].authoredDisplay;
  assert.equal(config.layers.find(item=>item.id==='layer:letters').mailuoLayoutMode,'auto');
  assert.equal(config.nodeDisplays.filter(node=>node.layerId==='layer:letters').some(node=>node.position!==undefined),false);
  const undone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,before.workspace);
  const redone=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:2,requestId:randomUUID(),action:{kind:'redo'}});
  assert.equal(redone.workspace.views[0].authoredDisplay.layers.find(item=>item.id==='layer:letters').mailuoLayoutMode,'auto');
});

test('stored spaces avoid solving an unrelated automatic layer for layout, move and cut previews',async t=>{
  const calls=t.mock.method(layeredLayout,'layout');
  const sample=await fixture(config=>{
    // The automatic layer must need a solver. An empty edge set uses the
    // independent component grid, so it cannot detect an unnecessary solve.
    config.relationDisplays=config.relationDisplays.filter(d=>d.layerId==='layer:people');
    for(const [i,layer] of config.layers.entries()){
      layer.mailuoLayerSpace={format:'mailuo-authored-layer-space',version:1,scale:.01+i,originX:5*i,originY:20};
      layer.mailuoLayoutMode=i?'auto':'manual';
      if(i)layer.visible=false;
    }
    for(const node of config.nodeDisplays)if(node.layerId==='layer:people'){delete node.position;delete node.fixed;}
  });
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layout-read-')));
  const {sessionId,clientId,workspace}=await authority.open(sample.bytes);
  const viewId='view:layers',targetLayerId='layer:letters';
  const params=()=>({expectedRevision:0,requestId:randomUUID()});
  const intent={viewId,action:{type:'set-layout',id:targetLayerId,mode:'auto'}};
  const request={...params(),intent};
  // Planning a pinned geometry change needs IDs, coordinates and
  // diagnostics, never detached copies of all the record bodies.
  const clone=structuredClone;
  let copiedGraphs=0;
  const capture=t.mock.method(globalThis,'structuredClone',(value,...options)=>{
    if(value instanceof Map&&value.get('person:a')?.id==='person:a')copiedGraphs++;
    return clone(value,...options);
  });
  const plan=await authority.previewLayerAction(sessionId,clientId,request);
  assert.deepEqual(plan.requiresConfirmation,[{id:targetLayerId,name:'通信'}]);
  capture.mock.restore();
  assert.equal(copiedGraphs,0,'pinned layout should not copy every record into a render plan');
  assert.equal(calls.mock.callCount(),0,'automatic placement discards the old coordinates after confirmation');
  const move=await authority.previewDisplayMove(sessionId,clientId,{...params(),intent:{viewId,
    operation:{type:'node-display.move',id:'node:a:letters',targetLayerId,x:10,y:20,expectedEntityId:'person:a',duplicate:'keep-both'}}});
  assert.equal(move.unchanged,true);
  await authority.markCut(sessionId,clientId,{expectedRevision:0,viewId,displayIds:['node:b:letters']});
  const cut=await authority.previewCut(sessionId,clientId,{...params(),targets:[{id:'node:b:letters',targetLayerId,x:140,y:40}]});
  assert.deepEqual(cut.requiresConfirmation,[]);assert.equal(cut.canCommit,true);
  assert.equal(calls.mock.callCount(),0,'a change on the manual plane never needs the hidden automatic coordinates');
  await authority.previewLayerAction(sessionId,clientId,{...params(),intent:{viewId,action:{type:'set-layout',id:'layer:people',mode:'manual'}}});
  assert.ok(calls.mock.callCount()>0,'freezing automatic positions still solves the full geometry');
  await assert.rejects(authority.commitLayerAction(sessionId,clientId,{...request,previewId:plan.previewId,confirmManualLayout:true}),/操作预览已失效/);
  const retry={...params(),intent};
  const fresh=await authority.previewLayerAction(sessionId,clientId,retry);
  const commit={...retry,previewId:fresh.previewId};
  await assert.rejects(authority.commitLayerAction(sessionId,clientId,commit),/请先确认/);
  const changed=await authority.commitLayerAction(sessionId,clientId,{...commit,confirmManualLayout:true});
  const result=changed.workspace.views[0].authoredDisplay;
  assert.deepEqual(result.layers.map(l=>l.mailuoLayerSpace),workspace.views[0].authoredDisplay.layers.map(l=>l.mailuoLayerSpace));
  assert.ok(result.nodeDisplays.every(n=>!n.position));
  const undo=await authority.commit(sessionId,clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undo.workspace,workspace);
});

test('missing spaces on a hidden layer still require the full pre-edit geometry',async t=>{
  const calls=t.mock.method(layeredLayout,'layout');
  const sample=await fixture(config=>{
    config.layers[0].mailuoLayerSpace={format:'mailuo-authored-layer-space',version:1,scale:.02,originX:7,originY:99};
    config.layers[1].visible=false;config.layers[1].mailuoLayoutMode='auto';
    for(const node of config.nodeDisplays)if(node.layerId==='layer:people'){delete node.position;delete node.fixed;}
  });
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layout-unpinned-')));
  const {sessionId,clientId,workspace}=await authority.open(sample.bytes);
  const request={expectedRevision:0,requestId:randomUUID(),intent:{viewId:'view:layers',action:{type:'set-layout',id:'layer:letters',mode:'auto'}}};
  const plan=await authority.previewLayerAction(sessionId,clientId,request);
  assert.ok(calls.mock.callCount()>0);
  const committed=await authority.commitLayerAction(sessionId,clientId,{...request,previewId:plan.previewId,confirmManualLayout:true});
  const layers=committed.workspace.views[0].authoredDisplay.layers;
  assert.deepEqual(layers[0].mailuoLayerSpace,workspace.views[0].authoredDisplay.layers[0].mailuoLayerSpace);
  assert.ok(layers[1].mailuoLayerSpace.scale>0);
});

test('layout confirmation is required only when author positions would be removed',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layout-modes-'))),opened=await authority.open((await fixture()).bytes);
  async function preview(revision,layerId,mode){const requestId=randomUUID(),intent={viewId:'view:layers',action:{type:'set-layout',id:layerId,mode}};
    return {plan:await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:revision,requestId,intent}),requestId,intent};}
  const legacy=await preview(0,'layer:letters','auto');
  assert.equal(legacy.plan.requiresConfirmation.length,1,'legacy positions without a mode still need confirmation');
  const manual=await authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),intent:{viewId:'view:layers',action:{type:'set-layout',id:'layer:letters',mode:'manual'}}});
  assert.deepEqual(manual.requiresConfirmation,[],'manual to manual is not destructive');
  const workspace=structuredClone(opened.workspace),config=workspace.views[0].authoredDisplay;
  config.layers.find(item=>item.id==='layer:people').mailuoLayoutMode='manual';
  for(const node of config.nodeDisplays.filter(item=>item.layerId==='layer:people')){delete node.position;delete node.fixed;}
  const sample=await fixture();sample.workspace=workspace;sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(workspace))));
  const emptyAuthority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layout-empty-'))),emptyOpened=await emptyAuthority.open(sample.bytes);
  const empty=await emptyAuthority.previewLayerAction(emptyOpened.sessionId,emptyOpened.clientId,{expectedRevision:0,requestId:randomUUID(),intent:{viewId:'view:layers',action:{type:'set-layout',id:'layer:people',mode:'auto'}}});
  assert.deepEqual(empty.requiresConfirmation,[],'manual layer without positions loses nothing');
});

test('legacy fixed-only and explicit auto stale state still require confirmation',async()=>{
  async function previewFixedOnly({legacy}){
    const sample=await fixture(),config=sample.workspace.views[0].authoredDisplay,layer=config.layers.find(item=>item.id==='layer:letters');
    if(legacy)delete layer.mailuoLayoutMode;else layer.mailuoLayoutMode='auto';
    for(const node of config.nodeDisplays.filter(item=>item.layerId==='layer:letters')){delete node.position;node.fixed=true;}
    sample.bytes=await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace))));
    const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-layout-fixed-'))),opened=await authority.open(sample.bytes);
    return authority.previewLayerAction(opened.sessionId,opened.clientId,{expectedRevision:0,requestId:randomUUID(),
      intent:{viewId:'view:layers',action:{type:'set-layout',id:'layer:letters',mode:'auto'}}});
  }
  assert.equal((await previewFixedOnly({legacy:true})).requiresConfirmation.length,1,'legacy fixed-only state is authored layout state');
  assert.equal((await previewFixedOnly({legacy:false})).requiresConfirmation.length,1,'explicit auto with stale fixed state is still destructive');
});

test('schema migration without dropping fields is planned by the authority',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-schema-nondrop-'))),sample=await fixture(),opened=await authority.open(sample.bytes),old=sample.workspace.schema.recordTypes.find(item=>item.id==='fixture.person');
  const requestId=randomUUID(),intent={next:{...old,label:'更新的人物',version:old.version+1,fields:[...old.fields,{id:'note',dataType:'string'}]},drop:[],defaults:{},disableReminder:false};
  const preview=await authority.previewSchemaMigration(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,intent});
  const result=await authority.commitSchemaMigration(opened.sessionId,opened.clientId,{expectedRevision:0,requestId,previewId:preview.previewId,intent:preview.intent});
  assert.equal(result.workspace.schema.recordTypes.find(type=>type.id===old.id).label,'更新的人物');
  assert.equal(result.workspace.records.find(item=>item.id==='person:a').fields.name,sample.workspace.records.find(item=>item.id==='person:a').fields.name);
  const undo=await authority.commit(opened.sessionId,opened.clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});assert.deepEqual(undo.workspace,sample.workspace);
});

test('new manual layers keep their own plane while older manual layers freeze the pre-click transform',async()=>{
  const {defaultSpatialConfig,prepareAuthoredSpatial,composePreparedAuthoredSpatial}=await import('../../dist/spatial-engine/src/index.js');
  const {decodeWorkspaceV3}=await import('../../dist/package-io/src/index.js');
  const sample=await fixture(),view=sample.workspace.views[0],config=view.authoredDisplay;
  view.spatial={...defaultSpatialConfig(),unitScale:.035};
  const existing=config.layers[0];
  existing.mailuoLayoutMode='manual';
  config.nodeDisplays.filter(n=>n.layerId===existing.id).forEach((n,i)=>{
    n.position={x:50+100*i,y:50};n.fixed=true;
  });
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-placement-')));
  const {sessionId,clientId}=await authority.open(await encodeProject(await replaceProjectWorkspace(await decodeProject(sample.bytes),encoder.encode(JSON.stringify(sample.workspace)))));
  async function draw(w){
    const {views,editor}=await decodeWorkspaceV3(JSON.stringify(w));
    const prepared=await prepareAuthoredSpatial({view:views[0],snapshot:editor.snapshot,schema:editor.schema.toJSON()});
    const scene=composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true,useAuthoredLayerSpace:true});
    return new Map(scene.projection.nodes.filter(n=>n.kind==='record').map(n=>[n.nodeDisplayId,n.position]));
  }
  const intent={viewId:view.id,action:{type:'add-layer',name:'手动绘制',id:'manual',autoLayout:false}},requestId=randomUUID();
  const preview=await authority.previewLayerAction(sessionId,clientId,{expectedRevision:0,requestId,intent});
  const created=await authority.commitLayerAction(sessionId,clientId,{expectedRevision:0,requestId,intent:preview.intent,previewId:preview.previewId});
  const space=created.workspace.views[0].authoredDisplay.layers.at(-1).mailuoLayerSpace;
  assert.deepEqual(space,{format:'mailuo-authored-layer-space',version:1,originX:0,originY:0,scale:.035});
  async function place(layerId,x,expectedRevision){
    const requestId=randomUUID(),intent={viewId:view.id,input:{target:{kind:'existing',layerId,visible:true},position:{x,y:40},name:'附图'+x}};
    const plan=await authority.previewCanvasNode(sessionId,clientId,{requestId,intent,expectedRevision});
    const {workspace}=await authority.commitCanvasNode(sessionId,clientId,{expectedRevision,requestId,previewId:plan.previewId,intent:plan.intent});
    return {workspace,id:plan.displayId};
  }
  const before=await draw(created.workspace);
  const old=await place(existing.id,2100,1);
  const locked=await draw(old.workspace);
  for(const [id,position] of before)assert.deepEqual(locked.get(id),position);
  const first=await place('manual',-300,2),last=await place('manual',900,3);
  const after=await draw(last.workspace);
  assert.deepEqual(after.get(first.id).slice(0,2),[-300*.035,-40*.035]);
  assert.deepEqual(after.get(last.id).slice(0,2),[900*.035,-40*.035]);
  for(const [id,position] of locked)assert.deepEqual(after.get(id),position);
  const reopened=await authority.open((await authority.export(sessionId,clientId,4)).bytes);
  assert.deepEqual(await draw(reopened.workspace),after);
});

test('abandoned canvas previews expire per client without losing a peer’s pending edit',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-canvas-previews-')));
  const {sessionId,clientId}=await authority.create('画布测试');
  const peer=await authority.connect(sessionId);
  async function preview(owner,name){
    const requestId=randomUUID(),intent={viewId:'default',input:{target:{kind:'initial'},position:{x:12,y:34},name}};
    const plan=await authority.previewCanvasNode(sessionId,owner,{expectedRevision:0,requestId,intent});
    plan.record.fields.name='响应副本';
    return {expectedRevision:0,requestId,intent,previewId:plan.previewId};
  }
  const first=await preview(clientId,'未采用');
  const pending=await preview(peer.clientId,'保留');
  const replacement=await preview(clientId,'新位置');
  await assert.rejects(()=>authority.commitCanvasNode(sessionId,clientId,first),/预览已失效/);
  const result=await authority.commitCanvasNode(sessionId,peer.clientId,pending);
  assert.deepEqual(result.workspace.records.map(item=>item.fields.name),['保留']);
  await assert.rejects(()=>authority.commitCanvasNode(sessionId,clientId,replacement),/预览已失效/);
  const replay=await authority.commitCanvasNode(sessionId,peer.clientId,pending);
  assert.equal(replay.receipt.replayed,true);
  assert.deepEqual(replay.workspace,result.workspace);
});

test('listing is detached and exports recheck source bytes before reusing original resources',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-project-source-'));
  const authority=new LocalProjectAuthority(root);
  const {sessionId,clientId,workspace}=await authority.open((await fixture()).bytes);
  const checkpoint=await authority.createCheckpoint(sessionId,clientId,{expectedRevision:0,requestId:randomUUID(),name:'原件'});
  const browser=new LocalProjectAuthority(root);
  assert.equal((await browser.list())[0].checkpoints[0].id,checkpoint.id);
  const file=join(root,sessionId,'source.mlproj');
  const original=await readFile(file),damaged=Buffer.from(original);
  damaged[80]^=1;
  await writeFile(file,damaged);
  await assert.rejects(()=>browser.connect(sessionId),/项目来源校验失败/);
  await assert.rejects(()=>authority.export(sessionId,clientId,0),/项目来源校验失败/);
  await assert.rejects(()=>authority.exportCheckpoint(sessionId,clientId,{id:checkpoint.id,expectedRevision:0}),/项目来源校验失败/);
  assert.deepEqual((await authority.snapshot(sessionId,clientId)).workspace,workspace);
  await writeFile(file,original);
  const restored=await authority.export(sessionId,clientId,0);
  assert.deepEqual((await decodeProject(restored.bytes)).workspace,workspace);
  assert.deepEqual((await browser.connect(sessionId)).workspace,workspace);
});

test('a valid replacement of the same revision cannot inherit a pending canvas edit',async()=>{
  const root=await mkdtemp(join(tmpdir(),'mailuo-canvas-baseline-'));
  const authority=new LocalProjectAuthority(root);
  const {sessionId,clientId,projectId,workspace}=await authority.create('外部改动');
  const intent={viewId:'default',input:{target:{kind:'initial'},position:{x:10,y:20},name:'待提交'}};
  const request={expectedRevision:0,requestId:randomUUID(),intent};
  const plan=await authority.previewCanvasNode(sessionId,clientId,request);
  const next=structuredClone(workspace);
  next.externalMetadata='另一个版本';
  const api=createWorkspaceHistoryApi();
  const replacement=await api.startWorkspaceSession(projectId,next);
  const path=join(root,sessionId,'history','0000000000000000.json');
  const record=JSON.parse(await readFile(path,'utf8'));
  record.serialized=api.serializeWorkspaceSession(replacement);
  await writeFile(path,JSON.stringify(record)+'\n');
  await new Promise(resolve=>setImmediate(resolve));
  global.gc?.();
  await assert.rejects(()=>authority.commitCanvasNode(sessionId,clientId,{...request,previewId:plan.previewId}),/预览已失效/);
  assert.deepEqual((await authority.snapshot(sessionId,clientId)).workspace,next);
});

test('removing a parent through the layer inspector leaves its child at the root and undo restores the branch',async()=>{
  const authority=new LocalProjectAuthority(await mkdtemp(join(tmpdir(),'mailuo-topic-removal-')));
  const {sessionId,clientId}=await authority.create('主题删除');
  const viewId='default',requestId=randomUUID();
  const root=await authority.previewCanvasNode(sessionId,clientId,{expectedRevision:0,requestId,
    intent:{viewId,input:{target:{kind:'initial'},position:{x:0,y:0},name:'主干'}}});
  await authority.commitCanvasNode(sessionId,clientId,{previewId:root.previewId,expectedRevision:0,requestId,intent:root.intent});
  const branch=await authority.commit(sessionId,clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'edit',operations:[
    {type:'topic.edit',action:'child',viewId,displayId:root.displayId,name:'分支',recordId:'record:child',nodeId:'display:child',typeId:'record.default.child'}
  ]}});
  const remove={expectedRevision:2,requestId:randomUUID(),intent:{viewId,action:{type:'remove-node',id:root.displayId,entityId:root.recordId}}};
  const plan=await authority.previewLayerAction(sessionId,clientId,remove);
  const result=await authority.commitLayerAction(sessionId,clientId,{...remove,intent:plan.intent,previewId:plan.previewId});
  const nodes=result.workspace.views[0].authoredDisplay.nodeDisplays;
  assert.equal(nodes.length,1);assert.equal(nodes[0].id,'display:child');
  assert.equal(nodes[0].mailuoParentDisplayId,undefined);
  assert.deepEqual(result.workspace.records,branch.workspace.records);
  const undone=await authority.commit(sessionId,clientId,{expectedRevision:3,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,branch.workspace);
});
