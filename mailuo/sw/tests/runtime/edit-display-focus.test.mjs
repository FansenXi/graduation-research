import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transformWithEsbuild} from 'vite';

const source=await readFile(new URL('../../apps/web-react/src/edit-display-focus.ts',import.meta.url),'utf8');
const compiled=await transformWithEsbuild(source,'edit-display-focus.ts',{loader:'ts',format:'esm'});
const {liveDisplaySelection,planEditDisplayFocus}=await import('data:text/javascript;base64,'+Buffer.from(compiled.code).toString('base64'));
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
