import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {migrateWorkspaceV2ToV3,migrateWorkspaceV3ToV2,decodeWorkspaceV2,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {convertWorkspaceToProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {stageValidatedLayerAuthoringV3Internal as stageLayerAuthoringV3} from '../../dist/workspace-commands/src/layer-authoring.js';
import * as workspaceCommands from '../../dist/workspace-commands/src/index.js';
import {prepareWorkspaceDisplayCreationOrder,readDisplayCreationOrder,resolveLayerNavigationWithCreationOrder} from '../../dist/workspace-commands/src/display-creation-order.js';
import {planWorkspaceSelectionCopy,commitWorkspaceSelectionCopy,restoreWorkspaceSelectionCopy,
  stageCoordinatedLayerHistory,prepareWorkspaceBatchV3,
  previewNodeDeletionV3,stageNodeDeletionV3,previewNodeDeletionBatchV3,stageNodeDeletionBatchV3,
  undoNodeDeletion,defaultNodeOperations,CutClipboardController} from '../../dist/workspace-commands/src/index.js';
import {createWorkspaceStore,commitWorkspaceStore,readWorkspaceStore} from '../../tools/workspace-store.mjs';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const key='mailuoNodeCreationOrder';
const ledger=entries=>({format:'mailuo-node-display-creation-order',version:1,entries});
async function sample(){
  const w=structuredClone(fixture);w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  return migrateWorkspaceV2ToV3(w);
}
function config(w,index=0){return w.views[index].authoredDisplay;}
function add(w,id,view=0){
  const c=config(w,view);c.nodeDisplays.push({id,entityId:'person:a',layerId:c.layers[0].id});
}
async function ordered(before,proposed,mode='single'){
  return prepareWorkspaceDisplayCreationOrder(before,proposed,{mode});
}

test('confirmed single creations have stable per-view order while old and unordered batches remain unknown',async()=>{
  const before=await sample(),first=structuredClone(before);add(first,'node:new:one');
  const a=await ordered(before,first),bInput=structuredClone(a);add(bInput,'node:new:two');
  const b=await ordered(a,bInput),batch=structuredClone(b);add(batch,'node:new:three');add(batch,'node:new:four');
  const c=await ordered(b,batch,'unordered');
  assert.equal(readDisplayCreationOrder(config(c)).orders.get('node:new:one'),0);
  assert.equal(readDisplayCreationOrder(config(c)).orders.get('node:new:two'),1);
  for(const id of ['node:a:letters','node:new:three','node:new:four'])assert.equal(readDisplayCreationOrder(config(c)).orders.has(id),false);
  assert.equal(Object.hasOwn(config(before),key),false);
  assert.equal(Object.hasOwn(config(first),key),false,'planning never mutates the proposed candidate');
  assert.deepEqual((await decodeWorkspaceV3(JSON.stringify(c))).raw,c);
});

test('move preserves order, deletion removes it, and a copied display gets its own order',async()=>{
  const start=await sample(),first=structuredClone(start);add(first,'node:original');const before=await ordered(start,first);
  const move=structuredClone(before);config(move).nodeDisplays.find(x=>x.id==='node:original').layerId='layer:people';
  const moved=await ordered(before,move,'unordered');assert.equal(readDisplayCreationOrder(config(moved)).orders.get('node:original'),0);
  const copy=structuredClone(moved);add(copy,'node:copy');const copied=await ordered(moved,copy);
  assert.equal(readDisplayCreationOrder(config(copied)).orders.get('node:copy'),1);
  const del=structuredClone(copied);config(del).nodeDisplays=config(del).nodeDisplays.filter(x=>x.id!=='node:original');
  const removed=await ordered(copied,del,'unordered');assert.equal(readDisplayCreationOrder(config(removed)).orders.has('node:original'),false);
  assert.equal(readDisplayCreationOrder(config(removed)).orders.get('node:copy'),1);
});

test('real V3 cut and paste retains display identity and order through undo',async()=>{
  const initial=await sample(),proposal=structuredClone(initial);add(proposal,'node:cut');
  const before=await ordered(initial,proposal),decoded=await decodeWorkspaceV3(JSON.stringify(before));
  const viewEditor=new ViewEditor(decoded.views[0]),graph=decoded.editor.snapshot,clipboard=new CutClipboardController();
  const common={projectId:'project:order',workspaceVersion:'0.5.3',viewEditor,graph};
  clipboard.cut({...common,displayIds:['node:cut']});
  const preview=clipboard.previewPaste({...common,targets:[{id:'node:cut',targetLayerId:'layer:people',x:12,y:20,duplicate:'keep-both'}]});
  assert.equal(preview.canCommit,true,JSON.stringify(preview.conflicts));
  const staged=clipboard.stagePaste({...common,preview}),result=await prepareWorkspaceBatchV3(before,[staged.command]);
  assert.equal(readDisplayCreationOrder(config(result.workspace)).orders.get('node:cut'),0);
  assert.equal(config(result.workspace).nodeDisplays.find(node=>node.id==='node:cut').layerId,'layer:people');
  assert.deepEqual(result.workspace.views[0],staged.viewEditor.view);
  assert.equal(staged.viewEditor.undo(),true);assert.deepEqual(staged.viewEditor.view,viewEditor.view);
});

test('a real single-display copy is stamped as a new creation rather than inheriting its source',async()=>{
  const initial=await sample(),proposal=structuredClone(initial);add(proposal,'node:original');
  const before=await ordered(initial,proposal),counts=new Map();
  const ids=kind=>{const n=(counts.get(kind)??0)+1;counts.set(kind,n);return `new:${kind}:${n}`;};
  const request={viewId:'view:layers',selectedNodeDisplayIds:['node:original'],
    targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:people'}],
    recordLabels:{'person:a':'甲','person:b':'乙'},resolutions:{'node:original':{kind:'keep-both'}}};
  const plan=await planWorkspaceSelectionCopy(before,request,ids);assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const staged=await commitWorkspaceSelectionCopy(before,plan),after=staged.workspace;
  const copied=plan.nodes[0].newDisplayId;
  assert.equal(readDisplayCreationOrder(config(after)).orders.get('node:original'),0);
  assert.equal(readDisplayCreationOrder(config(after)).orders.get(copied),1);
  assert.deepEqual(await restoreWorkspaceSelectionCopy(after,staged.history,'undo'),before);
  assert.deepEqual(await restoreWorkspaceSelectionCopy(before,staged.history,'redo'),after);
});

test('a multi-display copy keeps its new displays unordered and restores the entire prior ledger',async()=>{
  const initial=await sample(),proposal=structuredClone(initial);add(proposal,'node:original');const before=await ordered(initial,proposal);
  const counts=new Map(),ids=kind=>{const n=(counts.get(kind)??0)+1;counts.set(kind,n);return `batch:${kind}:${n}`;};
  const request={viewId:'view:layers',selectedNodeDisplayIds:['node:original','node:b:letters'],
    targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:people'}],recordLabels:{'person:a':'甲','person:b':'乙'},
    resolutions:{'node:original':{kind:'keep-both'},'node:b:letters':{kind:'keep-both'}}};
  const plan=await planWorkspaceSelectionCopy(before,request,ids);assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const result=await commitWorkspaceSelectionCopy(before,plan),orders=readDisplayCreationOrder(config(result.workspace)).orders;
  assert.equal(orders.get('node:original'),0);for(const node of plan.nodes)assert.equal(orders.has(node.newDisplayId),false);
  assert.deepEqual(await restoreWorkspaceSelectionCopy(result.workspace,result.history,'undo'),before);
});

test('the common V3 authoring transaction assigns order and its existing coordinated history restores it',async()=>{
  const before=await sample(),decoded=await decodeWorkspaceV3(JSON.stringify(before)),view=new ViewEditor(decoded.views[0]);
  const input={graphOperations:[{type:'record.upsert',value:{id:'person:new',typeId:'fixture.person',schemaVersion:1,fields:{name:'New'}}}],
    display:{kind:'node',id:'node:new',recordId:'person:new',layerId:'layer:letters'}};
  const staged=stageLayerAuthoringV3(decoded.editor,view,input);
  assert.equal(readDisplayCreationOrder(staged.viewEditor.view.authoredDisplay).orders.get('node:new'),0);
  assert.equal(staged.operations.at(-1).operations[0].value[key].entries[0].nodeDisplayId,'node:new');
  await assert.rejects(prepareWorkspaceBatchV3(before,staged.operations),/explicit creation/i);
  const replay=await workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'view:layers',input);
  assert.equal(readDisplayCreationOrder(config(replay.workspace)).orders.get('node:new'),0);
  assert.deepEqual(replay.changes.find(item=>item.kind==='view').after.value,replay.workspace.views[0]);
  const unrelated=structuredClone(input);unrelated.graphOperations.unshift({type:'record.upsert',value:{...before.records[0],fields:{name:'changed'}}});
  await assert.rejects(workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'view:layers',unrelated),/creation|unrelated|only/i);
  const occupied=structuredClone(before);config(occupied)[key]={format:'future-order',version:99,keep:'original'};
  const saved=structuredClone(occupied);
  await assert.rejects(workspaceCommands.prepareWorkspaceLayerAuthoringV3(occupied,'view:layers',input),/occupied|unsupported/i);
  assert.deepEqual(occupied,saved);
  const undone=stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.viewEditor.view,view.view);assert.equal(undone.editor.snapshot.records.has('person:new'),false);
  const redone=stageCoordinatedLayerHistory(undone.editor,undone.viewEditor,staged.historyEntry,'redo');
  assert.deepEqual(redone.viewEditor.view,staged.viewEditor.view);assert.equal(redone.editor.snapshot.records.has('person:new'),true);
});

test('first V3 creation and one undo restore the full original empty view',async()=>{
  const before={format:'mailuo-workspace',formatVersion:'0.5.3',id:'empty',schema:{recordTypes:[],relationTypes:[]},
    records:[],relations:[],sources:[],views:[],exchange:{format:'mailuo-exchange',version:1}};
  const decoded=await decodeWorkspaceV3(JSON.stringify(before)),view=new ViewEditor({id:'default',positions:{}});
  const graphOperations=defaultNodeOperations(decoded.editor,{recordId:'person:first',typeId:'type:first',name:'First'});
  const input={graphOperations,initialConfig:{format:'mailuo-authored-display',version:1,
    layers:[{id:'layer:first',name:'First',visible:true,mailuoLayerDepth:{format:'mailuo-authored-layer-depth',version:1,depth:0}}],nodeDisplays:[],relationDisplays:[]},
    display:{kind:'node',id:'node:first',recordId:'person:first',layerId:'layer:first'}};
  const staged=stageLayerAuthoringV3(decoded.editor,view,input),replay=await workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'default',input);
  assert.equal(readDisplayCreationOrder(config(replay.workspace)).orders.get('node:first'),0);
  const undone=stageCoordinatedLayerHistory(staged.editor,staged.viewEditor,staged.historyEntry,'undo');
  assert.deepEqual(undone.viewEditor.view,{id:'default',positions:{}});assert.equal(undone.editor.snapshot.records.size,0);
  const redone=stageCoordinatedLayerHistory(undone.editor,undone.viewEditor,staged.historyEntry,'redo');
  assert.deepEqual(redone.viewEditor.view,staged.viewEditor.view);
  const v2={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  const old=await decodeWorkspaceV2(JSON.stringify(v2));
  assert.throws(()=>stageLayerAuthoringV3(old.editor,new ViewEditor(old.views[0]),input),/V3/);
});

test('explicit relation authoring retains existing node creation order',async()=>{
  const initial=await sample(),candidate=structuredClone(initial);add(candidate,'node:recorded');
  const before=await ordered(initial,candidate),original=before.relations[0],source=config(before).relationDisplays[0];
  const input={graphOperations:[{type:'relation.upsert',value:{...structuredClone(original),id:'relation:new'}}],
    display:{kind:'relation',id:'display:new',relationId:'relation:new',layerId:source.layerId,branches:structuredClone(source.branches)}};
  const result=await workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'view:layers',input);
  assert.deepEqual(config(result.workspace)[key],config(before)[key]);
  assert.ok(result.workspace.relations.some(item=>item.id==='relation:new'));
  assert.ok(config(result.workspace).relationDisplays.some(item=>item.id==='display:new'));
});

test('ordinary V3 imports remain unknown and cannot assert a creation by supplying a plausible ledger',async()=>{
  const before=await sample(),proposal=structuredClone(before);add(proposal,'node:cli');
  const op=w=>[{type:'view.edit',viewId:'view:layers',operations:[{type:'view.setting',key:'authoredDisplay',value:config(w)}]}];
  const imported=await prepareWorkspaceBatchV3(before,op(proposal));
  assert.equal(readDisplayCreationOrder(config(imported.workspace)).orders.has('node:cli'),false);
  const explicitlyCreated=await ordered(before,proposal);
  await assert.rejects(prepareWorkspaceBatchV3(before,op(explicitlyCreated)),/order|creat|trust/i);
  const forged=structuredClone(proposal);config(forged)[key]=ledger([{nodeDisplayId:'node:cli',order:999}]);
  await assert.rejects(prepareWorkspaceBatchV3(before,op(forged)),/order|forg|changed/i);
  const altered=structuredClone(explicitlyCreated);config(altered)[key].entries[0].order=999;
  await assert.rejects(prepareWorkspaceBatchV3(explicitlyCreated,op(altered)),/order|forg|changed/i);
});

test('a conflict cannot silently become trusted when another display is removed',async()=>{
  const before=await sample(),c=config(before);c.relationDisplays=[];
  c.nodeDisplays.push({id:'node:c:people',entityId:'person:a',layerId:'layer:people'});
  c.transitions=[{id:'to:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'to:c',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:c:people'}];
  c[key]=ledger([{nodeDisplayId:'node:a:people',order:0},{nodeDisplayId:'node:b:people',order:0},{nodeDisplayId:'node:c:people',order:1}]);
  const decoded=await decodeWorkspaceV3(JSON.stringify(before)),query=config=>resolveLayerNavigationWithCreationOrder({viewId:'view:layers',
    config,graph:decoded.editor.snapshot,schema:decoded.editor.schema,nodeDisplayId:'node:a:letters',targetLayerId:'layer:people'});
  assert.equal(query(c).kind,'choice-required');const saved=structuredClone(before);
  const proposal=structuredClone(c);proposal.nodeDisplays=proposal.nodeDisplays.filter(item=>item.id!=='node:b:people');
  const op=[{type:'view.edit',viewId:'view:layers',operations:[{type:'view.setting',key:'authoredDisplay',value:proposal}]}];
  await assert.rejects(prepareWorkspaceBatchV3(before,op),/conflict|ambiguous/i);assert.deepEqual(before,saved);
  const deletion=await previewNodeDeletionV3(before,{type:'record.delete-linked',id:'person:b',expectedRevision:0});
  assert.equal(deletion.canCommit,false);assert.ok(deletion.blockers.some(item=>item.kind==='creation-order-conflict'));
  assert.deepEqual(before,saved);
  const removeBoth=structuredClone(c);
  removeBoth.nodeDisplays=removeBoth.nodeDisplays.filter(item=>!['node:a:people','node:b:people'].includes(item.id));
  removeBoth.transitions=removeBoth.transitions.filter(item=>item.id!=='to:a');
  const clean=await prepareWorkspaceBatchV3(before,[{type:'view.edit',viewId:'view:layers',operations:[{type:'view.setting',key:'authoredDisplay',value:removeBoth}]}]);
  assert.equal(readDisplayCreationOrder(config(clean.workspace)).orders.get('node:c:people'),1);
  assert.deepEqual(before,saved);
});

test('deleting a recorded display clears its ledger entry and one undo restores both',async()=>{
  const initial=await sample(),proposal=structuredClone(initial);
  config(proposal).nodeDisplays.push({id:'node:b:ordered',entityId:'person:b',layerId:'layer:letters'});
  const before=await ordered(initial,proposal),plan=await previewNodeDeletionV3(before,{type:'record.delete-linked',id:'person:b',expectedRevision:0});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  const result=await stageNodeDeletionV3(before,plan);
  assert.equal(readDisplayCreationOrder(config(result.workspace)).orders.has('node:b:ordered'),false);
  assert.deepEqual(undoNodeDeletion(result.workspace,result.history),before);
});

test('one batch deletion removes every affected entry and restores the full ledger on undo',async()=>{
  const initial=await sample(),first=structuredClone(initial);add(first,'node:a:ordered');
  const a=await ordered(initial,first),second=structuredClone(a);
  config(second).nodeDisplays.push({id:'node:b:ordered',entityId:'person:b',layerId:'layer:letters'});
  const before=await ordered(a,second),request={type:'record.delete-linked.batch',items:[{id:'person:a'},{id:'person:b'}]};
  const preview=await previewNodeDeletionBatchV3(before,request);
  assert.equal(preview.canCommit,true,JSON.stringify(preview.blockedDeletions));
  const result=await stageNodeDeletionBatchV3(before,preview);
  assert.equal(readDisplayCreationOrder(config(result.workspace)).orders.size,0);
  assert.deepEqual(undoNodeDeletion(result.workspace,result.history),before);
});

test('order scope is per view even when two views use the same display ID',async()=>{
  const before=await sample();before.views.push({id:'view:other',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
    layers:[{id:'layer:other',name:'Other',visible:true}],nodeDisplays:[],relationDisplays:[]}});
  const first=structuredClone(before);add(first,'node:local');const a=await ordered(before,first);
  const second=structuredClone(a);add(second,'node:local',2);const b=await ordered(a,second);
  assert.equal(readDisplayCreationOrder(config(b)).orders.get('node:local'),0);
  assert.equal(readDisplayCreationOrder(config(b,2)).orders.get('node:local'),0);
});

test('unknown, duplicate and stale imported orders never become reliable candidates',async()=>{
  const w=await sample(),c=config(w);c[key]=ledger([
    {nodeDisplayId:'node:a:letters',order:2},{nodeDisplayId:'node:b:letters',order:2},
    {nodeDisplayId:'missing:display',order:7},
  ]);
  const inspected=readDisplayCreationOrder(c);
  assert.equal(inspected.orders.has('node:a:letters'),false);assert.equal(inspected.orders.has('node:b:letters'),false);
  assert.ok(inspected.issues.some(x=>x.kind==='duplicate-order'));
  assert.ok(inspected.issues.some(x=>x.kind==='display-missing'));
  const before=structuredClone(w),candidate=structuredClone(w);add(candidate,'missing:display');
  await assert.rejects(ordered(w,candidate),/order|reserved|conflict/i);assert.deepEqual(w,before);
});

test('stale ledger entries still participate in conflict detection and remain reserved',async()=>{
  const before=await sample(),c=config(before);c.relationDisplays=[];
  c.nodeDisplays=c.nodeDisplays.filter(item=>item.id!=='node:b:people');
  c.nodeDisplays.push({id:'node:c:people',entityId:'person:a',layerId:'layer:people'});
  c.transitions=[{id:'to:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'to:c',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:c:people'}];
  c[key]=ledger([{nodeDisplayId:'node:a:people',order:0},{nodeDisplayId:'node:b:people',order:0},{nodeDisplayId:'node:c:people',order:1}]);
  const checked=readDisplayCreationOrder(c);
  assert.equal(checked.orders.has('node:a:people'),false);
  assert.ok(checked.issues.some(issue=>issue.kind==='duplicate-order'&&issue.order===0));
  assert.ok(checked.issues.some(issue=>issue.kind==='display-missing'&&issue.nodeDisplayId==='node:b:people'));
  const decoded=await decodeWorkspaceV3(JSON.stringify(before));
  const result=resolveLayerNavigationWithCreationOrder({viewId:'view:layers',config:c,graph:decoded.editor.snapshot,
    schema:decoded.editor.schema,nodeDisplayId:'node:a:letters',targetLayerId:'layer:people'});
  assert.equal(result.kind,'choice-required');
  const proposal=structuredClone(before);add(proposal,'node:new');
  const after=await ordered(before,proposal);
  assert.equal(readDisplayCreationOrder(config(after)).orders.get('node:new'),2);
  assert.equal(config(after)[key].entries.find(item=>item.nodeDisplayId==='node:b:people').order,0);
});

test('single creation allocates above every ledger entry including missing displays',async()=>{
  const before=await sample();config(before)[key]=ledger([{nodeDisplayId:'node:a:people',order:0},{nodeDisplayId:'node:missing',order:1}]);
  const input={graphOperations:[{type:'record.upsert',value:{id:'person:new',typeId:'fixture.person',schemaVersion:1,fields:{name:'New'}}}],
    display:{kind:'node',id:'node:new',recordId:'person:new',layerId:'layer:letters'}};
  const saved=structuredClone(before),result=await workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'view:layers',input);
  assert.equal(readDisplayCreationOrder(config(result.workspace)).orders.get('node:new'),2);
  assert.deepEqual(config(result.workspace)[key].entries.find(item=>item.nodeDisplayId==='node:missing'),{nodeDisplayId:'node:missing',order:1});
  assert.deepEqual(before,saved);
});

test('migration stops if legacy data already occupies the order field and preserves unrelated extensions',async()=>{
  const old={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  config(old).otherExtension={keep:[1,null]};
  const migrated=await migrateWorkspaceV2ToV3(old);
  assert.deepEqual(config(migrated).otherExtension,{keep:[1,null]});
  config(old)[key]=ledger([{nodeDisplayId:'node:a:letters',order:0}]);
  const saved=structuredClone(old);
  await assert.rejects(migrateWorkspaceV2ToV3(old),/order.*occupied|occupied.*order/i);
  assert.deepEqual(old,saved);
  const proposed=structuredClone(migrated);add(proposed,'node:new');
  const orderedV3=await ordered(migrated,proposed);
  await assert.rejects(migrateWorkspaceV3ToV2(orderedV3),/order.*downgrad|downgrad.*order/i);
});

test('navigation chooses only a uniquely ordered live candidate and asks when any candidate is unknown or conflicting',async()=>{
  const before=await sample(),c=config(before);
  c.transitions=[{id:'t:a',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'t:b',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'}];
  c[key]=ledger([{nodeDisplayId:'node:a:people',order:3},{nodeDisplayId:'node:b:people',order:1}]);
  const decoded=await decodeWorkspaceV3(JSON.stringify(before)),query=()=>resolveLayerNavigationWithCreationOrder({
    viewId:'view:layers',config:c,graph:decoded.editor.snapshot,schema:decoded.editor.schema,
    nodeDisplayId:'node:a:letters',targetLayerId:'layer:people'});
  assert.equal(query().target.nodeDisplayId,'node:b:people');
  c[key].entries.pop();assert.equal(query().kind,'choice-required');
  c[key].entries.push({nodeDisplayId:'node:b:people',order:3});assert.equal(query().kind,'choice-required');
});

test('in-flight edits to the original candidate or workspace are rejected rather than published',async()=>{
  const before=await sample(),candidate=structuredClone(before);add(candidate,'node:new');
  const pending=ordered(before,candidate);before.views[0].label='concurrent';
  await assert.rejects(pending,/changed|stale/i);
  assert.equal(before.views[0].label,'concurrent');assert.equal(Object.hasOwn(config(before),key),false);
});

test('cancelled and failed preparation cannot consume a committed order',async()=>{
  const before=await sample(),cancelled=structuredClone(before);add(cancelled,'node:cancelled');
  const preview=await ordered(before,cancelled);assert.equal(readDisplayCreationOrder(config(preview)).orders.get('node:cancelled'),0);
  const invalid=structuredClone(before);add(invalid,'node:bad:one');add(invalid,'node:bad:two');
  await assert.rejects(ordered(before,invalid),/single|exactly/i);
  const next=structuredClone(before);add(next,'node:committed');const result=await ordered(before,next);
  assert.equal(readDisplayCreationOrder(config(result)).orders.get('node:committed'),0);
  assert.equal(Object.hasOwn(config(before),key),false);
});

test('a late concurrent input mutation is detected before returning the candidate',async()=>{
  const before=await sample(),bytes=Buffer.from('original bytes');
  before.exchange.origin={kind:'workspace',name:'input.json',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
  const candidate=structuredClone(before);add(candidate,'node:new');
  const digest=crypto.subtle.digest.bind(crypto.subtle);let calls=0,changed=false;
  crypto.subtle.digest=async(...args)=>{calls++;if(calls===2){before.views[0].label='concurrent';changed=true;}return digest(...args);};
  try{await assert.rejects(ordered(before,candidate),/changed|stale/i);assert.equal(changed,true);}
  finally{crypto.subtle.digest=digest;}
});

test('generic V3 preparation rejects late mutations of the original workspace or request',async()=>{
  for(const target of ['workspace','request']){
    const before=await sample(),bytes=Buffer.from('original bytes');
    before.exchange.origin={kind:'workspace',name:'input.json',size:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
    const proposal=structuredClone(before);add(proposal,'node:new');
    const operations=[{type:'view.edit',viewId:'view:layers',operations:[{type:'view.setting',key:'authoredDisplay',value:config(proposal)}]}];
    const digest=crypto.subtle.digest.bind(crypto.subtle);let calls=0,changed=false;
    crypto.subtle.digest=async(...args)=>{calls++;if(calls===2){
      if(target==='workspace')before.views[0].label='concurrent';else operations[0].operations[0].value.nodeDisplays[0].fixed=false;
      changed=true;
    }return digest(...args);};
    try{await assert.rejects(prepareWorkspaceBatchV3(before,operations),/changed|stale/i);assert.equal(changed,true);}
    finally{crypto.subtle.digest=digest;}
  }
});

test('special V3 deletion branches use captured requests and reject mutations during preparation',async()=>{
  for(const kind of ['single','batch']){
    const before=await sample(),bytes=Buffer.from('original bytes');
    before.exchange.origin={kind:'workspace',name:'input.json',size:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
    const saved=structuredClone(before),operations=kind==='single'
      ?[{type:'record.delete-linked',id:'person:b',expectedRevision:0}]
      :[{type:'record.delete-linked.batch',items:[{id:'person:b',expectedRevision:0}]}];
    const digest=crypto.subtle.digest.bind(crypto.subtle);let calls=0,changed=false;
    crypto.subtle.digest=async(...args)=>{calls++;if(calls===2){
      if(kind==='single')operations[0].id='person:a';else operations[0].items[0].id='person:a';
      changed=true;
    }return digest(...args);};
    try{await assert.rejects(prepareWorkspaceBatchV3(before,operations),/changed|stale/i);assert.equal(changed,true);assert.deepEqual(before,saved);}
    finally{crypto.subtle.digest=digest;}
  }
});

test('direct V3 deletion preview and stage capture caller inputs and revalidate the full preview',async()=>{
  const before=await sample(),bytes=Buffer.from('snapshot data');
  before.exchange.origin={kind:'workspace',name:'input.json',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
  const saved=structuredClone(before),op={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const digest=crypto.subtle.digest.bind(crypto.subtle);let calls=0,changed=false;
  crypto.subtle.digest=async(...args)=>{if(++calls===1){op.id='person:a';changed=true;}return digest(...args);};
  try{await assert.rejects(previewNodeDeletionV3(before,op),/changed|stale/i);assert.equal(changed,true);assert.deepEqual(before,saved);}
  finally{crypto.subtle.digest=digest;}
  const original=await previewNodeDeletionV3(before,{type:'record.delete-linked',id:'person:b',expectedRevision:0});
  const modified=structuredClone(original);modified.recordLabel='misleading preview';
  await assert.rejects(stageNodeDeletionV3(before,modified),/preview.*changed|changed.*preview/i);
  calls=0;changed=false;crypto.subtle.digest=async(...args)=>{if(++calls===2){original.operation={type:'record.delete-linked',id:'person:a'};changed=true;}return digest(...args);};
  try{await assert.rejects(stageNodeDeletionV3(before,original),/changed|stale/i);assert.equal(changed,true);assert.deepEqual(before,saved);}
  finally{crypto.subtle.digest=digest;}
});

test('V2 deletion preview and direct V3 pending repair reject in-flight request changes',async()=>{
  const bytes=Buffer.from('snapshot data'),origin={kind:'workspace',name:'input.json',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
  const v2={...structuredClone(fixture),formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1,origin}};
  const operation={type:'record.delete-linked',id:'person:b',expectedRevision:0},digest=crypto.subtle.digest.bind(crypto.subtle);
  let calls=0,changed=false;
  crypto.subtle.digest=async(...args)=>{if(++calls===1){operation.id='person:a';changed=true;}return digest(...args);};
  try{await assert.rejects(workspaceCommands.previewNodeDeletionV2(v2,operation),/changed|stale/i);assert.equal(changed,true);}
  finally{crypto.subtle.digest=digest;}
  const raw=structuredClone(v2);raw.schema.relationTypes[0].roles.recipient.min=1;
  const source=await migrateWorkspaceV2ToV3(raw),deletion={type:'record.delete-linked',id:'person:b',expectedRevision:0};
  const pending=(await stageNodeDeletionV3(source,await previewNodeDeletionV3(source,deletion))).workspace;
  const request={type:'relation.pending.update',id:'relation:letter',expectedRevision:1,fields:{alias:'before'}};
  calls=0;changed=false;crypto.subtle.digest=async(...args)=>{if(++calls===1){request.fields.alias='after';changed=true;}return digest(...args);};
  try{await assert.rejects(workspaceCommands.updatePendingRelationV3(pending,request),/changed|stale/i);assert.equal(changed,true);}
  finally{crypto.subtle.digest=digest;}
});

test('confirmed creation rejects a request changed while its workspace is being validated',async()=>{
  const before=await sample(),bytes=Buffer.from('original bytes');
  before.exchange.origin={kind:'workspace',name:'input.json',size:bytes.length,
    sha256:createHash('sha256').update(bytes).digest('hex'),base64:bytes.toString('base64')};
  const input={graphOperations:[{type:'record.upsert',value:{id:'person:new',typeId:'fixture.person',schemaVersion:1,fields:{name:'New'}}}],
    display:{kind:'node',id:'node:new',recordId:'person:new',layerId:'layer:letters'}};
  const saved=structuredClone(before),digest=crypto.subtle.digest.bind(crypto.subtle);let calls=0,changed=false;
  crypto.subtle.digest=async(...args)=>{calls++;if(calls===2){input.display.id='node:changed';changed=true;}return digest(...args);};
  try{await assert.rejects(workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'view:layers',input),/changed|stale/i);
    assert.equal(changed,true);assert.deepEqual(before,saved);}
  finally{crypto.subtle.digest=digest;}
});

test('the V3 CLI creates one explicitly authored display while retaining the input file',async()=>{
  const before=await sample(),input={graphOperations:[{type:'record.upsert',value:{id:'person:cli',typeId:'fixture.person',schemaVersion:1,fields:{name:'CLI'}}}],
    display:{kind:'node',id:'node:cli:created',recordId:'person:cli',layerId:'layer:letters'}};
  const temp=await mkdtemp(join(tmpdir(),'mailuo-order-cli-')),actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-order-cli-'));
  try{
    const source=join(actual,'source.json'),ops=join(actual,'ops.json'),out=join(actual,'output.json'),bytes=Buffer.from(JSON.stringify(before));
    await writeFile(source,bytes,{flag:'wx'});
    await writeFile(ops,JSON.stringify([{type:'layer.author.create',viewId:'view:layers',creation:input}]),{flag:'wx'});
    const run=(...args)=>spawnSync(process.execPath,['tools/workspace-edit.mjs',...args],{encoding:'utf8'});
    const description=run('operations','describe','layer.author.create','--json','--version','3');
    assert.equal(description.status,0,description.stderr);
    const alternatives=JSON.parse(description.stdout).operation.input.properties.creation.properties.display.oneOf;
    assert.deepEqual(alternatives.map(item=>item.properties.kind.const),['node','relation']);
    const apply=run('apply','--workspace',source,'--operations',ops,'--output',out);
    assert.equal(apply.status,0,apply.stderr);assert.deepEqual(await readFile(source),bytes);
    const result=JSON.parse(await readFile(out,'utf8'));
    assert.equal(readDisplayCreationOrder(config(result)).orders.get('node:cli:created'),0);
    assert.ok(result.records.some(record=>record.id==='person:cli'));
  }finally{await rm(actual,{recursive:true,force:true});}
});

test('a project file preserves the ledger through a separate process and retains original bytes',async()=>{
  const before=await sample(),proposal=structuredClone(before);add(proposal,'node:project');
  const candidate=await ordered(before,proposal),original=Buffer.from(JSON.stringify(before));
  const source=await convertWorkspaceToProject(original,{name:'order test',sourceName:'before.json'});
  const project=await decodeProject(source),updated=await replaceProjectWorkspace(project,Buffer.from(JSON.stringify(candidate)));
  const bytes=await encodeProject(updated),temp=await mkdtemp(join(tmpdir(),'mailuo-order-project-'));
  const actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-order-project-'));
  try{
    const file=join(actual,'project.mlproj');await writeFile(file,bytes,{flag:'wx'});
    const script="import {readFile} from 'node:fs/promises';import {decodeProject} from './dist/project-files/src/index.js';const p=await decodeProject(await readFile(process.argv[1]));process.stdout.write(JSON.stringify(p.workspace));";
    const child=spawnSync(process.execPath,['--input-type=module','-e',script,file],{encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);const reopened=JSON.parse(child.stdout);
    assert.equal(readDisplayCreationOrder(config(reopened)).orders.get('node:project'),0);
    assert.deepEqual(Buffer.from((await decodeProject(await readFile(file))).resources.get('original/input')),original);
  }finally{await rm(actual,{recursive:true,force:true});}
});

test('callers cannot forge existing order, mutate a display identity, or use malformed occupied metadata',async()=>{
  const w=await sample(),proposal=structuredClone(w);add(proposal,'node:first');const before=await ordered(w,proposal);
  const forged=structuredClone(before);config(forged)[key].entries[0].order=99;
  await assert.rejects(ordered(before,forged,'unordered'),/order|changed|forg/i);
  const changed=structuredClone(before);config(changed).nodeDisplays.find(x=>x.id==='node:first').entityId='person:b';
  await assert.rejects(ordered(before,changed,'unordered'),/identity|entity/i);
  const occupied=structuredClone(w);config(occupied)[key]={format:'future-order',version:99,secret:'retain'};
  const candidate=structuredClone(occupied);add(candidate,'node:new');const snapshot=structuredClone(occupied);
  await assert.rejects(ordered(occupied,candidate),/order|occupied|unsupported/i);assert.deepEqual(occupied,snapshot);
});

test('undo restores the entire prior view, a divergent creation clears redo, and ordinal reuse is not identity reuse',async()=>{
  const before=await sample(),decoded=await decodeWorkspaceV3(JSON.stringify(before));
  const editor=new ViewEditor(decoded.views[0]),proposal=structuredClone(before);add(proposal,'node:undone');
  const created=await ordered(before,proposal);
  editor.transact([{type:'view.setting',key:'authoredDisplay',value:config(created)}],decoded.editor.snapshot);
  assert.equal(editor.undo(),true);assert.deepEqual(editor.view,before.views[0]);assert.equal(editor.canRedo,true);
  const next=structuredClone(before);add(next,'node:replacement');const committed=await ordered(before,next);
  editor.transact([{type:'view.setting',key:'authoredDisplay',value:config(committed)}],decoded.editor.snapshot);
  assert.equal(editor.canRedo,false);assert.equal(readDisplayCreationOrder(config(committed)).orders.get('node:replacement'),0);
  assert.notEqual('node:replacement','node:undone');
});

test('two proposals require store CAS; a retry re-reads the committed order and survives reopening',async()=>{
  const before=await sample();
  const creation=id=>({graphOperations:[{type:'record.upsert',value:{id:`person:${id}`,typeId:'fixture.person',schemaVersion:1,fields:{name:id}}}],
    display:{kind:'node',id:`node:${id}`,recordId:`person:${id}`,layerId:'layer:letters'}});
  const a=(await workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'view:layers',creation('one'))).workspace;
  const b=(await workspaceCommands.prepareWorkspaceLayerAuthoringV3(before,'view:layers',creation('two'))).workspace;
  assert.equal(readDisplayCreationOrder(config(a)).orders.get('node:one'),0);
  assert.equal(readDisplayCreationOrder(config(b)).orders.get('node:two'),0);
  const temp=await mkdtemp(join(tmpdir(),'mailuo-order-test-')),actual=await realpath(temp),root=await realpath(tmpdir());
  assert.equal(dirname(actual).toLowerCase(),root.toLowerCase());assert.ok(basename(actual).startsWith('mailuo-order-test-'));
  try{
    const store=join(actual,'store');await createWorkspaceStore(store,before);
    const operation=id=>[{type:'layer.author.create',viewId:'view:layers',creation:creation(id)}];
    const first=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'first',operations:operation('one')});
    const replay=await commitWorkspaceStore(store,{expectedRevision:0,requestId:'first',operations:operation('one')});
    assert.equal(first.replayed,false);assert.equal(replay.replayed,true);
    await assert.rejects(commitWorkspaceStore(store,{expectedRevision:0,requestId:'second',operations:operation('two')}),/stale|revision/i);
    const current=(await readWorkspaceStore(store)).workspace;
    const c=(await workspaceCommands.prepareWorkspaceLayerAuthoringV3(current,'view:layers',creation('two'))).workspace;
    assert.equal(readDisplayCreationOrder(config(c)).orders.get('node:two'),1);
    await commitWorkspaceStore(store,{expectedRevision:1,requestId:'second',operations:operation('two')});
    const reopened=(await readWorkspaceStore(store)).workspace;
    assert.equal(readDisplayCreationOrder(config(reopened)).orders.get('node:one'),0);
    assert.equal(readDisplayCreationOrder(config(reopened)).orders.get('node:two'),1);
  }finally{await rm(actual,{recursive:true,force:true});}
});
