import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {authoredLayerDestinations} from '../../dist/view-engine/src/index.js';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/preview-reading.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {planPreviewReading,readingContextOf,nodeDisplayRenderId}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const viewId='view:newton';
const layer=(id,visible=true)=>({id,name:id,visible});
const display=(id,layerId,entityId=id)=>({id,entityId,layerId});
const transition=(id,upper,lower)=>({id,upperNodeDisplayId:upper,lowerNodeDisplayId:lower});
const renderId=displayId=>nodeDisplayRenderId(viewId,displayId);
const plan=(config,selectedDisplayId,enteredLayerId)=>{
  const routes=selectedDisplayId?(['enter','exit'].flatMap(direction=>
    authoredLayerDestinations(config,selectedDisplayId,direction).map(({node,layer,route})=>
      ({node,layer,direction,mappingIds:[route.id],relations:[]})))):[];
  return planPreviewReading({config,viewId,selectedDisplayId,enteredLayerId,routes});
};

// layer:closed is author-hidden, node:start and node:newton-optics are two concrete displays of
// the same record in different layers, node:principia / node:principia-2 share a record and layer.
const config={
  format:'mailuo-authored-display',version:1,
  layers:[layer('layer:closed',false),layer('layer:open',true),layer('layer:optics',true),layer('layer:books',true)],
  nodeDisplays:[
    display('node:closed-only','layer:closed','record:closed'),
    display('node:start','layer:open','record:newton'),
    display('node:alternate','layer:open','record:newton'),
    display('node:letters','layer:optics','record:hooke'),
    display('node:newton-optics','layer:optics','record:newton'),
    display('node:principia','layer:books','record:book'),
    display('node:principia-2','layer:books','record:book'),
  ],
  relationDisplays:[],
  transitions:[
    transition('t1','node:start','node:letters'),
    transition('t2','node:start','node:principia'),
    transition('t3','node:start','node:alternate'),
    transition('t4','node:letters','node:principia-2'),
    transition('t5','node:start','node:newton-optics'),
  ],
};

test('focus includes only the selected appearance and its direct destinations',()=>{
  const result=plan(config,'node:start');
  assert.equal(result.layerId,'layer:open');
  assert.equal(result.subjectDisplayId,'node:start');
  assert.equal(result.subjectRenderId,renderId('node:start'));
  assert.deepEqual([...result.revealLayerIds],['layer:open','layer:optics','layer:books']);
  assert.deepEqual([...result.displaysByLayer.get('layer:open')],['node:start']);
  assert.deepEqual([...result.displaysByLayer.get('layer:books')],['node:principia']);
  assert.equal(result.displaysByLayer.get('layer:closed').size,0);
});

test('without selection the opening shows the active layer only',()=>{
  const result=plan(config);
  assert.equal(result.layerId,'layer:open','first author-visible layer');
  assert.equal(result.subjectDisplayId,undefined,'no fallback subject is invented');
  assert.equal(result.subjectRenderId,undefined);
  assert.deepEqual(result.targetDisplayIds,[]);
  assert.equal(result.targetRenderIds.size,0);
  assert.deepEqual([...result.revealLayerIds],['layer:open']);
});

test('opening subject is the selected concrete display when it belongs to the opening layer',()=>{
  const result=plan(config,'node:alternate');
  assert.equal(result.subjectDisplayId,'node:alternate');
  assert.deepEqual(result.targetDisplayIds,[],'same-layer siblings are not correspondence targets');
  assert.deepEqual([...result.revealLayerIds],['layer:open']);
});

test('opening targets are the direct correspondences of the concrete display (upper then lower)',()=>{
  const result=plan(config,'node:start');
  assert.deepEqual(result.targetDisplayIds,['node:letters','node:principia','node:newton-optics']);
  assert.equal(result.targetRenderIds.size,3);
  assert.ok(result.targetRenderIds.has(renderId('node:letters')));
  assert.ok(result.targetRenderIds.has(renderId('node:principia')));
  assert.ok(result.targetRenderIds.has(renderId('node:newton-optics')),'same-record display in another layer stays distinct');
});

test('an entirely hidden configuration opens the first layer alone',()=>{
  const hidden={...config,layers:[layer('layer:a',false),layer('layer:b',false)],
    nodeDisplays:[display('node:a','layer:a'),display('node:b','layer:b')],transitions:[]};
  const result=plan(hidden);
  assert.equal(result.layerId,'layer:a');
  assert.deepEqual([...result.revealLayerIds],['layer:a']);
});

test('the active layer and direct destinations respect authored order',()=>{
  const result=plan(config,'node:letters','layer:optics');
  assert.equal(result.layerId,'layer:optics');
  assert.deepEqual([...result.revealLayerIds],['layer:open','layer:optics','layer:books'],
    'author-saved order, never transition registration order');
  assert.deepEqual(result.targetDisplayIds,['node:principia-2','node:start'],
    'both directions of the selected concrete display');
});

test('the reading layer follows the selected concrete display, not the previously entered layer',()=>{
  const result=plan(config,'node:newton-optics','layer:books');
  assert.equal(result.layerId,'layer:optics','selection in a revealed neighbour re-centres the reading');
  assert.deepEqual([...result.revealLayerIds],['layer:open','layer:optics']);
  assert.deepEqual(result.targetDisplayIds,['node:start']);
});

test('same-record sibling displays are never merged by record, name or position',()=>{
  const result=plan(config,'node:start','layer:open');
  assert.ok(result.targetDisplayIds.includes('node:newton-optics'));
  assert.notEqual(renderId('node:newton-optics'),renderId('node:start'));
  assert.equal(result.targetRenderIds.size,new Set(result.targetDisplayIds.map(renderId)).size);
});

test('a selected display without correspondences stays on its own layer',()=>{
  const result=plan(config,'node:closed-only','layer:optics');
  assert.deepEqual([...result.revealLayerIds],['layer:closed']);
  assert.deepEqual(result.targetDisplayIds,[]);
  assert.equal(result.targetRenderIds.size,0);
});

test('no concrete selection shows the whole entered layer only',()=>{
  const result=plan(config,undefined,'layer:books');
  assert.equal(result.layerId,'layer:books');
  assert.equal(result.subjectDisplayId,undefined);
  assert.equal(result.targetRenderIds.size,0);
  assert.deepEqual([...result.revealLayerIds],['layer:books']);
  assert.equal(readingContextOf(result).subjectRenderId,undefined);
});

test('reading context exposes the plan identity and a concrete-render-id target set',()=>{
  const context=readingContextOf(plan(config,'node:letters','layer:optics'));
  assert.deepEqual([...context.targetRenderIds],[renderId('node:principia-2'),renderId('node:start')]);
  assert.equal(context.layerId,'layer:optics');
  assert.equal(context.subjectRenderId,renderId('node:letters'));
});

test('focus keeps one-hop local hyperedges intact without expanding peers of peers or following historical links',()=>{
  const relation=(id,...ids)=>({id,layerId:'layer:open',branches:ids.map(nodeDisplayId=>({nodeDisplayId}))});
  const graph={...config,nodeDisplays:[...config.nodeDisplays,display('peer','layer:open'),display('unrelated','layer:open')],
    relationDisplays:[relation('local','node:start','node:alternate','peer','peer'),
      relation('neighbour','peer','unrelated'),relation('remote','node:start','node:closed-only')]};
  const before=structuredClone(graph);
  const result=plan(graph,'node:start');
  assert.deepEqual([...result.relationDisplayIds],['local']);
  assert.deepEqual([...result.displaysByLayer.get('layer:open')],['node:start','node:alternate','peer']);
  assert.ok(!result.revealLayerIds.has('layer:closed'));
  assert.deepEqual(before,graph);
});

test('full scope does not filter any displays, also when every layer was hidden',()=>{
  const all=planPreviewReading({config:{...config,layers:config.layers.map(layer=>({...layer,visible:false}))},
    viewId,scope:'all',selectedDisplayId:'node:start'});
  assert.deepEqual([...all.revealLayerIds],config.layers.map(layer=>layer.id));
  assert.equal(all.displaysByLayer,undefined);
  assert.equal(all.relationDisplayIds,undefined);
  assert.equal(all.subjectRenderId,renderId('node:start'));
});

test('spatial reading reveals the full stack without changing saved visibility or promoting ordinary records to routes',()=>{
  const original=structuredClone(config);
  const result=planPreviewReading({config,viewId,scope:'space',selectedDisplayId:'node:start',routes:[]});
  assert.equal(readingContextOf(result).scope,'space');
  assert.deepEqual([...result.revealLayerIds],config.layers.map(l=>l.id));
  assert.equal(result.displaysByLayer,undefined);
  assert.equal(result.relationDisplayIds,undefined);
  assert.equal(result.subjectRenderId,renderId('node:start'));
  assert.equal(result.targetRenderIds.size,0);
  assert.deepEqual(config,original);
});

test('a named location shows its complete layer without promoting neighbours to navigation destinations',()=>{
  const branch=nodeDisplayId=>({nodeDisplayId});
  const graph={...config,nodeDisplays:[...config.nodeDisplays,display('peer','layer:open'),display('isolated','layer:open')],
    relationDisplays:[
      {id:'neighbours',layerId:'layer:open',branches:['node:alternate','peer'].map(branch)},
      {id:'invalid',layerId:'layer:open',branches:['node:start','node:letters'].map(branch)},
      {id:'hidden',layerId:'layer:closed',branches:[branch('node:closed-only')]},
    ]};
  const source=structuredClone(graph);
  const route={node:graph.nodeDisplays.find(n=>n.id==='node:letters'),layer:graph.layers[2],direction:'enter',mappingIds:['t1']};
  const result=planPreviewReading({config:graph,viewId,scope:'layer',selectedDisplayId:'node:start',routes:[route]});
  assert.equal(result.subjectDisplayId,'node:start');
  assert.deepEqual([...result.revealLayerIds],['layer:open']);
  assert.deepEqual([...result.localRenderIds],['node:start','node:alternate','peer','isolated'].map(renderId));
  assert.deepEqual([...result.relationDisplayIds],['neighbours']);
  assert.deepEqual(result.targetDisplayIds,[]);
  const focused=planPreviewReading({config:graph,viewId,scope:'focus',selectedDisplayId:'node:start',routes:[route]});
  assert.deepEqual([...focused.localRenderIds],[renderId('node:start')]);
  assert.deepEqual(focused.targetDisplayIds,['node:letters']);
  assert.deepEqual([...focused.relationDisplayIds],[]);
  assert.deepEqual(graph,source);
});
