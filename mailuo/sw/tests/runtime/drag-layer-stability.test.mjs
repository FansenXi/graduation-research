import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalProjectAuthority} from '../../tools/local-project-authority.mjs';
import {decodeProject,encodeProject,replaceProjectWorkspace} from '../../dist/project-files/src/project-codec.js';
import {decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {captureArrangement} from '../../dist/spatial-engine/src/authored-arrangement.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';

const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);

async function scene(workspace){
  const {views,editor}=await decodeWorkspaceV3(JSON.stringify(workspace)),view=views[0];
  const prepared=await prepareAuthoredSpatial({view,snapshot:editor.snapshot,schema:editor.schema.toJSON()});
  return composePreparedAuthoredSpatial(prepared,{useAuthoredLayerDepth:true,useAuthoredLayerSpace:true,
    sessionRevealedLayerIds:new Set(view.authoredDisplay.layers.map(layer=>layer.id))});
}

async function dragGravity(t,bytes,{automatic}){
  const dir=await mkdtemp(join(tmpdir(),'mailuo-drag-space-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const authority=new LocalProjectAuthority(dir),opened=await authority.open(bytes);
  const {sessionId,clientId,workspace}=opened,view=workspace.views[0],before=await scene(workspace);
  const node=view.authoredDisplay.nodeDisplays.find(item=>item.entityId==='guide:gravity');
  const delta={x:50,y:99},requestId=randomUUID(),intent={viewId:view.id,items:[{node,position:before.nodePositions.get(node.id)}],delta};
  const plan=await authority.previewPositionOffset(sessionId,clientId,{expectedRevision:0,requestId,intent});
  assert.deepEqual(plan.requiresConfirmation.map(layer=>layer.id),automatic?[node.layerId]:[]);
  assert.deepEqual((await authority.snapshot(sessionId,clientId)).workspace,workspace);
  const request={expectedRevision:0,requestId,previewId:plan.previewId,intent:plan.intent};
  if(automatic)request.confirmManualLayout=true;
  const moved=await authority.commitPositionOffset(sessionId,clientId,request);
  const after=await scene(moved.workspace),config=after.config;
  if(automatic)assert.equal(config.layers.find(layer=>layer.id===node.layerId).mailuoLayoutMode,'manual');
  else {
    assert.equal(view.authoredDisplay.layers.find(layer=>layer.id===node.layerId).mailuoLayoutMode,undefined);
    const unselected=display=>display.nodeDisplays.filter(n=>n.id!==node.id);
    assert.deepEqual(unselected(config),unselected(view.authoredDisplay));
  }
  assert.deepEqual(config.relationDisplays,before.config.relationDisplays);
  assert.deepEqual(config.transitions,before.config.transitions);
  assert.deepEqual(moved.workspace.views.slice(1),workspace.views.slice(1));
  const scale=before.projection.layers.find(layer=>layer.id===node.layerId).localScale;
  const positions=new Map(after.projection.nodes.filter(n=>n.kind==='record').map(n=>[n.nodeDisplayId,n.position]));
  assert.equal(positions.size,view.authoredDisplay.nodeDisplays.length);
  for(const original of before.projection.nodes.filter(n=>n.kind==='record')){
    const actual=positions.get(original.nodeDisplayId);
    if(original.nodeDisplayId!==node.id){
      assert.ok(original.position.every((value,i)=>actual[i]===value),original.nodeDisplayId);
      continue;
    }
    const [x,y,z]=original.position;
    assert.ok(Math.abs(actual[0]-x-delta.x*scale)<1e-10);
    assert.ok(Math.abs(actual[1]-y+delta.y*scale)<1e-10);
    assert.equal(actual[2],z);
  }
  const reopened=await authority.open((await authority.export(sessionId,clientId,1)).bytes);
  assert.deepEqual((await scene(reopened.workspace)).projection,after.projection);
  const undone=await authority.commit(sessionId,clientId,{expectedRevision:1,requestId:randomUUID(),action:{kind:'undo'}});
  assert.deepEqual(undone.workspace,workspace);
  return config;
}

test('dragging gravity skips confirmation and leaves light, comet and all hidden Newton layers in place across reopen and undo',async t=>{
  await dragGravity(t,await readFile(file),{automatic:false});
});

test('first drag uses the automatic layout, preserves authored spaces and leaves empty layers alone',async t=>{
  const project=await decodeProject(await readFile(file)),workspace=structuredClone(project.workspace);
  const config=workspace.views[0].authoredDisplay,[top,events]=config.layers;
  top.mailuoLayoutMode='auto';
  for(const node of config.nodeDisplays.filter(n=>n.layerId===top.id)){delete node.position;delete node.fixed;}
  const light=config.nodeDisplays.find(node=>node.entityId==='guide:light');
  light.position={x:700,y:200,extra:{source:'original'}};
  events.mailuoLayerSpace={format:'mailuo-authored-layer-space',version:1,scale:.02,originX:7,originY:2,extra:'keep'};
  const empty={id:'empty',name:'空层',visible:true};
  config.layers.push(empty);
  const updated=await replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(workspace)));
  const after=await dragGravity(t,await encodeProject(updated),{automatic:true});
  const position=after.nodeDisplays.find(node=>node.id===light.id).position;
  assert.deepEqual(position.extra,light.position.extra);
  assert.notEqual(position.x,light.position.x);
  assert.deepEqual(after.layers.find(layer=>layer.id===events.id),events);
  assert.deepEqual(after.layers.find(layer=>layer.id===empty.id),empty);
  assert.deepEqual(after.nodeDisplays.filter(n=>n.layerId!==top.id),config.nodeDisplays.filter(n=>n.layerId!==top.id));
});

test('freezing the visible arrangement validates the view and every fixed point, then moves only the requested display',async t=>{
  const project=await decodeProject(await readFile(file)),w=structuredClone(project.workspace);
  const config=w.views[0].authoredDisplay,layer=config.layers[0].id;
  config.layers[0].mailuoLayoutMode='auto';
  for(const node of config.nodeDisplays)if(node.layerId===layer){delete node.position;delete node.fixed;}
  const dir=await mkdtemp(join(tmpdir(),'mailuo-arranged-drag-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const bytes=await encodeProject(await replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(w))));
  const authority=new LocalProjectAuthority(dir);
  const {sessionId,clientId,workspace}=await authority.open(bytes);
  const decoded=await decodeWorkspaceV3(JSON.stringify(workspace)),view=decoded.views[0];
  const layout=await prepareAuthoredSpatial({view,snapshot:decoded.editor.snapshot,schema:decoded.editor.schema.toJSON()});
  const displayed=new Map(layout.layout.nodePositions);
  const nodes=workspace.views[0].authoredDisplay.nodeDisplays,auto=nodes.filter(n=>n.layerId===layer);
  const fixed=nodes.findIndex(n=>n.layerId!==layer&&n.position);
  assert.ok(auto.length>=2&&fixed>=0);
  // The active canvas retained the previous automatic layout when routes changed.
  for(const [i,n] of auto.entries())displayed.set(n.id,{x:80+i*130,y:180-i*90});
  const arrangement=captureArrangement(view.id,layout.unitScale,workspace.views[0].authoredDisplay,displayed);
  const node=auto[0],delta={x:31,y:-17},position=displayed.get(node.id);
  const intent={viewId:view.id,items:[{node,position}],delta};
  const preview=(value,change={})=>authority.previewPositionOffset(sessionId,clientId,{
    expectedRevision:0,requestId:randomUUID(),intent,arrangement:value,...change});
  await assert.rejects(preview(undefined),/排布已变化/);
  for(const breakIt of [
    value=>{value[0]+='!';},value=>value[1].pop(),
    value=>{value[1][fixed][0]+=3;},value=>{value[1][0][1]=1e99;},
    value=>{value[1][nodes.findIndex(n=>n.id===node.id)][0]+=1;},
  ]){
    const changed=structuredClone(arrangement);breakIt(changed);
    await assert.rejects(preview(changed),/排布已变化/);
  }
  await assert.rejects(preview(arrangement,{expectedRevision:1}),/工作区已变化/);
  const requestId=randomUUID(),plan=await preview(arrangement,{requestId});
  assert.deepEqual(plan.requiresConfirmation.map(l=>l.id),[layer]);
  assert.deepEqual(plan.intent,intent);
  const request={requestId,expectedRevision:0,previewId:plan.previewId,intent};
  await assert.rejects(authority.commitPositionOffset(sessionId,clientId,request),/确认/);
  assert.deepEqual((await authority.snapshot(sessionId,clientId)).workspace,workspace);
  arrangement[1][0][0]+=100;
  const after=await authority.commitPositionOffset(sessionId,clientId,{...request,confirmManualLayout:true});
  const result=after.workspace.views[0].authoredDisplay;
  assert.equal(result.layers[0].mailuoLayoutMode,'manual');
  for(const [i,n] of nodes.entries()){
    const actual=result.nodeDisplays[i];
    if(n.layerId!==layer){assert.deepEqual(actual,n);continue;}
    const p=displayed.get(n.id);
    assert.deepEqual(actual.position,n.id===node.id?{x:p.x+delta.x,y:p.y+delta.y}:p);
  }
  const back=await authority.commit(sessionId,clientId,{requestId:randomUUID(),expectedRevision:1,action:{kind:'undo'}});
  assert.deepEqual(back.workspace,workspace);
});
