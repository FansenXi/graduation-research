import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const result=await build({entryPoints:['apps/web-react/src/spatial/interaction/label-collision.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {LabelCollisionIndex,labelOverlaps}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

test('screen cell index preserves the greedy overlap predicate across cell edges',()=>{
  const index=new LabelCollisionIndex(3),placed=[];
  let seed=8172;
  const random=()=>((seed=(seed*1664525+1013904223)>>>0)/2**32);
  const rectangles=[{x:125,y:-2,width:1,height:20},{x:129,y:-2,width:1,height:20},
    ...Array.from({length:5000},()=>({x:random()*2400-500,y:random()*1600-300,width:random()*280,height:random()*40}))];
  for(const rect of rectangles){
    const expected=placed.some(other=>labelOverlaps(rect,other,3));
    assert.equal(index.collides(rect),expected,JSON.stringify(rect));
    if(!expected){index.add(rect);placed.push(rect);}
  }
});
