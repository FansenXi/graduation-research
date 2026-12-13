import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/wheel-route.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {selectWheelRoute,isReciprocalReturn,wheelDeparture}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const clone=structuredClone;
const layer=(id,name)=>({id,name:name??id,visible:true});
// A realistic candidate mirrors what App builds from authoredLayerDestinations:
// the full layer + node (with entityId/position) plus caller identity (route, direction).
const cand=(layerId,nodeId,entityId,routeId)=>({layer:{id:layerId},node:{id:nodeId,entityId,layerId,position:{x:1,y:2}},route:{id:routeId},direction:'enter'});
const run=(layers,direction,candidates)=>selectWheelRoute({layers,direction,candidates});
const visit=(over)=>({viewScope:'scope',direction:'enter',sourceDisplayId:'node:src',landingDisplayId:'node:land',...over});
const reciprocal=(over)=>isReciprocalReturn({viewScope:'scope',direction:'exit',sourceDisplayId:'node:land',destinationDisplayId:'node:src',visit:visit(),...over});

test('inward scroll picks the first layer with a valid candidate by author order, not candidate order',()=>{
  const layers=[layer('layer:a'),layer('layer:b'),layer('layer:c')];
  const candidates=[cand('layer:c','node:c','r:c','t:c'),cand('layer:a','node:a','r:a','t:a'),cand('layer:b','node:b','r:b','t:b')];
  const result=run(layers,'enter',candidates);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:a');
  assert.equal(result.option.node.id,'node:a');
  assert.equal(result.direction,'enter');
});

test('layers without candidates are skipped and unknown layers are ignored entirely',()=>{
  const layers=[layer('layer:empty'),layer('layer:a'),layer('layer:b')];
  const candidates=[cand('layer:b','node:b','r:b','t:b'),cand('layer:absent','node:x','r:x','t:x')];
  const result=run(layers,'enter',candidates);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:b');
  assert.equal(result.option.node.id,'node:b');
});

test('editor author order alone decides priority regardless of id, name, depth or position',()=>{
  const layers=[layer('layer:gamma','末'),layer('layer:alpha','首'),layer('layer:beta','中')];
  const shuffled=[cand('layer:beta','node:beta','r:b','t:b'),cand('layer:alpha','node:alpha','r:a','t:a')];
  for(const extra of [
    layers=>layers.forEach((l,i)=>{l.depth=i;l.coordinates={x:-999*i,y:999}}),
    layers=>layers.forEach((l,i)=>{l.name=`改名${i}`}),
  ]){
    const mutated=clone(layers);extra(mutated);
    const result=run(mutated,'enter',clone(shuffled));
    assert.equal(result.kind,'direct');
    assert.equal(result.layerId,'layer:alpha','author order wins over id/name/depth/position');
    assert.equal(result.option.node.id,'node:alpha');
  }
});

test('selecting never mutates the layers or candidates arrays or their objects',()=>{
  const layers=[layer('layer:a'),layer('layer:b')];
  const candidates=[cand('layer:b','node:b','r:b','t:b'),cand('layer:b','node:b2','r:b2','t:b2'),cand('layer:a','node:a','r:a','t:a')];
  const layersBefore=clone(layers),candidatesBefore=clone(candidates);
  const result=run(layers,'enter',candidates);
  assert.equal(result.kind,'direct');
  assert.deepEqual(layers,layersBefore);
  assert.deepEqual(candidates,candidatesBefore);
});

test('outward scroll picks the last layer with an exit candidate, never a bare return',()=>{
  const layers=[layer('layer:a'),layer('layer:b'),layer('layer:c')];
  const candidates=[cand('layer:a','node:a','r:a','t:a'),cand('layer:c','node:c','r:c','t:c')];
  const result=run(layers,'exit',candidates);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:c');
  assert.equal(result.option.node.id,'node:c');
  assert.equal(result.direction,'exit');
});

test('outward scroll with no exit mapping is ordinary zoom',()=>{
  assert.deepEqual(run([layer('layer:a')],'exit',[]),{kind:'none'});
  // A candidate whose layer is not in the author list is not a destination.
  assert.deepEqual(run([layer('layer:a')],'exit',[cand('layer:absent','node:x','r:x','t:x')]),{kind:'none'});
});

test('multiple same-layer enter targets land on the first transitions entry, not sorted',()=>{
  const layers=[layer('layer:works')];
  // Ids are deliberately not in sorted order; the first caller entry must win.
  const candidates=[cand('layer:works','node:second','person:b','t:second'),cand('layer:works','node:first','person:a','t:first'),cand('layer:works','node:third','person:c','t:third')];
  const result=run(layers,'enter',candidates);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:works');
  assert.equal(result.option.node.id,'node:second','first transitions entry wins, not sorted id/name/coordinate');
});

test('reversing the transitions order changes which same-layer target is chosen',()=>{
  const layers=[layer('layer:a')];
  const first=cand('layer:a','node:one','r:one','t:one');
  const second=cand('layer:a','node:two','r:two','t:two');
  const forward=run(layers,'enter',[first,second]);
  assert.equal(forward.kind,'direct');
  assert.equal(forward.option.node.id,'node:one');
  assert.equal(forward.option,first);
  const reversed=run(layers,'enter',[second,first]);
  assert.equal(reversed.option.node.id,'node:two');
  assert.equal(reversed.option,second);
});

test('same-layer exit targets also land on the first transitions entry',()=>{
  const layers=[layer('layer:overview')];
  const candidates=[cand('layer:overview','node:a','r:a','t:a'),cand('layer:overview','node:b','r:b','t:b')];
  const result=run(layers,'exit',candidates);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:overview');
  assert.equal(result.option.node.id,'node:a');
});

test('a nearer author layer always excludes farther layers regardless of candidate order',()=>{
  const layers=[layer('layer:near'),layer('layer:far')];
  const candidates=[cand('layer:far','node:far','r:far','t:far'),cand('layer:near','node:near','r:near','t:near')];
  const inward=run(layers,'enter',candidates);
  assert.equal(inward.layerId,'layer:near');
  assert.equal(inward.option.node.id,'node:near');
  const outward=run(layers,'exit',candidates);
  assert.equal(outward.layerId,'layer:far');
  assert.equal(outward.option.node.id,'node:far');
});

test('repeated mappings of one display keep the first occurrence as the destination',()=>{
  const layers=[layer('layer:a'),layer('layer:b')];
  const first=cand('layer:b','node:b','person:b','route:first');
  const second=cand('layer:b','node:b','person:b','route:second');
  const result=run(layers,'enter',[first,second]);
  assert.equal(result.kind,'direct');
  assert.equal(result.layerId,'layer:b');
  assert.equal(result.option,first,'the first mapping wins and caller identity is preserved by reference');
  assert.equal(result.option.route.id,'route:first');
});

test('a single valid target goes straight there and no candidate falls back to ordinary zoom',()=>{
  const layers=[layer('layer:a')];
  const only=cand('layer:a','node:a','r:a','t:a');
  const single=run(layers,'enter',[only]);
  assert.equal(single.kind,'direct');
  assert.equal(single.option,only);
  assert.equal(single.option.node.entityId,'r:a');
  assert.deepEqual(single.option.node.position,{x:1,y:2});
  assert.deepEqual(run(layers,'enter',[]),{kind:'none'});
  assert.deepEqual(run(layers,'exit',[]),{kind:'none'});
  // A candidate whose layer is not in the author list is not a destination.
  assert.deepEqual(run(layers,'enter',[cand('layer:missing','node:x','r:x','t:x')]),{kind:'none'});
});

test('layer choice follows author order alone, while the within-layer target follows caller order',()=>{
  const layers=[layer('layer:a'),layer('layer:b'),layer('layer:c')];
  const base=[cand('layer:c','node:c','r:c','t:c'),cand('layer:b','node:b','r:b','t:b'),cand('layer:a','node:a','r:a','t:a')];
  const reversed=[...base].reverse();
  // One candidate per layer: reversing caller order does not change the layer.
  assert.equal(run(layers,'enter',base).layerId,'layer:a');
  assert.equal(run(layers,'enter',reversed).layerId,'layer:a');
  assert.equal(run(layers,'exit',base).layerId,'layer:c');
  assert.equal(run(layers,'exit',reversed).layerId,'layer:c');
});

test('reciprocal return matches only the exact reverse pair in the same scope',()=>{
  assert.equal(reciprocal(),true);
  // An exit visit returns via enter.
  assert.equal(isReciprocalReturn({viewScope:'scope',direction:'enter',sourceDisplayId:'node:land',destinationDisplayId:'node:src',
    visit:visit({direction:'exit'})}),true);
  // The same direction as the visit is never a reciprocal return.
  assert.equal(reciprocal({direction:'enter'}),false);
  assert.equal(reciprocal({visit:visit({direction:'exit'})}),false);
  // Scope must match on both sides.
  assert.equal(reciprocal({viewScope:'other'}),false);
  assert.equal(reciprocal({visit:visit({viewScope:'other'})}),false);
  // No visit, no reciprocal return.
  assert.equal(reciprocal({visit:undefined}),false);
});

test('a sibling display of the same record is not the reciprocal return',()=>{
  // Current selected display is a sibling of the visit's landing display (same record, different display).
  assert.equal(reciprocal({sourceDisplayId:'node:land:sibling'}),false);
  // Chosen destination is a sibling of the visit's source display (same record, different display).
  assert.equal(reciprocal({destinationDisplayId:'node:src:sibling'}),false);
  // Missing identities never match.
  assert.equal(reciprocal({sourceDisplayId:undefined}),false);
  assert.equal(reciprocal({visit:visit({sourceDisplayId:undefined})}),false);
  assert.equal(reciprocal({visit:visit({landingDisplayId:undefined})}),false);
});

test('missing or empty concrete endpoints can never match, even when both sides are absent',()=>{
  // Both current source and visit landing missing: undefined === undefined must not match.
  assert.equal(reciprocal({sourceDisplayId:undefined,visit:visit({landingDisplayId:undefined})}),false);
  // Empty strings must not match each other either.
  assert.equal(reciprocal({sourceDisplayId:'',destinationDisplayId:'',visit:visit({sourceDisplayId:'',landingDisplayId:''})}),false);
  // An empty destination against an empty visit source must not match.
  assert.equal(reciprocal({destinationDisplayId:'',visit:visit({sourceDisplayId:''})}),false);
});

test('a nearer reverse layer wins over the saved source, and is not a reciprocal return',()=>{
  const layers=[layer('layer:a'),layer('layer:b')];
  // The saved source lives in layer:a (node:src); a nearer exit mapping lands in layer:b.
  const candidates=[cand('layer:a','node:src','r:src','t:src'),cand('layer:b','node:near','r:near','t:near')];
  const selection=run(layers,'exit',candidates);
  assert.equal(selection.kind,'direct');
  assert.equal(selection.layerId,'layer:b');
  assert.equal(selection.option.node.id,'node:near');
  // The chosen destination is not the saved source display, so it is not a reciprocal return.
  assert.equal(isReciprocalReturn({viewScope:'scope',direction:'exit',sourceDisplayId:'node:land',destinationDisplayId:'node:near',
    visit:visit({sourceDisplayId:'node:src',landingDisplayId:'node:land'})}),false);
});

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
