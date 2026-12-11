import assert from 'node:assert/strict';
import {layeredLayout} from '../../dist/layout-engine/src/local-layout.js';

const problem={nodes:['a','b','c'],edges:[{source:'a',target:'b'},{source:'b',target:'c'},{source:'c',target:'a'}],constraints:[]};
const before=structuredClone(problem);
const result=await layeredLayout.layout(problem);
assert.deepEqual(result.conflicts,[]);
assert.equal(Object.keys(result.positions).length,3);
assert.deepEqual(problem,before);
const position={x:1000,y:1000};
const pinned=await layeredLayout.layout({...problem,constraints:[{kind:'fixed',id:'a',position}]});
assert.deepEqual(pinned.positions.a,position);
const invalid=await layeredLayout.layout({...problem,constraints:[{kind:'fixed',id:'a',position},{kind:'fixed',id:'a',position:{x:1,y:2}}]});
assert.deepEqual(invalid.positions,{});
assert.ok(invalid.conflicts.length);
const onNeighbor=result.positions.b;
const moved=await layeredLayout.layout({...problem,constraints:[{kind:'fixed',id:'a',position:onNeighbor}]});
assert.deepEqual(moved.conflicts,[]);
assert.deepEqual(moved.positions.a,onNeighbor);
assert.ok(Math.abs(moved.positions.b.x-onNeighbor.x)>=72||Math.abs(moved.positions.b.y-onNeighbor.y)>=44);
const samePoint=await layeredLayout.layout({...problem,constraints:[
  {kind:'fixed',id:'a',position},{kind:'fixed',id:'b',position},
]});
assert.ok(samePoint.conflicts.some(message=>message.includes('固定位置发生重叠')));
const ordered=await layeredLayout.layout({nodes:['a','b','c'],edges:[],constraints:[{kind:'order',ids:['a','b','c']}]});
assert.ok(ordered.positions.a.x<ordered.positions.b.x&&ordered.positions.b.x<ordered.positions.c.x);
const network=await layeredLayout.layout({
  nodes:['hub','a','b','c','d'],
  edges:[{source:'hub',target:'a'},{source:'hub',target:'b'},{source:'hub',target:'c'},
    {source:'hub',target:'d'},{source:'a',target:'b'},{source:'b',target:'c'},{source:'c',target:'a'}],
  constraints:[],algorithm:'stress',
});
assert.deepEqual(network.conflicts,[]);
assert.equal(Object.keys(network.positions).length,5);
for(const point of Object.values(network.positions)){
  assert.ok(Number.isFinite(point.x)&&Number.isFinite(point.y));
}
const networkAgain=await layeredLayout.layout({
  nodes:['hub','a','b','c','d'],
  edges:[{source:'hub',target:'a'},{source:'hub',target:'b'},{source:'hub',target:'c'},
    {source:'hub',target:'d'},{source:'a',target:'b'},{source:'b',target:'c'},{source:'c',target:'a'}],
  constraints:[],algorithm:'stress',
});
assert.deepEqual(networkAgain.positions,network.positions,'stress layout must be deterministic');
console.log('PASS ELK layered/stress, input immutability, fixed position, order and conflict reporting');
