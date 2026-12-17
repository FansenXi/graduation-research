import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2,decodeWorkspaceV3,importPack} from '../../dist/package-io/src/index.js';
import {applyNodeDisplayMoves,checkAuthoredDisplay} from '../../dist/view-engine/src/index.js';
import {applyTopicEdit} from '../../dist/workspace-commands/src/topic-edit.js';
import {planCrossViewCut} from '../../dist/workspace-commands/src/cross-view-cut.js';
import {previewNodeDisplayDeletion} from '../../dist/workspace-commands/src/node-display-deletion.js';
import {previewRecordFusion,planSelectedLayerCopy,prepareWorkspaceBatch,previewNodeDeletionBatchV3,stageNodeDeletionBatchV3}
  from '../../dist/workspace-commands/src/index.js';

const source=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const viewId='view:layers',a='node:a:letters',b='node:b:letters',second='node:a:people';
const config=w=>w.views[0].authoredDisplay;
const get=(w,id)=>config(w).nodeDisplays.find(n=>n.id===id);
function sample(version='0.5.3'){
  const w=structuredClone(source);
  if(version!=='0.5.1'){w.formatVersion=version;w.exchange={format:'mailuo-exchange',version:1};}
  w.views[1]={...structuredClone(w.views[0]),id:'view:other'};
  return w;
}
const parent=(displayId,parentId)=>({type:'topic.edit',action:'parent',viewId,displayId,parentId});
const collapse=(displayId,collapsed=true)=>({type:'topic.edit',action:'collapse',viewId,displayId,collapsed});
const add=(displayId,name,action='child')=>({type:'topic.edit',viewId,action,displayId,name,
  recordId:'record:'+name,nodeId:'node:'+name,typeId:'record.default.'+name});
const branch=(base=sample())=>applyTopicEdit(applyTopicEdit(base,add(a,'prep')),add('node:prep','tire'));

test('a record can have different parents in different views without creating a relation',async()=>{
  const w=sample(),before=structuredClone(w);
  const first=applyTopicEdit(w,parent(b,a));
  const both=applyTopicEdit(first,{...parent(a,b),viewId:'view:other'});
  assert.deepEqual(w,before);
  assert.equal(get(both,b).mailuoParentDisplayId,a);
  assert.equal(get(both,a).mailuoParentDisplayId,undefined);
  assert.equal(get(both,second).mailuoParentDisplayId,undefined);
  assert.equal(both.views[1].authoredDisplay.nodeDisplays.find(n=>n.id===a).mailuoParentDisplayId,b);
  for(const key of ['relations','records','sources','schema'])assert.deepEqual(both[key],w[key]);
  assert.deepEqual(config(both).relationDisplays,config(w).relationDisplays);
  assert.deepEqual((await decodeWorkspaceV3(JSON.stringify(both))).raw,both);
  assert.deepEqual(applyTopicEdit(first,parent(b,null)),before);
});

test('child and sibling reuse one safe type, preserve manual coordinates and stay readable on legacy versions',async()=>{
  for(const version of ['0.5.1','0.5.2','0.5.3']){
    const w=sample(version);
    const child=applyTopicEdit(w,{...add(a,'prep'),name:'  出发前准备  '});
    const sibling=applyTopicEdit(child,add('node:prep','rest','sibling'));
    const top=applyTopicEdit(sibling,add(a,'newRoot','sibling'));
    assert.deepEqual(top.records.slice(-3).map(r=>r.fields.name),['出发前准备','rest','newRoot']);
    assert.deepEqual(top.records.slice(-3).map(r=>r.typeId),Array(3).fill('record.default.prep'));
    assert.equal(top.schema.recordTypes.length,w.schema.recordTypes.length+1);
    assert.equal(get(top,'node:prep').mailuoParentDisplayId,a);
    assert.equal(get(top,'node:rest').mailuoParentDisplayId,a);
    assert.equal(get(top,'node:newRoot').mailuoParentDisplayId,undefined);
    assert.equal(get(top,'node:prep').fixed,true);
    assert.notDeepEqual(get(top,'node:prep').position,get(top,'node:rest').position);
    for(const node of config(w).nodeDisplays)assert.deepEqual(get(top,node.id),node);
    assert.deepEqual(top.views[1],w.views[1]);
    assert.equal(top.formatVersion,version);
    if(version==='0.5.1')importPack(top);
    else await (version==='0.5.2'?decodeWorkspaceV2:decodeWorkspaceV3)(JSON.stringify(top));
  }
});

test('automatic layers keep new topics unfixed and insert next siblings beside their anchor',()=>{
  const w=sample();
  config(w).layers[0].mailuoLayoutMode='auto';
  w.schema.recordTypes.push({id:'record.default.old',label:'默认空类型',version:2,fields:[{id:'name',dataType:'string',required:true}]});
  const first=applyTopicEdit(w,add(a,'first'));
  const end=applyTopicEdit(first,add(a,'end'));
  const middle=applyTopicEdit(end,add('node:first','middle','sibling'));
  const children=config(middle).nodeDisplays.filter(n=>n.mailuoParentDisplayId===a);
  assert.deepEqual(children.map(n=>n.id),['node:first','node:middle','node:end']);
  assert.ok(children.every(n=>!Object.hasOwn(n,'fixed')&&!Object.hasOwn(n,'position')));
  assert.equal(middle.records.at(-1).typeId,'record.default.first');
});

test('adding or moving under a folded topic expands only the destination path',()=>{
  const w=branch();
  const folded=applyTopicEdit(applyTopicEdit(w,collapse('node:prep')),collapse(a));
  assert.equal(get(folded,a).mailuoCollapsed,true);
  assert.deepEqual(applyTopicEdit(applyTopicEdit(folded,collapse(a,false)),collapse('node:prep',false)),w);
  const moved=applyTopicEdit(folded,parent(b,'node:tire'));
  assert.equal(get(moved,a).mailuoCollapsed,undefined);
  assert.equal(get(moved,'node:prep').mailuoCollapsed,undefined);
  assert.equal(get(moved,b).mailuoParentDisplayId,'node:tire');
  const added=applyTopicEdit(folded,add(a,'rest'));
  assert.equal(get(added,a).mailuoCollapsed,undefined);
  assert.equal(get(added,'node:prep').mailuoCollapsed,true);
  assert.equal(get(applyTopicEdit(folded,parent('node:prep',null)),a).mailuoCollapsed,undefined);
});

test('bad requests, stale displays and occupied identities cannot mutate the input',()=>{
  const w=branch();
  w.vendor={reservation:'node:pending'};
  const before=structuredClone(w),creation=add(a,'fresh');
  for(const bad of [
    parent(a,'node:tire'),parent(a,a),parent(a,second),parent(a,'missing'),parent(a,undefined),
    collapse(b),collapse(a,'true'),{...collapse(a),extra:1},{...creation,name:' '},
    {...creation,recordId:'person:a'},{...creation,nodeId:a},{...creation,nodeId:'node:pending'},
    {...creation,action:'unknown'},{...creation,viewId:'missing'},{...creation,typeId:''}
  ])assert.throws(()=>applyTopicEdit(w,bad),JSON.stringify(bad));
  assert.deepEqual(w,before);
});

test('import rejects broken parent paths and handles deep forests iteratively',()=>{
  const w=sample(),c=config(w);
  for(const patch of [{mailuoParentDisplayId:''},{mailuoParentDisplayId:a},{mailuoParentDisplayId:'missing'},
    {mailuoParentDisplayId:second},{mailuoCollapsed:1}]){
    const invalid=structuredClone(c);Object.assign(invalid.nodeDisplays[0],patch);
    assert.throws(()=>checkAuthoredDisplay(invalid));
  }
  const count=12000;
  c.nodeDisplays=Array.from({length:count},(_,i)=>({id:'n'+i,layerId:'layer:letters',entityId:'person:a',
    ...(i===count-1?{}:{mailuoParentDisplayId:'n'+(i+1)})}));
  assert.equal(checkAuthoredDisplay(c),true);
  c.nodeDisplays.at(-1).mailuoParentDisplayId='n0';
  assert.throws(()=>checkAuthoredDisplay(c),/下级/);
});

test('removing a parent display or deleting its record promotes its children without losing their subtrees',async()=>{
  const before=applyTopicEdit(branch(),collapse(a));
  const displayPlan=await previewNodeDisplayDeletion(before,{viewId,displayIds:[a]});
  const displays=displayPlan.operations[0].operations.find(op=>op.key==='authoredDisplay').value.nodeDisplays;
  assert.equal(displays.find(n=>n.id==='node:prep').mailuoParentDisplayId,undefined);
  assert.equal(displays.find(n=>n.id==='node:tire').mailuoParentDisplayId,'node:prep');
  const plan=await previewNodeDeletionBatchV3(before,{type:'record.delete-linked.batch',items:[{id:'record:prep'}]});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockedDeletions));
  const {workspace:after}=await stageNodeDeletionBatchV3(before,plan);
  assert.equal(get(after,'node:tire').mailuoParentDisplayId,undefined);
  assert.equal(get(after,a).mailuoCollapsed,undefined);
});

test('moving a branch keeps internal parents, but splits at a layer boundary',async()=>{
  const w=branch(),graph=(await decodeWorkspaceV3(JSON.stringify(w))).editor.snapshot;
  const move=id=>({type:'node-display.move',id,targetLayerId:'layer:people',x:200,y:0});
  const both=applyNodeDisplayMoves(w.views[0],graph,[move('node:prep'),move('node:tire')]);
  assert.equal(both.nodeDisplays.find(n=>n.id==='node:prep').mailuoParentDisplayId,undefined);
  assert.equal(both.nodeDisplays.find(n=>n.id==='node:tire').mailuoParentDisplayId,'node:prep');
  const one=applyNodeDisplayMoves(w.views[0],graph,[move('node:prep')]);
  assert.ok(one.nodeDisplays.every(n=>!n.mailuoParentDisplayId));
  assert.equal(checkAuthoredDisplay(one),true);
});

test('a layer copy maps internal parents to the new displays and drops the external parent',()=>{
  const w=branch(sample('0.5.1')),ids=['node:tire','node:prep'];
  const plan=planSelectedLayerCopy(w.views[0],importPack(w).editor.snapshot,{selectedNodeDisplayIds:ids,
    targets:[{sourceLayerId:'layer:letters',newLayer:{id:'copy',name:'副本',visible:true}}],citations:[]},
    (kind,original)=>'copy:'+original);
  assert.equal(plan.canCommit,true);
  const out=prepareWorkspaceBatch(w,plan.operations).workspace;
  assert.equal(get(out,'copy:node:tire').mailuoParentDisplayId,'copy:node:prep');
  assert.equal(get(out,'copy:node:prep').mailuoParentDisplayId,undefined);
  assert.equal(get(out,'node:prep').mailuoParentDisplayId,a);
});

test('cross-view cut cannot attach a branch to a namesake parent outside the selection',async()=>{
  const w=branch();
  const plan=await planCrossViewCut(w,viewId,'view:other',['node:tire','node:prep'].map((id,i)=>({id,targetLayerId:'layer:letters',x:520,y:i*100})));
  assert.equal(plan.canCommit,true);
  const displays=plan.operations[1].operations.find(op=>op.key==='authoredDisplay').value.nodeDisplays;
  assert.equal(displays.find(n=>n.id===plan.nodeIds['node:prep']).mailuoParentDisplayId,undefined);
  assert.equal(displays.find(n=>n.id===plan.nodeIds['node:tire']).mailuoParentDisplayId,plan.nodeIds['node:prep']);
});

test('merging two records retains children of a removed display as roots',async()=>{
  const w=sample();
  w.relations=[];w.views.pop();w.views[0].positions={};config(w).relationDisplays=[];
  const child=applyTopicEdit(w,add(b,'sub'));
  const folded=applyTopicEdit(child,collapse(b));
  const before=structuredClone(folded);
  const plan=await previewRecordFusion(folded,{type:'record.fuse',viewId,displayIds:[a,b],keepRecordId:'person:a',
    keepDisplayId:a,positionFromDisplayId:a,styleFromDisplayId:a,fields:{name:'甲'},branchChoices:[]});
  assert.equal(plan.canCommit,true,JSON.stringify(plan.blockers));
  assert.deepEqual(folded,before);
  assert.equal(get(plan.candidate,b),undefined);
  assert.equal(get(plan.candidate,'node:sub').mailuoParentDisplayId,undefined);
  await decodeWorkspaceV3(JSON.stringify(plan.candidate));
});

test('reusing a selected parent in the destination links the new child to that precise display',()=>{
  const w=applyTopicEdit(sample('0.5.1'),add(a,'prep'));
  const plan=planSelectedLayerCopy(w.views[0],importPack(w).editor.snapshot,{
    selectedNodeDisplayIds:[a,'node:prep'],targets:[{sourceLayerId:'layer:letters',existingLayerId:'layer:people'}],
    recordLabels:{'person:a':'甲','person:b':'乙','record:prep':'准备'},
    resolutions:{[a]:{kind:'reuse-display',displayId:second}},citations:[]},(kind,original)=>'copy:'+original);
  assert.equal(plan.canCommit,true,JSON.stringify(plan.conflicts));
  const {workspace:after}=prepareWorkspaceBatch(w,plan.operations);
  assert.equal(get(after,'copy:node:prep').mailuoParentDisplayId,second);
  assert.deepEqual(get(after,second),get(w,second));
});

test('automatic topic insertion and display deletion persist existing branch sides',async()=>{
  const {layoutTopicForest}=await import('../../dist/layout-engine/src/topic-layout.js');
  const w=sample();config(w).layers[0].mailuoLayoutMode='auto';
  const first=applyTopicEdit(w,add(a,'first'));
  const second=applyTopicEdit(first,add(a,'second'));
  const before=layoutTopicForest(config(second).nodeDisplays);
  const next=applyTopicEdit(second,add('node:first','middle','sibling'));
  const geometry=layoutTopicForest(config(next).nodeDisplays);
  for(const id of ['node:first','node:second'])assert.equal(Math.sign(geometry.get(id).x),Math.sign(before.get(id).x));
  const reopened=(await decodeWorkspaceV3(JSON.stringify(next))).raw;
  assert.deepEqual([...layoutTopicForest(config(reopened).nodeDisplays)],[...geometry]);
  const plan=await previewNodeDisplayDeletion(reopened,{viewId,displayIds:['node:first']});
  const after=plan.operations[0].operations.find(op=>op.key==='authoredDisplay').value.nodeDisplays;
  assert.equal(Math.sign(layoutTopicForest(after).get('node:second').x),Math.sign(geometry.get('node:second').x));
});
