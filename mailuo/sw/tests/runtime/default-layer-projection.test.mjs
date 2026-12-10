import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import * as viewEngine from '../../dist/view-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const graph=importPack(fixture).editor.snapshot;
const input={id:'default',positions:{'person:a':{x:7,y:8}}};
const projection={nodes:[{renderId:'a',entityId:'person:a',kind:'record'},{renderId:'b',entityId:'person:b',kind:'record'}],
  edges:[{renderId:'letter',relationId:'relation:letter',source:'a',target:'b'}]};

function ids(){const counters=new Map();return kind=>{const next=(counters.get(kind)??0)+1;counters.set(kind,next);return `${kind}:${next}`;};}

test('first layer materializes the currently visible nodes and relation without changing the graph',()=>{
  assert.equal(typeof viewEngine.createInitialAuthoredLayer,'function','default layer creation must have a shared contract');
  const original=structuredClone(input),beforeRecords=structuredClone([...graph.records]),beforeRelations=structuredClone([...graph.relations]);
  const config=viewEngine.createInitialAuthoredLayer(input,graph,projection,ids());
  assert.deepEqual(config.layers,[{id:'layer:1',name:'图层0',visible:true,mailuoLayoutMode:'manual'}]);
  assert.deepEqual(config.nodeDisplays,[
    {id:'node:1',entityId:'person:a',layerId:'layer:1',position:{x:7,y:8},fixed:true},
    {id:'node:2',entityId:'person:b',layerId:'layer:1',position:{x:208,y:0},fixed:true},
  ]);
  assert.deepEqual(config.relationDisplays,[{id:'relation-display:1',relationId:'relation:letter',layerId:'layer:1',branches:[
    {id:'branch:1',role:'sender',participantId:'person:a',nodeDisplayId:'node:1'},
    {id:'branch:2',role:'recipient',participantId:'person:b',nodeDisplayId:'node:2'},
    {id:'branch:3',role:'author',participantId:'person:a',nodeDisplayId:'node:1'},
  ]}]);
  assert.deepEqual(input,original);assert.deepEqual([...graph.records],beforeRecords);assert.deepEqual([...graph.relations],beforeRelations);
  const scene=projectAuthoredView({...input,authoredDisplay:config},graph);
  assert.equal(scene.status,'authored');
  assert.deepEqual(scene.projection.nodes.filter(node=>node.entityId).map(node=>node.entityId).sort(),['person:a','person:b']);
  assert.equal(scene.projection.edges.length,3,'all three role branches must be projected in the original layer');
});

test('creating a second empty layer keeps the original layer nodes and relation visible when selected',()=>{
  assert.equal(typeof viewEngine.createInitialAuthoredLayer,'function','default layer creation must have a shared contract');
  const config=viewEngine.createInitialAuthoredLayer(input,graph,projection,ids());
  const both={...config,layers:[...config.layers,{id:'layer:extra',name:'图层1',visible:true}]};
  const scene=projectAuthoredView({...input,authoredDisplay:both},graph);
  assert.deepEqual(scene.config.nodeDisplays,config.nodeDisplays);
  assert.deepEqual(scene.config.relationDisplays,config.relationDisplays);
  assert.equal(scene.projection.nodes.filter(node=>node.entityId).length,2);
  assert.equal(scene.projection.edges.length,3);
});

test('hidden relations are not invented and occupied authoring extensions are not overwritten',()=>{
  assert.equal(typeof viewEngine.createInitialAuthoredLayer,'function','default layer creation must have a shared contract');
  const noEdges={...projection,edges:[]};
  const result=viewEngine.createInitialAuthoredLayer(input,graph,noEdges,ids());
  assert.equal(result.nodeDisplays.length,2);assert.deepEqual(result.relationDisplays,[]);
  const occupied={...input,authoredDisplay:{format:'unknown-extension',version:9,data:{keep:true}}},before=structuredClone(occupied);
  assert.throws(()=>viewEngine.createInitialAuthoredLayer(occupied,graph,projection,ids()),/occupied|authored/i);
  assert.deepEqual(occupied,before);
});
