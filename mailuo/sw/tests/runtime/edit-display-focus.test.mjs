import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transformWithEsbuild} from 'vite';

const source=await readFile(new URL('../../apps/web-react/src/edit-display-focus.ts',import.meta.url),'utf8');
const compiled=await transformWithEsbuild(source,'edit-display-focus.ts',{loader:'ts',format:'esm'});
const {liveDisplaySelection,planEditDisplayFocus,projectedLayerSelection,resolveEditSelection,recordAppearances,selectedLayers}=await import('data:text/javascript;base64,'+Buffer.from(compiled.code).toString('base64'));
const config={
  layers:[{id:'base',visible:true},{id:'people',visible:false},{id:'events',visible:false}],
  nodeDisplays:[
    {id:'a0',entityId:'a',layerId:'base'},
    {id:'a1',entityId:'a',layerId:'people'},
    {id:'a2',entityId:'a',layerId:'people'},
    {id:'b',entityId:'b',layerId:'people'},
    {id:'event1',entityId:'e',layerId:'events'},
    {id:'event2',entityId:'e',layerId:'events'},
  ],
};
const baseline=structuredClone(config);
const a={recordId:'a',nodeDisplayId:'a1'};
const b={recordId:'b',nodeDisplayId:'b'};
const e={recordId:'e',nodeDisplayId:'event1'};
const chosen=[a,b,e];
const undone={recordId:'removed',nodeDisplayId:'removed-display'};
assert.deepEqual(liveDisplaySelection(config,[undone]),[]);
assert.deepEqual(liveDisplaySelection(config,[a,undone,b]),[a,b]);
assert.deepEqual(liveDisplaySelection(config,[a,b,undone]),[a,b]);
assert.deepEqual(liveDisplaySelection(config,[{...a,nodeDisplayId:'b'},e]),[e]);
assert.deepEqual(liveDisplaySelection(undefined,[a,{recordId:'plain'}]),[{recordId:'plain'}]);
const visit={layerId:'events',nodeDisplayId:'event2'};
const focus=(...args)=>planEditDisplayFocus(config,...args);
assert.deepEqual(focus([]).selectedHiddenLayers,new Set());
assert.deepEqual(focus([a]).editNodeDisplayIdsByLayer,new Map([['people',new Set(['a1'])]]));
assert.deepEqual(focus([a]).selectedHiddenLayers,new Set(['people']));
assert.deepEqual(focus(chosen).editNodeDisplayIdsByLayer,new Map([
  ['people',new Set(['a1','b'])],['events',new Set(['event1'])],
]));
assert.deepEqual(focus(chosen,'people').editNodeDisplayIdsByLayer,new Map([['events',new Set(['event1'])]]));
assert.deepEqual(focus([a],undefined,visit).editNodeDisplayIdsByLayer.get('events'),new Set(['event2']));
assert.deepEqual(focus([a],undefined,undefined,visit).editNodeDisplayIdsByLayer.get('events'),new Set(['event2']));
assert.deepEqual(focus([],undefined,{...visit,layerId:'people'}).selectedHiddenLayers,new Set());
assert.deepEqual(focus([{...a,nodeDisplayId:'a0'},{...b,nodeDisplayId:'a2'},{recordId:'a'},e]).selectedHiddenLayers,new Set(['events']));
assert.deepEqual(config,baseline);
const kept=structuredClone(config);
kept.layers[1].visible=true;
assert.deepEqual(planEditDisplayFocus(kept,[a]).editNodeDisplayIdsByLayer,new Map());
assert.deepEqual(focus([a]).editNodeDisplayIdsByLayer.get('people'),new Set(['a1']));
console.log('PASS concrete edit selections, explicit whole layer, route and link targets, visibility undo');

// A hidden layer reached by search can be the destination of an outline.
// Selecting any member keeps the tree, without selecting other occurrences.
const topics=structuredClone(config);
topics.nodeDisplays.push(
  {id:'aa',entityId:'a',layerId:'people',mailuoParentDisplayId:'a1'},
  {id:'aaa',entityId:'other',layerId:'people',mailuoParentDisplayId:'aa'},
  {id:'ab',entityId:'t',layerId:'people',mailuoParentDisplayId:'a1',mailuoCollapsed:true},
);
const treeIds=new Set(['a1','aa','aaa','ab']);
for(const selected of [a,{recordId:'other',nodeDisplayId:'aaa'}]){
  assert.deepEqual(planEditDisplayFocus(topics,[selected]).editNodeDisplayIdsByLayer.get('people'),treeIds);
}
assert.deepEqual(planEditDisplayFocus(topics,[b]).editNodeDisplayIdsByLayer.get('people'),new Set(['b']));
assert.deepEqual(planEditDisplayFocus(topics,[],undefined,{layerId:'people',nodeDisplayId:'a1'}).editNodeDisplayIdsByLayer.get('people'),new Set(['a1']));

// The current layer can contain two appearances of one record and a synthetic relation hub.
// The folded neighbour is in the registry only. Zoom is not part of selection.
const projection=[
  {kind:'record',renderId:'base/a',nodeDisplayId:'a0',layerId:'base',entityId:'a'},
  {kind:'aggregate',renderId:'r/hub',displayId:'link',layerId:'people'},
  {kind:'record',renderId:'one',nodeDisplayId:'a1',layerId:'people',entityId:'a'},
  {kind:'record',renderId:'two',nodeDisplayId:'a2',layerId:'people',entityId:'a'},
];
assert.deepEqual(projectedLayerSelection(projection,'people'),[
  {recordId:'a',nodeDisplayId:'a1',renderId:'one'},
  {recordId:'a',nodeDisplayId:'a2',renderId:'two'},
]);
assert.deepEqual(projectedLayerSelection(projection,'events'),[]);
assert.deepEqual(projectedLayerSelection(undefined,'base'),[]);

const resolve=(...items)=>resolveEditSelection(config,projection,items).map(item=>item.id);
assert.deepEqual(resolve({recordId:'a',renderId:'two'},{recordId:'a',nodeDisplayId:'a0'},{recordId:'b'}),['a2','a0','b']);
assert.throws(()=>resolve({recordId:'a'}),/多处显示/);
assert.throws(()=>resolve({recordId:'b',nodeDisplayId:'a0'}),/已变化/);
assert.throws(()=>resolve({recordId:'b',renderId:'no-such-render'}),/已变化/);
assert.throws(()=>resolve({recordId:'a',nodeDisplayId:'a1'},{recordId:'a',renderId:'one'}),/重复/);
const many=Array.from({length:2048},(_,i)=>({id:'d'+i,entityId:'e'+(i%8),layerId:'layer'+(i%4)}));
const batch=many.filter((_,i)=>i%2===1).reverse().map(node=>({recordId:node.entityId,nodeDisplayId:node.id}));
let reads=0;
const indexed=new Proxy(many,{get(target,key,receiver){
  if(typeof key==='string'&&/^\d+$/.test(key))reads++;
  return Reflect.get(target,key,receiver);
}});
assert.deepEqual(resolveEditSelection({nodeDisplays:indexed},undefined,batch).map(d=>d.id),batch.map(n=>n.nodeDisplayId));
assert.equal(reads,many.length);

reads=0;
assert.deepEqual([...selectedLayers({nodeDisplays:indexed},batch)],[['layer1',512],['layer3',512]]);
assert.equal(reads,many.length);
// Count every authored appearance, regardless of visibility, name, or view.
{
  const second={nodeDisplays:[{id:'a0',entityId:'a',layerId:'base'},{id:'c',entityId:'c',layerId:'base'}]};
  assert.deepEqual([...recordAppearances([config,undefined,second])],[['a',4],['b',1],['e',2],['c',1]]);
  const selected=['a0','a2','a1','a1','missing'].map(nodeDisplayId=>({recordId:'a',nodeDisplayId}));
  assert.deepEqual([...selectedLayers(config,selected)],[['base',1],['people',2]]);
  assert.equal(selectedLayers(undefined,selected).size,0);
}
