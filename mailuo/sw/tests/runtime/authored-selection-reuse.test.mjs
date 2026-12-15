import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial,composeAuthoredCanvasFrame,selectAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function input(){
 const data=structuredClone(fixture),view=data.views[0];
 const byId=items=>new Map(items.map(item=>[item.id,item]));
 const snapshot={records:byId(data.records),relations:byId(data.relations),sources:byId(data.sources)};
 const nodes=view.authoredDisplay.nodeDisplays;
 nodes.find(node=>node.id==='node:b:letters').mailuoParentDisplayId='node:a:letters';
 view.visuals={defaultEdge:{line:'dashed'}};
 return {view,snapshot,schema:data.schema};
}

test('canvas frames use the prepared display without exposing or copying it, including partial and folded paths',async()=>{
 const x=input();
 x.view.authoredDisplay.nodeDisplays[0].mailuoCollapsed=true;
 const prepared=await prepareAuthoredSpatial(x);
 const before=structuredClone(prepared);
 for(const options of [{},{includeHiddenLayers:true},{sessionHiddenLayerIds:new Set(['layer:letters'])},
  {revealedNodeDisplayIds:new Set(['node:b:letters']),visibleNodeDisplayIds:new Set(['node:b:letters','node:a:people'])},
  {invalidatedTargets:[{displayId:'display:letter:people',branchId:'sender'}],includeCollapsedTopics:true}]){
  const {config,...expected}=composePreparedAuthoredSpatial(prepared,options);
  const clone=globalThis.structuredClone;
  let copies=0,frame;
  globalThis.structuredClone=(value,opts)=>{
   if(value?.format==='mailuo-authored-display')copies++;
   return clone(value,opts);
  };
  try{frame=composeAuthoredCanvasFrame(prepared,options);}finally{globalThis.structuredClone=clone;}
  assert.equal(copies,0);
  assert.deepEqual(frame,expected);
  assert.deepEqual(selectAuthoredSpatial(frame,{selectedId:'person:b'}),selectAuthoredSpatial(expected,{selectedId:'person:b'}));
  config.layers[0].name='user edit';
  frame.projection.layers[0].label='frame change';
  assert.deepEqual(prepared,before);
 }
});

test('selection reuses geometry while matching a fresh composition for every selection and visibility mask',async()=>{
 const x=input(),prepared=await prepareAuthoredSpatial(x);
 const masks=[{}, {sessionHiddenLayerIds:new Set(['layer:people'])},
  {visibleNodeDisplayIds:new Set(['node:a:letters','node:b:people']),visibleRelationDisplayIds:new Set(['display:letter:letters'])}];
 const selections=[{}, {selectedId:'person:a'}, {selectedId:'person:b'}, {selectedId:'missing'},
  {selectedNodeDisplayId:'node:a:letters',selectedId:'person:b'}, {selectedNodeDisplayId:''}];
 for(const mask of masks){
  const unselected=composePreparedAuthoredSpatial(prepared,mask),before=structuredClone(unselected);
  let previous=unselected;
  for(const selection of selections){
   const selected=selectAuthoredSpatial(unselected,selection),fresh=composePreparedAuthoredSpatial(prepared,{...mask,...selection});
   assert.deepEqual(selected,fresh);
   assert.deepEqual(selectAuthoredSpatial(previous,selection),fresh);
   assert.equal(selected.graph,unselected.graph);assert.equal(selected.positions,unselected.positions);
   if(selected.projection.nodes.length){selected.projection.nodes[0].state='pending';assert.deepEqual(unselected,before);}
   previous=selectAuthoredSpatial(unselected,selection);
  }
 }
});

test('folds, partial relations and changed snapshots receive fresh independent projections',async()=>{
 const x=input(),config=x.view.authoredDisplay;
 config.nodeDisplays.find(node=>node.id==='node:a:letters').mailuoCollapsed=true;
 const initial=await prepareAuthoredSpatial(x),selected={selectedId:'person:a'};
 for(const mask of [{},{revealedNodeDisplayIds:new Set(['node:b:letters'])}]){
  const base=composePreparedAuthoredSpatial(initial,mask);
  assert.deepEqual(selectAuthoredSpatial(base,selected),composePreparedAuthoredSpatial(initial,{...mask,...selected}));
 }
 x.snapshot.relations.get('relation:letter').roles.sender=[];
 const changed=await prepareAuthoredSpatial(x),base=composePreparedAuthoredSpatial(changed);
 assert.ok(base.issues.some(issue=>issue.reason==='participant-removed'));
 assert.deepEqual(selectAuthoredSpatial(base,selected),composePreparedAuthoredSpatial(changed,selected));
 assert.notDeepEqual(base.graph,composePreparedAuthoredSpatial(initial).graph);
});
