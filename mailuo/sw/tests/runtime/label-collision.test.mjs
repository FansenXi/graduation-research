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

const placement=await build({entryPoints:['apps/web-react/src/spatial/interaction/label-placement.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {LabelLineIndex,placeNodeTitle,titleAttention}=await import(`data:text/javascript;base64,${Buffer.from(placement.outputFiles[0].text).toString('base64')}`);
const room=()=>({width:530,height:370,occupied:new LabelCollisionIndex(3),bodies:new LabelCollisionIndex(1),lines:new LabelLineIndex(370)});
const subject={anchorX:240,anchorY:150,width:162,height:24,gap:14,active:true,important:true};

test('a measured title respects the authored side unless a live segment or a node covers it',()=>{
  const space=room();
  const intended=placeNodeTitle({...subject,preferred:'above'},space);
  assert.deepEqual(intended,{x:159,y:112,width:162,height:24});
  space.lines.add({x:240,y:150},{x:200,y:-10000});
  const alternative=placeNodeTitle(subject,space);
  assert.equal(alternative.y,164);
  assert.equal(space.lines.crosses(alternative),false);
  space.bodies.add({x:231,y:170,width:18,height:18});
  assert.equal(placeNodeTitle(subject,space).x,64);
});

test('a title near canvas edges stays near its own marker, away from the toolbar and neighbours',()=>{
  const space=room();
  const toolbar={x:0,y:0,width:530,height:65};
  space.occupied.add(toolbar);
  const right={...subject,anchorX:508,anchorY:90,preferred:'right'};
  const first=placeNodeTitle(right,space);
  assert.ok(first&&first.x+first.width<=522&&!labelOverlaps(toolbar,first,3));
  assert.ok(first.x<=right.anchorX&&first.x+first.width>=right.anchorX);
  space.occupied.add(first);
  const next=placeNodeTitle({...right,anchorX:385},space);
  assert.ok(next&&!labelOverlaps(first,next,3)&&!labelOverlaps(toolbar,next,3));
  assert.deepEqual(placeNodeTitle({...right,anchorX:385},space),next);
});

test('only a nearby second lane can be used and completely occupied space yields no overlap',()=>{
  const space=room();
  space.occupied.add({x:8,y:111,width:510,height:80});
  const next=placeNodeTitle(subject,space);
  assert.equal(next.y+next.height,subject.anchorY-subject.gap-subject.height-4);
  assert.equal(placeNodeTitle({...subject,important:false,active:false},space),undefined);
  space.occupied.add({x:0,y:0,width:530,height:370});
  assert.equal(placeNodeTitle(subject,space),undefined);
});

test('foreground titles may occlude a line when no other near direction is free',()=>{
  const space=room();
  space.lines.add({x:240,y:0},{x:240,y:370});
  space.lines.add({x:0,y:150},{x:530,y:150});
  const box=placeNodeTitle(subject,space);
  assert.ok(box&&space.lines.crosses(box));
  assert.equal(box.y+box.height,subject.anchorY-subject.gap);
});

test('a tight grid never loses the name of the hovered or selected marker',()=>{
  const space=room();
  space.bodies.add({x:0,y:0,width:530,height:370});
  assert.ok(placeNodeTitle(subject,space));
  assert.equal(placeNodeTitle({...subject,active:false},space),undefined);
});

test('full network title priority follows the selected display, not membership of its layer',()=>{
  const reading={scope:'all',subjectRenderId:'a',layerId:'home',targetRenderIds:new Set(['b']),localRenderIds:new Set(['c']),previousRenderId:'d'};
  assert.equal(titleAttention('a','home',reading),'subject');
  assert.equal(titleAttention('b','home',reading),'route');
  assert.equal(titleAttention('c','home',reading),'local');
  assert.equal(titleAttention('d','outside',reading),'route');
  assert.equal(titleAttention('e','home',reading),'context');
  assert.equal(titleAttention('e','outside',reading),'context');
  const opening={...reading,subjectRenderId:undefined,targetRenderIds:new Set(),localRenderIds:new Set(),previousRenderId:undefined};
  assert.equal(titleAttention('e','home',opening),undefined);
  assert.equal(titleAttention('e','outside',opening),'context');
  for(const role of ['subject','route','local','context'])assert.equal(titleAttention('e','home',undefined,role),role);
});

test('long, outward-facing reading titles fit the narrow view without truncation or subpixel blur',()=>{
  const space={...room(),width:564};
  for(const [anchorX,preferred] of [[217.3,'left'],[346.7,'right']]){
    const box=placeNodeTitle({...subject,anchorX,anchorY:199.6,width:216,preferred},space);
    assert.ok(box&&box.width===216&&box.x>=8&&box.x+box.width<=556);
    assert.ok(Number.isInteger(box.x)&&Number.isInteger(box.y));
    assert.ok(!space.occupied.collides(box));
    space.occupied.add(box);
  }
});

test('a narrow free row carries a long destination title without covering a marker or a control',()=>{
  const space=room();
  space.occupied.add({x:0,y:0,width:530,height:92});
  space.bodies.add({x:0,y:120,width:530,height:250});
  const destination={...subject,width:218,active:false};
  // Neither the standard nor the adjacent lane fits the 24 px channel.
  assert.equal(placeNodeTitle(destination,space),undefined);
  const box=placeNodeTitle({...destination,searchRows:true},space);
  assert.deepEqual(box,{x:131,y:95,width:218,height:24});
  assert.equal(space.occupied.collides(box)||space.bodies.collides(box),false);
  space.occupied.add(box);
  assert.equal(placeNodeTitle({...destination,searchRows:true},space),undefined);
});

test('hover keeps the existing hit area as priorities change, but yields to a marker or control',()=>{
  const space=room();
  const pinned={x:159,y:164,width:162,height:24};
  const hover={...subject,pinned};
  assert.deepEqual(placeNodeTitle(hover,space),pinned);
  assert.notDeepEqual(placeNodeTitle({...hover,width:180},space),pinned);
  space.bodies.add(pinned);
  assert.deepEqual(placeNodeTitle(hover,space),placeNodeTitle(subject,space));
  const other=room();
  other.occupied.add(pinned);
  assert.deepEqual(placeNodeTitle(hover,other),placeNodeTitle(subject,other));
});

test('a dense cluster of destination rings can use a free lane just beyond the last node row',()=>{
  const space=room();
  space.bodies.add({x:0,y:0,width:530,height:222});
  const letter={...subject,width:206,height:21,active:false,searchRows:true};
  const box=placeNodeTitle(letter,space);
  assert.ok(box&&box.y===223&&box.x<=letter.anchorX&&box.x+box.width>=letter.anchorX);
  assert.equal(space.bodies.collides(box),false);
  space.occupied.add({x:0,y:218,width:530,height:130});
  assert.equal(placeNodeTitle(letter,space),undefined);
});

test('stacked labels find room beside a dense cluster and leave the adjacent book clickable',()=>{
  const space=room();
  const cluster={x:191,y:109,width:99,height:82};
  space.bodies.add(cluster);
  const edition={...subject,stacked:true,searchRows:true};
  const comets={...edition,anchorX:259,width:114,height:20,active:false,searchRows:false};
  const selected=placeNodeTitle(edition,space);
  assert.ok(selected&&!space.bodies.collides(selected));
  space.occupied.add(selected);
  const neighbour=placeNodeTitle(comets,space);
  assert.ok(neighbour&&!space.bodies.collides(neighbour)&&!space.occupied.collides(neighbour));
  assert.deepEqual(placeNodeTitle({...comets,active:true,pinned:neighbour},space),neighbour);
  space.bodies.add({x:0,y:0,width:530,height:370});
  assert.equal(placeNodeTitle(edition,space),undefined);
});
