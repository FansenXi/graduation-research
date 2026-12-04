import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/wheel-route.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {selectWheelRoute,isReciprocalReturn}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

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
  const candidates=[cand('layer:b','node:b','r:b','t:b'),cand('layer:b','node:b','r:b','t:b2'),cand('layer:a','node:a','r:a','t:a')];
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

test('several distinct displays in the chosen layer stay separate options, even for the same object or name',()=>{
  const layers=[layer('layer:works'),layer('layer:people')];
  // Two displays of the same object (person:b) and two displays sharing a name, all in layer:works.
  const candidates=[
    cand('layer:works','node:b:letters','person:b','t:b:letters'),
    cand('layer:works','node:b:second','person:b','t:b:second'),
    cand('layer:works','node:other','person:c','t:other'),
    cand('layer:people','node:a','person:a','t:a'),
  ];
  const result=run(layers,'enter',candidates);
  assert.equal(result.kind,'choices');
  assert.equal(result.layerId,'layer:works');
  assert.deepEqual(result.options.map(o=>o.node.id).sort(),['node:b:letters','node:b:second','node:other']);
  assert.equal(result.options.length,3,'same object or name must not be merged');
  // Same-object displays keep their own identities.
  const b=result.options.filter(o=>o.node.entityId==='person:b');
  assert.equal(b.length,2);
  assert.ok(new Set(b.map(o=>o.node.id)).size===2);
});

test('same-layer ambiguity also applies on exit',()=>{
  const layers=[layer('layer:detail'),layer('layer:overview')];
  // Two exit candidates in the same (last) layer must open a menu, not collapse or return.
  const candidates=[cand('layer:overview','node:a','r:a','t:a'),cand('layer:overview','node:b','r:b','t:b'),cand('layer:detail','node:c','r:c','t:c')];
  const result=run(layers,'exit',candidates);
  assert.equal(result.kind,'choices');
  assert.equal(result.layerId,'layer:overview');
  assert.deepEqual(result.options.map(o=>o.node.id).sort(),['node:a','node:b']);
});

test('repeated mappings of one display collapse to a single entry, keeping the first occurrence',()=>{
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

test('route array order never changes which layer or which distinct displays are chosen',()=>{
  const layers=[layer('layer:a'),layer('layer:b'),layer('layer:c')];
  const base=[cand('layer:c','node:c','r:c','t:c'),cand('layer:b','node:b','r:b','t:b'),cand('layer:a','node:a','r:a','t:a')];
  const reversed=[...base].reverse();
  assert.deepEqual(run(layers,'enter',base),run(layers,'enter',reversed));
  assert.equal(run(layers,'enter',reversed).layerId,'layer:a');
  assert.deepEqual(run(layers,'exit',base),run(layers,'exit',reversed));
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
