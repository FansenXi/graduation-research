import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transformWithEsbuild} from 'vite';

const source=await readFile(new URL('../../apps/web-react/src/AuthoringLayerListState.ts',import.meta.url),'utf8');
const compiled=await transformWithEsbuild(source,'AuthoringLayerListState.ts',{loader:'ts',format:'esm'});
const {
  describeLayerNames,
  layerAfterTemporaryExit,
  layerHistoryNotice,
  temporaryLayerIds,
  initialLayerListState,
  observeLayerCount,
  setLayerListExpanded,
}=await import(`data:text/javascript;base64,${Buffer.from(compiled.code).toString('base64')}`);

let state=initialLayerListState(1);
assert.deepEqual(state,{expanded:false,autoExpanded:false});
state=observeLayerCount(state,2);
assert.deepEqual(state,{expanded:true,autoExpanded:true},'the first second layer opens the list');
state=setLayerListExpanded(state,false);
state=observeLayerCount(state,1);
state=observeLayerCount(state,3);
assert.deepEqual(state,{expanded:false,autoExpanded:true},'later layer additions respect manual collapse');
state=setLayerListExpanded(state,true);
assert.deepEqual(state,{expanded:true,autoExpanded:true});
assert.deepEqual(initialLayerListState(2),{expanded:true,autoExpanded:true},'an already populated view opens once on mount');

let manuallyOpened=setLayerListExpanded(initialLayerListState(1),true);
manuallyOpened=observeLayerCount(manuallyOpened,2);
manuallyOpened=setLayerListExpanded(manuallyOpened,false);
assert.deepEqual(observeLayerCount(manuallyOpened,4),{expanded:false,autoExpanded:true});

assert.deepEqual(describeLayerNames([
  {name:'图层0'}, {name:'人物'}, {name:'人物'}, {name:'  '}, {name:''},
]),['图层0','人物 · 同名第 1 个','人物 · 同名第 2 个','未命名图层 · 同名第 1 个','未命名图层 · 同名第 2 个']);
assert.deepEqual(describeLayerNames([{name:'人物'},{name:'图层0'}]),['人物','图层0']);
console.log('PASS layer list state, first expansion and duplicate names');

const layers=['visible','selected','route','previous'].map(id=>({id,visible:['visible','previous'].includes(id)}));
assert.deepEqual([...temporaryLayerIds(layers,'route',new Set(['selected','visible','missing']))],['selected','route']);
assert.deepEqual([...temporaryLayerIds(layers,'visible',new Set(['route','previous']))],['route']);
assert.equal(layerAfterTemporaryExit(layers,'selected','previous'),'selected','another selected hidden layer stays open');
assert.equal(layerAfterTemporaryExit(layers,undefined,'previous'),'previous');
assert.equal(layerAfterTemporaryExit(layers,undefined,'missing'),'visible');
assert.equal(layerAfterTemporaryExit(layers.map(layer=>({...layer,visible:false})),undefined,'previous'),undefined);
assert.equal(layerAfterTemporaryExit([],undefined,undefined),undefined);
console.log('PASS session-only layer visibility and return without changing authored flags');

const listed=['top','bottom'].map(id=>({id,name:'章节',visible:true}));
const hidden=listed.map(layer=>({...layer,visible:layer.id!=='bottom'}));
assert.equal(layerHistoryNotice('undo',hidden,listed),'已撤销隐藏「章节 · 同名第 2 个」');
assert.equal(layerHistoryNotice('redo',listed,hidden),'已重做隐藏「章节 · 同名第 2 个」');
assert.equal(layerHistoryNotice('undo',listed,hidden),'已撤销显示「章节 · 同名第 2 个」');
for(const other of [undefined,[{}],listed,listed.slice(0,1),[...hidden].reverse(),listed.map(l=>({...l,visible:false}))])
  assert.equal(layerHistoryNotice('undo',listed,other),'已撤销');
console.log('PASS layer visibility history receipts distinguish the authored toggle and disambiguate equal names');
