import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {SemanticProjector} from '../../dist/projection-engine/src/semantic.js';
const results=[];
for(const n of [100,1000,10000]){
 const records=new Map();const relations=[];
 for(let i=0;i<n;i++)records.set('node:'+i,{id:'node:'+i,typeId:'stress.topic',schemaVersion:1,fields:{tier:i%3===0?'micro':'macro',name:'N'+i}});
 for(let i=1;i<n;i++)relations.push({id:'edge:'+i,typeId:'stress.rel',schemaVersion:1,roles:{source:['node:'+Math.floor((i-1)/2)],target:['node:'+i]},fields:{}});
 const projector=new SemanticProjector({granularityField:'tier',overviewTiers:['macro'],rules:[{id:'macro',enterZoom:0,exitZoom:0,allowedTiers:['macro']},{id:'detail',enterZoom:2,exitZoom:1.8,allowedTiers:['macro','micro']}],portalLinks:{}});
 const times=[];let last;
 for(let run=0;run<40;run++){
  const t=performance.now();last=projector.project(records,relations,{zoom:run%2===0?1:2.2,focusIds:['node:1'],expandedIds:new Set(),viewport:{width:1920,height:1080},filters:{}});
  times.push(performance.now()-t);
 }
 times.sort((a,b)=>a-b);
 results.push({records:n,relations:relations.length,projected:last.nodes.length,p50Ms:+times[Math.floor(times.length*.5)].toFixed(3),p95Ms:+times[Math.floor(times.length*.95)].toFixed(3)});
 assert(last.nodes.length>0);
}
console.log(JSON.stringify({environment:'Node.js synthetic projection only; not browser FPS',results},null,2));
