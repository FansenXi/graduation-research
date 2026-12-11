import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutRelationHubs} from '../../dist/layout-engine/src/relation-hub-layout.js';

const options={nodeWidth:72,nodeHeight:44,hubClearance:12,candidateRings:4,candidatesPerRing:16};

test('collinear multi-participant hub avoids participant body and selects an off-axis position',()=>{
  const participants=[{x:0,y:0},{x:100,y:0},{x:200,y:0}];
  const result=layoutRelationHubs([{renderId:'hub:collinear',initial:{x:100,y:0},participants}],participants,options);
  const hub=result.get('hub:collinear');
  assert.ok(hub);
  assert.ok(Math.abs(hub.y)>20);
  for(const point of participants){
    assert.ok(Math.abs(hub.x-point.x)>=48||Math.abs(hub.y-point.y)>=34);
  }
});

test('two participants retain a balanced midpoint when it is unobstructed',()=>{
  const participants=[{x:0,y:0},{x:100,y:40}];
  const result=layoutRelationHubs([{renderId:'hub:pair',initial:{x:50,y:20},participants}],participants,options);
  assert.deepEqual(result.get('hub:pair'),{x:50,y:20});
});

test('hub layout is deterministic and does not mutate record coordinates',()=>{
  const participants=[{x:0,y:0},{x:100,y:0},{x:200,y:0},{x:100,y:120}];
  const input=[{renderId:'hub:one',initial:{x:100,y:30},participants}];
  const before=structuredClone(participants);
  const first=layoutRelationHubs(input,participants,options);
  const second=layoutRelationHubs(input,participants,options);
  assert.deepEqual(first,second);
  assert.deepEqual(participants,before);
});

test('nearby hubs are kept apart deterministically',()=>{
  const participants=[{x:0,y:0},{x:120,y:0},{x:240,y:0},{x:0,y:100},{x:120,y:100},{x:240,y:100}];
  const hubs=[
    {renderId:'hub:a',initial:{x:120,y:30},participants:participants.slice(0,3)},
    {renderId:'hub:b',initial:{x:120,y:70},participants:participants.slice(3,6)},
  ];
  const result=layoutRelationHubs(hubs,participants,options);
  const a=result.get('hub:a'),b=result.get('hub:b');
  assert.ok(a&&b);
  assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=84);
});
