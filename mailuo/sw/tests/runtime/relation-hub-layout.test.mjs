import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutRelationHubs} from '../../dist/layout-engine/src/relation-hub-layout.js';

const options={nodeWidth:72,nodeHeight:44,hubClearance:12,candidateRings:4,candidatesPerRing:16,optimizationSweeps:4};

test('collinear participants move hub off-axis and away from same-layer record footprints',()=>{
  const participants=[{x:0,y:0},{x:100,y:0},{x:200,y:0}];
  const [hub]=layoutRelationHubs([{renderId:'hub',layerId:'layer:a',initial:{x:100,y:0},participants,obstacles:participants}],options).values();
  assert.ok(hub&&Math.abs(hub.y)>20);
  for(const point of participants)assert.ok(Math.abs(hub.x-point.x)>=48||Math.abs(hub.y-point.y)>=34);
});

test('two participants retain the balanced midpoint when unobstructed',()=>{
  const participants=[{x:0,y:0},{x:100,y:40}];
  const [hub]=layoutRelationHubs([{renderId:'hub',layerId:'layer:a',initial:{x:50,y:20},participants,obstacles:participants}],options).values();
  assert.deepEqual(hub,{x:50,y:20});
});

test('same local coordinates in different layers do not create cross-layer hub repulsion',()=>{
  const participants=[{x:0,y:0},{x:200,y:0}];
  const input=[
    {renderId:'upper',layerId:'upper',initial:{x:100,y:0},participants,obstacles:participants},
    {renderId:'lower',layerId:'lower',initial:{x:100,y:0},participants,obstacles:participants},
  ];
  const result=layoutRelationHubs(input,options);
  assert.deepEqual(result.get('upper'),result.get('lower'));
});

test('hubs in the same layer avoid each other',()=>{
  const a=[{x:0,y:0},{x:240,y:0}],b=[{x:0,y:100},{x:240,y:100}],all=[...a,...b];
  const result=layoutRelationHubs([
    {renderId:'a',layerId:'layer:a',initial:{x:120,y:30},participants:a,obstacles:all},
    {renderId:'b',layerId:'layer:a',initial:{x:120,y:70},participants:b,obstacles:all},
  ],options);
  const first=result.get('a'),second=result.get('b');
  assert.ok(first&&second);
  assert.ok(Math.hypot(first.x-second.x,first.y-second.y)>=84);
});

test('input order does not change hub positions',()=>{
  const points=[{x:0,y:0},{x:200,y:0}];
  const inputs=[
    {renderId:'a',layerId:'layer:a',initial:{x:100,y:0},participants:points,obstacles:points},
    {renderId:'b',layerId:'layer:a',initial:{x:100,y:100},participants:points,obstacles:points},
  ];
  assert.deepEqual(layoutRelationHubs(inputs,options),layoutRelationHubs([...inputs].reverse(),options));
});

function crossingCount(hubs){
  let count=0;
  const segments=[];
  for(const hub of hubs){
    for(const participant of hub.participants)segments.push({a:hubs.find(item=>item.renderId===hub.renderId).position,b:participant,hub:hub.renderId,participant});
  }
  for(let i=0;i<segments.length;i++)for(let j=i+1;j<segments.length;j++){
    const a=segments[i],b=segments[j];
    if(a.hub===b.hub||Math.hypot(a.participant.x-b.participant.x,a.participant.y-b.participant.y)<1e-6)continue;
    const orient=(p,q,r)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
    if(orient(a.a,a.b,b.a)*orient(a.a,a.b,b.b)<0&&orient(b.a,b.b,a.a)*orient(b.a,b.b,a.b)<0)count++;
  }
  return count;
}

test('same-layer hubs are optimized jointly to reduce crossings between relation branches',()=>{
  const participantsA=[{x:-120,y:-80},{x:120,y:80}];
  const participantsB=[{x:-120,y:80},{x:120,y:-80}];
  const inputs=[
    {renderId:'relation:a',layerId:'layer:main',initial:{x:0,y:0},participants:participantsA,obstacles:[...participantsA,...participantsB]},
    {renderId:'relation:b',layerId:'layer:main',initial:{x:0,y:0},participants:participantsB,obstacles:[...participantsA,...participantsB]},
  ];
  const result=layoutRelationHubs(inputs,options);
  const placed=inputs.map(input=>({...input,position:result.get(input.renderId)}));
  const initial=inputs.map(input=>({...input,position:input.initial}));
  assert.ok(crossingCount(placed)<=crossingCount(initial));
});

test('joint optimization is independent of input ordering and isolated by layer',()=>{
  const shared=[{x:-100,y:0},{x:100,y:0}];
  const inputs=[
    {renderId:'a',layerId:'layer:a',initial:{x:0,y:20},participants:shared,obstacles:shared},
    {renderId:'b',layerId:'layer:a',initial:{x:0,y:-20},participants:shared,obstacles:shared},
    {renderId:'c',layerId:'layer:b',initial:{x:0,y:20},participants:shared,obstacles:shared},
  ];
  const first=layoutRelationHubs(inputs,options),second=layoutRelationHubs([...inputs].reverse(),options);
  assert.deepEqual([...first.entries()].sort(),[...second.entries()].sort());
  assert.deepEqual(first.get('a'),first.get('c'));
});
