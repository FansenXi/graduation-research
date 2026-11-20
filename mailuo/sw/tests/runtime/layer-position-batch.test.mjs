import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import * as viewEngine from '../../dist/view-engine/src/index.js';
const {ViewEditor}=viewEngine;
import {executeViewBatch,prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const operation={type:'node-displays.position',layerId:'layer:letters',items:[
  {id:'node:a:letters',position:{x:50,y:70}},{id:'node:b:letters',position:{x:150,y:70}},
]};
function setup(){const {editor}=importPack(fixture);return {graph:editor.snapshot,view:new ViewEditor(fixture.views[0])};}

test('a multi-node move changes only the selected display positions and is undone as one action',()=>{
  const {graph,view}=setup(),before=view.view;
  executeViewBatch(view,[operation],graph);
  const config=view.view.authoredDisplay;
  assert.deepEqual(config.nodeDisplays.find(item=>item.id==='node:a:letters'),
    {...before.authoredDisplay.nodeDisplays[0],position:{x:50,y:70},fixed:true});
  assert.deepEqual(config.nodeDisplays.find(item=>item.id==='node:b:letters'),
    {...before.authoredDisplay.nodeDisplays[1],position:{x:150,y:70},fixed:true});
  assert.deepEqual(config.nodeDisplays.filter(item=>item.layerId==='layer:people'),before.authoredDisplay.nodeDisplays.filter(item=>item.layerId==='layer:people'));
  assert.deepEqual(config.relationDisplays,before.authoredDisplay.relationDisplays);
  assert.equal(view.undo(),true);assert.deepEqual(view.view,before);
  assert.equal(view.redo(),true);assert.deepEqual(view.view.authoredDisplay,config);
});

test('unfixing one display retains its identity, relations and the other position',()=>{
  const {graph,view}=setup();
  executeViewBatch(view,[{type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:null}]}],graph);
  const config=view.view.authoredDisplay,node=config.nodeDisplays.find(item=>item.id==='node:a:letters');
  assert.equal(Object.hasOwn(node,'position'),false);assert.equal(node.fixed,false);
  assert.deepEqual(config.nodeDisplays.find(item=>item.id==='node:b:letters'),fixture.views[0].authoredDisplay.nodeDisplays[1]);
  assert.deepEqual(config.relationDisplays,fixture.views[0].authoredDisplay.relationDisplays);
});

test('missing, duplicate and wrong-layer targets cannot change any part of the view',()=>{
  const {graph,view}=setup(),before=view.exportSession();
  for(const items of [
    [{id:'node:a:letters',position:{x:1,y:2}},{id:'missing',position:{x:3,y:4}}],
    [{id:'node:a:letters',position:{x:1,y:2}},{id:'node:a:letters',position:{x:3,y:4}}],
    [{id:'node:a:people',position:{x:1,y:2}}],
    [{id:'node:a:letters',position:{x:NaN,y:2}}],
  ]){
    assert.throws(()=>executeViewBatch(view,[{type:'node-displays.position',layerId:'layer:letters',items}],graph));
    assert.deepEqual(view.exportSession(),before);
  }
});

test('CLI workspace batch uses the same explicit displays and preserves the second view',()=>{
  const result=prepareWorkspaceBatch(fixture,[{type:'view.edit',viewId:'view:layers',operations:[operation]}]);
  assert.deepEqual(result.workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.id==='node:a:letters').position,{x:50,y:70});
  assert.deepEqual(result.workspace.views[1],fixture.views[1]);
  assert.deepEqual(result.workspace.records,fixture.records);assert.deepEqual(result.workspace.relations,fixture.relations);
});

test('position updates preserve opaque metadata; unfix refuses to discard it',()=>{
  const {graph}=setup(),original=structuredClone(fixture.views[0]);
  original.authoredDisplay.nodeDisplays[0].position.note={keep:true};
  const view=new ViewEditor(original);
  executeViewBatch(view,[{type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:{x:4,y:5}}]}],graph);
  assert.deepEqual(view.view.authoredDisplay.nodeDisplays[0].position,{x:4,y:5,note:{keep:true}});
  const before=view.exportSession();
  assert.throws(()=>executeViewBatch(view,[{type:'node-displays.position',layerId:'layer:letters',items:[{id:'node:a:letters',position:null}]}],graph),/metadata|additional|opaque/i);
  assert.deepEqual(view.exportSession(),before);
});

test('group displacement uses the current layout coordinates and requires one layer',()=>{
  assert.equal(typeof viewEngine.planNodeDisplayOffset,'function');
  const {view}=setup(),current=new Map([['node:a:letters',{x:10,y:20}],['node:b:letters',{x:110,y:20}]]);
  const op=viewEngine.planNodeDisplayOffset(view.view,['node:a:letters','node:b:letters'],current,{x:25,y:-5});
  assert.deepEqual(op,{type:'node-displays.position',layerId:'layer:letters',items:[
    {id:'node:a:letters',position:{x:35,y:15}},{id:'node:b:letters',position:{x:135,y:15}},
  ]});
  assert.throws(()=>viewEngine.planNodeDisplayOffset(view.view,['node:a:letters','node:a:people'],current,{x:1,y:1}),/layer/i);
  assert.throws(()=>viewEngine.planNodeDisplayOffset(view.view,['node:a:letters','node:b:letters'],new Map(),{x:1,y:1}),/position/i);
});

test('drag preview moves only selected render instances and never changes stored positions',()=>{
  assert.equal(typeof viewEngine.previewNodeDisplayOffset,'function');
  const base=new Map([['render:a',{x:10,y:20}],['render:b',{x:110,y:20}],['render:other',{x:70,y:60}]]);
  const before=structuredClone(base);
  const preview=viewEngine.previewNodeDisplayOffset(base,['render:a','render:b'],{x:25,y:-5});
  assert.deepEqual(preview,new Map([['render:a',{x:35,y:15}],['render:b',{x:135,y:15}],['render:other',{x:70,y:60}]]));
  assert.deepEqual(base,before);
  assert.throws(()=>viewEngine.previewNodeDisplayOffset(base,['render:a','missing'],{x:1,y:1}),/position/i);
  assert.deepEqual(base,before);
});
