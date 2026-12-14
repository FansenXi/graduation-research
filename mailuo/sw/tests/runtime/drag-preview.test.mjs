import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({entryPoints:['apps/web-react/src/spatial/drag-preview.ts'],
  bundle:true,platform:'node',format:'esm',write:false});
const {createDragPreview,projectDrag}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('drag subscriptions are local and clearing a preview restores the original scene',()=>{
  const drag=createDragPreview(),other=createDragPreview();
  const updates=[];
  const off=drag.subscribe(()=>updates.push(drag.read()));
  const sample={scope:'a',positions:new Map([['visible',{x:0,y:3}]])};
  drag.update(sample);
  drag.update(sample);
  assert.equal(other.read(),undefined);
  drag.update(undefined);
  off();drag.update(sample);
  assert.deepEqual(updates,[sample,undefined]);
});

test('dragging touches only selected render instances and shares styles, labels and relation geometry',()=>{
  const node=(renderId,entityId,layerId,x,z)=>({kind:'record',renderId,entityId,layerId,semanticLevel:0,position:[x,0,z]});
  const nodes=[node('a1','a','top',2,3),node('a2','a','lower',8,-1),node('b','b','top',0,3)];
  const layers=[{id:'top',localScale:2,origin:{x:10,y:5}},{id:'lower'}];
  const base={authoredLayers:true,projection:{nodes,layers,edges:[{endpointRenderIds:['a2','b']}]},
    labels:new Map(),authoredNodeStyles:new Map(),semanticGeometry:{}};
  const positions=new Map([['a2',{x:6,y:2}],['b',{x:-3,y:1}]]);
  const preview={scope:'first',positions};
  assert.equal(projectDrag(base,preview,'other',.25),base);
  assert.equal(projectDrag(base,undefined,'first',.25),base);
  const moved=projectDrag(base,preview,'first',.25);
  assert.equal(moved.projection.nodes[0],nodes[0]);
  assert.deepEqual(moved.projection.nodes[1].position,[1.5,-.5,-1]);
  assert.deepEqual(moved.projection.nodes[2].anchorPosition,[4,3,3]);
  assert.deepEqual(moved.nodePositions.get('a'),[2,0,3]);
  assert.deepEqual(moved.macroPositions.get('b'),[4,3,3]);
  assert.equal(moved.projection.edges,base.projection.edges);
  for(const key of ['labels','authoredNodeStyles','semanticGeometry'])assert.equal(moved[key],base[key]);
  assert.deepEqual(nodes[1].position,[8,0,-1]);
});
