import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import * as views from '../../dist/view-engine/src/index.js';
import {importPack,importPackArchive,exportPackArchive,decodeWorkspaceV2,encodePackArchiveV2,decodePackArchiveV2} from '../../dist/package-io/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {prepareAnyWorkspaceBatch} from '../../tools/workspace-batch.mjs';
import {viewCommandRegistry} from '../../dist/workspace-commands/src/registry.js';
import {convertWorkspaceToProject,decodeProject,replaceProjectWorkspace,encodeProject} from '../../dist/project-files/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=structuredClone;
const marker=(depth,extra={})=>({format:'mailuo-authored-layer-depth',version:1,depth,...extra});

test('persisted depth is per layer, independent of sidebar order and visibility, and session overrides are temporary',async()=>{
  const w=clone(fixture),config=w.views[0].authoredDisplay;
  config.layers[0].mailuoLayerDepth=marker(3,{unknown:{keep:[null,'extra']}});
  config.layers[1].mailuoLayerDepth=marker(-8);
  const graph=importPack(w).editor.snapshot,before=clone(w),prepared=await prepareAuthoredSpatial({view:w.views[0],snapshot:graph});
  const result=composePreparedAuthoredSpatial(prepared);
  assert.deepEqual(result.projection.layers.map(layer=>[layer.id,layer.depth]),[['layer:letters',3],['layer:people',-8]]);
  assert.equal(result.projection.nodes.find(node=>node.kind==='record'&&node.nodeDisplayId==='node:a:letters').position[2],3);
  assert.equal(result.projection.nodes.find(node=>node.kind==='aggregate'&&node.displayId==='display:letter:people').position[2],-8);
  assert.deepEqual(result.depthIssues,[]);
  const hidden=composePreparedAuthoredSpatial(prepared,{sessionHiddenLayerIds:new Set(['layer:letters'])});
  assert.equal(hidden.projection.layers.find(layer=>layer.id==='layer:letters').depth,3);
  const session=composePreparedAuthoredSpatial(prepared,{layerDepths:new Map([['layer:letters',99]])});
  assert.deepEqual(session.projection.layers.map(layer=>layer.depth),[99,-8]);
  assert.deepEqual(composePreparedAuthoredSpatial(prepared).projection.layers.map(layer=>layer.depth),[3,-8]);
  const reordered=clone(w.views[0]);reordered.authoredDisplay.layers.reverse();
  const again=composePreparedAuthoredSpatial(await prepareAuthoredSpatial({view:reordered,snapshot:graph}));
  assert.deepEqual(again.projection.layers.map(layer=>[layer.id,layer.depth]),[['layer:people',-8],['layer:letters',3]]);
  assert.deepEqual(w,before);
});

test('the depth command edits one layer in a single undoable transaction and preserves unknown data',()=>{
  const w=clone(fixture),config=w.views[0].authoredDisplay;
  config.layers[0].mailuoLayerDepth=marker(-2,{future:{keep:[null,1]}});
  config.layers[1].foreign={keep:'other layer'};
  const before=clone(w),graph=importPack(w).editor.snapshot,editor=new views.ViewEditor(w.views[0]);
  assert.ok(viewCommandRegistry['layer.depth.set'],'CLI discovery must expose the same edit');
  editor.transact([{type:'layer.depth.set',id:'layer:letters',depth:7}],graph);
  assert.deepEqual(editor.view.authoredDisplay.layers[0].mailuoLayerDepth,marker(7,{future:{keep:[null,1]}}));
  assert.deepEqual(editor.view.authoredDisplay.layers[1],before.views[0].authoredDisplay.layers[1]);
  assert.deepEqual(editor.view.authoredDisplay.relationDisplays,before.views[0].authoredDisplay.relationDisplays);
  assert.deepEqual(w,before);
  assert.equal(editor.undo(),true);assert.deepEqual(editor.view,before.views[0]);
  assert.equal(editor.redo(),true);assert.equal(editor.view.authoredDisplay.layers[0].mailuoLayerDepth.depth,7);
  for(const depth of [NaN,Infinity,-Infinity,-0])assert.throws(()=>editor.transact([{type:'layer.depth.set',id:'layer:people',depth}],graph),/depth/i);
  assert.throws(()=>editor.transact([{type:'layer.depth.set',id:'layer:missing',depth:2}],graph),/layer/i);
});

test('occupied or future fields are kept and diagnosed without blocking the rest of the two-layer view',async()=>{
  const w=clone(fixture),config=w.views[0].authoredDisplay;
  config.layers[0].mailuoLayerDepth={format:'vendor-other',version:8,data:{keep:true}};
  config.layers[1].mailuoLayerDepth=marker(5);
  const before=clone(w),graph=importPack(w).editor.snapshot,editor=new views.ViewEditor(w.views[0]);
  assert.throws(()=>editor.transact([{type:'layer.depth.set',id:'layer:letters',depth:3}],graph),/occupied/i);
  assert.deepEqual(editor.view,w.views[0]);
  const result=composePreparedAuthoredSpatial(await prepareAuthoredSpatial({view:w.views[0],snapshot:graph}));
  assert.deepEqual(result.projection.layers.map(layer=>layer.depth),[0,5]);
  assert.deepEqual(result.depthIssues,[{layerId:'layer:letters',reason:'occupied'}]);
  assert.equal(result.projection.nodes.filter(node=>node.kind==='record').length,4);
  assert.deepEqual(w,before);
});

test('malformed marked depth and a future version remain recoverable without changing other layers',async()=>{
  for(const value of [marker('bad'),marker(-0),{format:'mailuo-authored-layer-depth',version:2,depth:4}]){
    const w=clone(fixture),config=w.views[0].authoredDisplay;config.layers[0].mailuoLayerDepth=value;
    const before=clone(w),graph=importPack(w).editor.snapshot,editor=new views.ViewEditor(w.views[0]);
    assert.throws(()=>editor.transact([{type:'layer.depth.set',id:'layer:letters',depth:1}],graph),/occupied|invalid/i);
    const result=composePreparedAuthoredSpatial(await prepareAuthoredSpatial({view:w.views[0],snapshot:graph}));
    assert.equal(result.depthIssues[0].layerId,'layer:letters');assert.equal(result.projection.layers[0].depth,0);
    assert.deepEqual(w,before);assert.deepEqual(editor.view,before.views[0]);
  }
});

test('existing zero-depth views and V1 view fields survive, and V2 preserves the complete workspace through edit and reopen',async()=>{
  const v1=clone(fixture),before=clone(v1),graph=importPack(v1).editor.snapshot;
  const editor=new views.ViewEditor(v1.views[0]);
  editor.transact([{type:'layer.depth.set',id:'layer:letters',depth:-6}],graph);
  const withDepth={...v1,views:[editor.view,v1.views[1]]};
  const reopened=importPackArchive(exportPackArchive(withDepth));
  assert.deepEqual(reopened.views,withDepth.views,'V1 stores the marked layer and unknown view fields');
  const v2={...withDepth,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},
    unknownRoot:{keep:['root',null]},citations:[{id:'opaque',extra:{untouched:true}}]};
  const saved=(await decodePackArchiveV2(await encodePackArchiveV2(v2))).raw;
  assert.deepEqual(saved,v2);
  const edited=await prepareAnyWorkspaceBatch(v2,[{type:'view.edit',viewId:'view:layers',operations:[
    {type:'layer.depth.set',id:'layer:people',depth:4},{type:'layer.move',id:'layer:people',index:0}]}]);
  assert.deepEqual((await decodeWorkspaceV2(JSON.stringify(edited.workspace))).raw,edited.workspace);
  const restored=(await decodePackArchiveV2(await encodePackArchiveV2(edited.workspace))).raw;
  assert.equal(restored.views[0].authoredDisplay.layers[0].mailuoLayerDepth.depth,4);
  assert.equal(restored.views[0].authoredDisplay.layers[1].mailuoLayerDepth.depth,-6);
  assert.deepEqual(restored.unknownRoot,v2.unknownRoot);assert.deepEqual(restored.citations,v2.citations);
  assert.deepEqual(restored.records,v2.records);assert.deepEqual(restored.relations,v2.relations);assert.deepEqual(restored.sources,v2.sources);
  assert.deepEqual(v1,before);
});

test('project conversion and reopen preserve layer depth, original bytes and unknown resources',async()=>{
  const legacy=clone(fixture),encoder=new TextEncoder();
  legacy.views[0].authoredDisplay.layers[0].mailuoLayerDepth=marker(-3,{future:{keep:['layer']}});
  legacy.unknownRoot={keep:['root',null]};
  const original=encoder.encode(JSON.stringify(legacy)),before=clone(legacy);
  const project=await decodeProject(await convertWorkspaceToProject(original,{name:'两层项目',sourceName:'legacy.json'}));
  assert.deepEqual(project.resources.get('original/input'),original);
  assert.deepEqual(project.workspace.views,legacy.views);assert.deepEqual(project.workspace.unknownRoot,legacy.unknownRoot);
  const other=Uint8Array.of(0,255,17,42);
  project.manifest.unknownMetadata={keep:['manifest']};
  project.manifest.resources.push({kind:'vendor-data',path:'extensions/opaque.bin',size:other.length,
    sha256:createHash('sha256').update(other).digest('hex'),required:false,future:{keep:true}});
  project.resources.set('extensions/opaque.bin',other);
  const next=await prepareAnyWorkspaceBatch(project.workspace,[{type:'view.edit',viewId:'view:layers',operations:[
    {type:'layer.depth.set',id:'layer:letters',depth:-9}]}]);
  const saved=await encodeProject(await replaceProjectWorkspace(project,encoder.encode(JSON.stringify(next.workspace))));
  const reopened=await decodeProject(saved);
  assert.equal(reopened.workspace.views[0].authoredDisplay.layers[0].mailuoLayerDepth.depth,-9);
  assert.deepEqual(reopened.workspace.views[0].authoredDisplay.layers[0].mailuoLayerDepth.future,{keep:['layer']});
  assert.deepEqual(reopened.workspace.unknownRoot,legacy.unknownRoot);
  assert.deepEqual(reopened.workspace.relations,legacy.relations);assert.deepEqual(reopened.workspace.sources,legacy.sources);
  assert.deepEqual(reopened.resources.get('original/input'),original);
  assert.deepEqual(reopened.resources.get('extensions/opaque.bin'),other);
  assert.deepEqual(reopened.manifest.unknownMetadata,{keep:['manifest']});
  assert.deepEqual(reopened.manifest.resources.at(-1).future,{keep:true});
  const v3={...next.workspace,formatVersion:'0.5.3'};
  await assert.rejects(()=>convertWorkspaceToProject(encoder.encode(JSON.stringify(v3)),{name:'V3',sourceName:'v3.json'}),/unsupported source workspace version/);
  assert.deepEqual(legacy,before);
});
