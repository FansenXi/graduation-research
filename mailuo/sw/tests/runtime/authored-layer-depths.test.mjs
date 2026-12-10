import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
async function setup(){
  const workspace=structuredClone(fixture);
  workspace.views[0].authoredDisplay.layers.push({id:'layer:manuscript',name:'手稿',visible:true});
  const graph=importPack(workspace).editor.snapshot,editor=new ViewEditor(workspace.views[0]);
  // P0: a node move may no longer leave an ordinary relation branch in a different layer.
  // Construct the historical cross-layer shape directly so spatial layout of readable legacy
  // data stays covered without asking a transaction to introduce the invalid reference.
  const view=editor.view;
  const moved=view.authoredDisplay.nodeDisplays.find(display=>display.id==='node:b:letters');
  moved.layerId='layer:manuscript';
  moved.position={x:240,y:80};
  moved.fixed=true;
  return {graph,view,prepared:await prepareAuthoredSpatial({view,snapshot:graph})};
}
const record=(result,id)=>result.projection.nodes.find(node=>node.kind==='record'&&node.nodeDisplayId===id);
const hub=(result,id)=>result.projection.nodes.find(node=>node.kind==='aggregate'&&node.displayId===id);

test('explicit world depths attach each display and relation hub to its own layer',async()=>{
  const {prepared,view}=await setup(),before=structuredClone(view);
  const depths=new Map([['layer:letters',3],['layer:people',-7],['layer:manuscript',-11]]);
  const result=composePreparedAuthoredSpatial(prepared,{layerDepths:depths});
  assert.deepEqual(result.projection.layers.map(layer=>[layer.id,layer.depth]),[
    ['layer:letters',3],['layer:people',-7],['layer:manuscript',-11]]);
  assert.equal(record(result,'node:a:letters').position[2],3);
  assert.equal(record(result,'node:b:letters').position[2],-11);
  assert.equal(record(result,'node:a:people').position[2],-7);
  assert.equal(record(result,'node:b:people').position[2],-7);
  assert.equal(hub(result,'display:letter:letters').position[2],3);
  assert.equal(hub(result,'display:letter:people').position[2],-7);
  assert.equal(result.projection.researchCenter[2],-5.5,'center uses the prepared displays, including hidden ones');
  const branch=result.projection.edges.find(edge=>edge.displayId==='display:letter:letters'&&edge.branchId==='recipient');
  assert.deepEqual(branch.endpointRenderIds,[hub(result,'display:letter:letters').renderId,record(result,'node:b:letters').renderId]);
  const source=result.projection.nodes.find(node=>node.renderId===branch.endpointRenderIds[0]);
  const destination=result.projection.nodes.find(node=>node.renderId===branch.endpointRenderIds[1]);
  assert.equal(source.position[2],3);assert.equal(destination.position[2],-11);
  assert.deepEqual(view,before);assert.deepEqual([...depths],[['layer:letters',3],['layer:people',-7],['layer:manuscript',-11]]);
});

test('unset depths retain zero, and layer order and visibility do not change supplied positions',async()=>{
  const sample=await setup(),depths=new Map([['layer:letters',2],['layer:manuscript',-8]]);
  const full=composePreparedAuthoredSpatial(sample.prepared,{layerDepths:depths});
  assert.equal(record(full,'node:a:people').position[2],0);
  const hidden=composePreparedAuthoredSpatial(sample.prepared,{layerDepths:depths,sessionHiddenLayerIds:new Set(['layer:manuscript'])});
  assert.deepEqual(record(hidden,'node:a:letters').position,record(full,'node:a:letters').position);
  assert.deepEqual(hub(hidden,'display:letter:letters').position,hub(full,'display:letter:letters').position);
  assert.equal(hidden.projection.layers.find(layer=>layer.id==='layer:manuscript').depth,-8);
  const shown=composePreparedAuthoredSpatial(sample.prepared,{layerDepths:depths});
  assert.deepEqual(record(shown,'node:b:letters').position,record(full,'node:b:letters').position);
  const reordered=structuredClone(sample.view);reordered.authoredDisplay.layers.reverse();
  const prepared=await prepareAuthoredSpatial({view:reordered,snapshot:sample.graph});
  const after=composePreparedAuthoredSpatial(prepared,{layerDepths:depths});
  assert.deepEqual(record(after,'node:a:letters').position,record(full,'node:a:letters').position);
  assert.deepEqual(record(after,'node:b:letters').position,record(full,'node:b:letters').position);
  assert.equal(after.projection.layers.find(layer=>layer.id==='layer:people').depth,0);
  // With no explicit depth signal at all, depth derives deterministically from author order.
  assert.deepEqual(composePreparedAuthoredSpatial(sample.prepared).projection.layers.map(layer=>layer.depth),[0,-5.5,-11]);
});

test('unknown layers and non-finite depths fail predictably',async()=>{
  const {prepared}=await setup();
  for(const depths of [new Map([['layer:missing',1]]),new Map([['layer:letters',NaN]]),
    new Map([['layer:letters',Infinity]]),new Map([['layer:letters',-Infinity]])]){
    assert.throws(()=>composePreparedAuthoredSpatial(prepared,{layerDepths:depths}),/layer depth/i);
  }
});
