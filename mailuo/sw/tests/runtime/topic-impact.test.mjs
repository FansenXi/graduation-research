import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const result=await build({entryPoints:['apps/web-react/src/topic-impact.ts'],platform:'node',format:'esm',bundle:true,write:false});
const {detachedTopics,outsideChildren}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

const view=(id,visible)=>({id,authoredDisplay:{
  format:'mailuo-authored-display',version:1,layers:[{id:'l',name:'分册',visible}],
  nodeDisplays:[['top'],['a','top'],['a1','a'],['b','top'],['b1','b'],['b2','b1'],['another']]
    .map(([key,parent])=>({id:key,entityId:key==='another'?id+'-a':id+'-'+key,layerId:'l',
      ...(parent&&{mailuoParentDisplayId:parent})})),relationDisplays:[],transitions:[],
}});
const views=[view('v',true),view('w',false)];
const before=structuredClone(views);
const impact=(viewId,...nodeDisplayIds)=>({viewId,nodeDisplayIds});
const record=(...views)=>({views});

test('removing one occurrence only detaches its direct children',()=>{
  const nodes=outsideChildren(views[0].authoredDisplay,new Set(['a']));
  assert.deepEqual(nodes.map(n=>n.id),['a1']);
  assert.deepEqual(outsideChildren(views[0].authoredDisplay,new Set(['another'])),[]);
  assert.deepEqual(views,before);
});

test('batch deletion combines exact occurrences per view before checking which subtrees survive',()=>{
  const result=detachedTopics(views,[record(impact('v','top'),impact('w','top')),record(impact('v','a','another'),impact('w','b'))]);
  assert.deepEqual(result.map(n=>n.entityId),['v-a1','v-b','w-a','w-b1']);
  assert.deepEqual(views,before);
});
