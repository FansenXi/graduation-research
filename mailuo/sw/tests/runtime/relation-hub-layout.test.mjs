import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutRelationHubs} from '../../dist/layout-engine/src/relation-hub-layout.js';
const options={nodeWidth:72,nodeHeight:44,hubClearance:12,candidateRings:4,candidatesPerRing:16};
test('collinear participants move hub off-axis and away from same-layer records',()=>{
 const participants=[{x:0,y:0},{x:100,y:0},{x:200,y:0}];
 const [hub]=layoutRelationHubs([{renderId:'hub',layerId:'A',initial:{x:100,y:0},participants,obstacles:participants}],options).values();
 assert.ok(hub&&Math.abs(hub.y)>20);
 for(const p of participants)assert.ok(Math.abs(hub.x-p.x)>=48||Math.abs(hub.y-p.y)>=34);
});
test('two participants keep the balanced midpoint if unobstructed',()=>{
 const participants=[{x:0,y:0},{x:100,y:40}];
 const [hub]=layoutRelationHubs([{renderId:'hub',layerId:'A',initial:{x:50,y:20},participants,obstacles:participants}],options).values();
 assert.deepEqual(hub,{x:50,y:20});
});
test('same local coordinates in different layers do not create cross-layer hub repulsion',()=>{
 const participants=[{x:0,y:0},{x:200,y:0}],input=[
  {renderId:'upper',layerId:'upper',initial:{x:100,y:0},participants,obstacles:participants},
  {renderId:'lower',layerId:'lower',initial:{x:100,y:0},participants,obstacles:participants},
 ];
 const result=layoutRelationHubs(input,options);
 assert.deepEqual(result.get('upper'),result.get('lower'));
});
test('hubs in the same layer avoid each other',()=>{
 const a=[{x:0,y:0},{x:240,y:0}],b=[{x:0,y:100},{x:240,y:100}],all=[...a,...b];
 const result=layoutRelationHubs([
  {renderId:'a',layerId:'A',initial:{x:120,y:30},participants:a,obstacles:all},
  {renderId:'b',layerId:'A',initial:{x:120,y:70},participants:b,obstacles:all},
 ],options);
 assert.ok(distance(result.get('a'),result.get('b'))>=84);
});
function distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y);}
