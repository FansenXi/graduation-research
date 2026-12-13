import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/wheel-route.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {wheelDeparture}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const clone=structuredClone;

const frame=(at,distance,overrides={})=>({
  viewScope:'view-v1',displayId:'person:a',direction:'enter',at,
  camera:{distance,position:[0,1,2],target:[1,2,3],yaw:.1,pitch:-.6,fitDistance:14,zoom:1.2,extraZoom:1},
  ...overrides,
});

test('wheel history keeps the complete pre-zoom pose through a continuous burst longer than a pause',()=>{
  const initial=frame(1,13),original=clone(initial);
  let last=initial;
  for(let i=1;i<=12;i++)last=wheelDeparture(last,frame(i*135,Math.max(5,13-i)),true);
  assert.equal(last.at,1620);
  assert.deepEqual(last.camera,original.camera);
  assert.deepEqual(initial,original);
});

test('a paused zoom, direction reversal, new display or view starts fresh history',()=>{
  const previous=frame(300,13);
  for(const current of [frame(1400,10),frame(310,11,{direction:'exit'}),
    frame(315,8,{displayId:'person:b'}),frame(320,7,{viewScope:'view-v2'}),frame(1,7)]){
    assert.deepEqual(wheelDeparture(previous,current,true),current);
  }
});

test('each leg of an immediate reciprocal trip retains its own position and a reset accepts manual framing',()=>{
  const manual=frame(40,11);
  manual.camera.target=[11,2,-7];
  const start=wheelDeparture(undefined,manual,true);
  const first=wheelDeparture(start,frame(100,5),false);
  const other=wheelDeparture(first,frame(130,14,{displayId:'book:1',direction:'exit'}),false);
  const second=wheelDeparture(other,frame(220,25,{displayId:'book:1',direction:'exit'}),false);
  assert.equal(second.camera.distance,14);
  assert.deepEqual(first.camera,manual.camera);
  assert.notEqual(first.camera,second.camera);
});

test('slow delivery while the camera is still zooming does not replace the departure view',()=>{
  const previous=frame(10,13),moving=frame(800,10);
  assert.equal(wheelDeparture(previous,moving,false).camera,previous.camera);
  assert.equal(wheelDeparture(previous,moving,true).camera,moving.camera);
});

test('a paused layer step keeps the departure until the same input is reset or reversed',()=>{
  const start=frame(10,13.64),paused=frame(1700,13.50);
  assert.equal(wheelDeparture(start,paused,true,1.42).camera,start.camera);
  assert.equal(wheelDeparture(start,paused,false,1).camera,paused.camera);
  const reversed=frame(1800,13.50,{direction:'exit'});
  assert.equal(wheelDeparture(start,reversed,true,1.42).camera,reversed.camera);
  const peer=frame(1800,13.50,{displayId:'book:5'});
  assert.equal(wheelDeparture(start,peer,false,1.42).camera,peer.camera);
});
