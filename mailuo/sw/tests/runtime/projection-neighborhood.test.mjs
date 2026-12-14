import test from 'node:test';
import assert from 'node:assert/strict';
import {adjacencyProjection} from '../../dist/projection-engine/src/index.js';
import {SemanticProjector} from '../../dist/projection-engine/src/semantic.js';

const records=new Map(['a','b','c','d','e','f','constructor'].map(id=>[id,{id,fields:{tier:id==='a'?'base':'detail'}}]));
const context=(focusIds=['a'],expanded=['e'])=>({focusIds,expandedIds:new Set(expanded),zoom:2,viewport:{width:800,height:600},filters:{}});
const semantic=(settings={})=>new SemanticProjector({
  granularityField:'tier',overviewTiers:['base'],portalLinks:{},
  rules:[{id:'base',enterZoom:0,exitZoom:0,allowedTiers:['base']},
    {id:'detail',enterZoom:2,exitZoom:1.5,allowedTiers:['base','detail']}],...settings,
});
const relations=[
  {id:'hub',roles:{from:['c','c','missing'],to:['a','c','b','b'],via:['b','a']}},
  {id:'pair',roles:{from:['b','missing'],to:['b','a'],via:['a']}},
  {id:'beyond',roles:{from:['b'],to:['d']}},
  {id:'self',roles:{from:['a'],to:['a','a']}},
  {id:'expanded',roles:{from:['e'],to:['f']}},
];
const nodeIds=graph=>graph.nodes.map(node=>node.renderId);

test('adjacency expands only the original focus and keeps the first occurrence of each visible participant',()=>{
  const graph=adjacencyProjection.project(records,relations,context());
  assert.deepEqual(nodeIds(graph),['record:a','record:e','record:c','record:b','relation-hub:hub']);
  assert.deepEqual(graph.nodes.at(-1).memberIds,['c','a','b']);
  assert.deepEqual(graph.edges.map(({source,target})=>[source,target]),[
    ['relation-hub:hub','record:c'],['relation-hub:hub','record:a'],['relation-hub:hub','record:b'],
    ['record:b','record:a'],
  ]);
  const explicit=adjacencyProjection.project(records,relations,context([],['b','c','missing']));
  assert.deepEqual(nodeIds(explicit),['record:b','record:c']);
  assert.deepEqual(explicit.edges,[{renderId:'relation:hub',relationId:'hub',source:'record:c',target:'record:b'}]);
});

test('semantic focus and expansion both open one hop, with new results on each projection',()=>{
  const projector=semantic(),ctx=context();
  const input=structuredClone(relations);
  const first=projector.project(records,input,ctx);
  assert.deepEqual(nodeIds(first),['record:a','record:b','record:c','record:e','record:f','relation-hub:hub']);
  assert.deepEqual(first.nodes.at(-1).memberIds,['c','a','b']);
  assert.deepEqual(first.edges.map(edge=>edge.relationId),['hub','hub','hub','pair','expanded']);
  first.nodes.at(-1).memberIds.length=0;
  input[0].roles.from=['a'];input[0].roles.to=['b'];
  const second=projector.project(records,input,ctx);
  assert.deepEqual(nodeIds(second),['record:a','record:b','record:e','record:f']);
  assert.equal(second.edges[0].source,'record:a');
  assert.equal(second.edges[0].target,'record:b');
  assert.deepEqual([...ctx.expandedIds],['e']);
  assert.deepEqual(ctx.focusIds,['a']);
});

test('semantic portals use own IDs and bundles constrain the detail set without changing focus order',()=>{
  const ctx=context(['constructor'],[]);
  assert.deepEqual(nodeIds(semantic().project(records,[],ctx)),['record:a','record:constructor']);
  const projector=semantic({portalLinks:{constructor:['b','d'],a:['missing','f','c']}});
  assert.deepEqual(nodeIds(projector.project(records,[],ctx)),['record:a','record:b','record:d','record:constructor','portal:a']);
  const bundled=semantic({detailBundles:[{id:'focus',label:'Focus',macroIds:['a'],memberIds:['c','d']}]});
  const graph=bundled.project(records,relations,context());
  assert.deepEqual(nodeIds(graph),['record:a','record:c','record:d']);
  assert.deepEqual(graph.edges.map(e=>[e.source,e.target]),[['record:c','record:a']]);
});

test('a large hub ignores inherited roles and duplicate IDs without sorting the spokes',()=>{
  const ids=Array.from({length:90},(_,i)=>'n'+(i*17%90));
  const rows=new Map(['outside',...ids].map(id=>[id,{id,fields:{tier:'base'}}]));
  const roles=Object.create({owner:['outside']});
  roles.first=ids.slice(0,31);
  roles.more=[...ids.slice(4),...ids.slice().reverse()];
  const links=[{id:'group',roles}];
  const ctx=context([ids[0]],[]);
  for(const plugin of [adjacencyProjection,semantic()]){
    const result=plugin.project(rows,links,ctx);
    assert.deepEqual(result.nodes.at(-1).memberIds,ids);
    assert.deepEqual(result.edges.map(x=>x.target),ids.map(id=>'record:'+id));
    assert.equal(result.edges.every(x=>x.source==='relation-hub:group'),true);
  }
});
