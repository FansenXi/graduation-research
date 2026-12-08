import test from 'node:test';
import assert from 'node:assert/strict';
import {deriveAuthoredLayerPlan,authoredWorldPoint,authoredLocalPoint} from '../../dist/spatial-engine/src/index.js';

function cfg(layers,nodeDisplays){
  return {format:'mailuo-authored-display',version:1,layers,nodeDisplays,relationDisplays:[],transitions:[]};
}
function layout(nodePositions){
  return {nodePositions:new Map(nodePositions),positionsByRenderId:new Map(),hubMembers:new Map()};
}

test('deriveAuthoredLayerPlan is deterministic',()=>{
  const c=cfg([{id:'a',name:'A',visible:true},{id:'b',name:'B',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
     {id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}},
     {id:'n3',entityId:'e3',layerId:'b',position:{x:0,y:0}},
     {id:'n4',entityId:'e4',layerId:'b',position:{x:10,y:0}}]);
  const l=layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:0,y:0}],['n4',{x:10,y:0}]]);
  const p1=deriveAuthoredLayerPlan(c,l,0.01);
  const p2=deriveAuthoredLayerPlan(c,l,0.01);
  assert.deepEqual(p1,p2);
});

test('layers derive adaptive per-layer scales normalized to a reference extent',()=>{
  const c=cfg([{id:'a',name:'A',visible:true},{id:'b',name:'B',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
     {id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}},
     {id:'n3',entityId:'e3',layerId:'b',position:{x:0,y:0}},
     {id:'n4',entityId:'e4',layerId:'b',position:{x:10,y:0}}]);
  const l=layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:0,y:0}],['n4',{x:10,y:0}]]);
  const p=deriveAuthoredLayerPlan(c,l,0.01);
  const ta=p.transforms.get('a'),tb=p.transforms.get('b');
  assert.ok(ta&&tb);
  // Reference diagonal is the median of {100,10}=55; the sparse layer shrinks, the dense layer grows.
  // scale_a = 0.01*clamp(55/100,0.25,2)=0.0055; scale_b = 0.01*clamp(55/27.5,0.25,2)=0.02.
  assert.ok(Math.abs(ta.scale-0.0055)<1e-12,`scale a=${ta.scale}`);
  assert.ok(Math.abs(tb.scale-0.02)<1e-12,`scale b=${tb.scale}`);
  assert.notEqual(ta.scale,tb.scale);
  // Each centroid maps to [cx*unitScale, -cy*unitScale], independent of the per-layer scale.
  const ca=authoredWorldPoint(p,'a',{x:50,y:0});
  assert.ok(Math.abs(ca[0]-0.5)<1e-9,`cx=${ca[0]}`);
  assert.ok(Math.abs(ca[1])<1e-9);
  assert.equal(ca[2],ta.depth);
  const cb=authoredWorldPoint(p,'b',{x:5,y:0});
  assert.ok(Math.abs(cb[0]-0.05)<1e-9,`cx=${cb[0]}`);
  assert.ok(Math.abs(cb[1])<1e-9);
});

test('depths descend by author order with a consistent gap',()=>{
  const c=cfg([{id:'a',name:'A',visible:true},{id:'b',name:'B',visible:true},{id:'c',name:'C',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
     {id:'n2',entityId:'e2',layerId:'b',position:{x:0,y:0}},
     {id:'n3',entityId:'e3',layerId:'c',position:{x:0,y:0}}]);
  const l=layout([['n1',{x:0,y:0}],['n2',{x:0,y:0}],['n3',{x:0,y:0}]]);
  const p=deriveAuthoredLayerPlan(c,l,0.01);
  const d0=p.transforms.get('a').depth,d1=p.transforms.get('b').depth,d2=p.transforms.get('c').depth;
  assert.equal(d0,0);
  assert.ok(d0>d1&&d1>d2,`expected descending, got ${d0},${d1},${d2}`);
  assert.ok(Math.abs((d0-d1)-(d1-d2))<1e-9,`gap not uniform: ${d0-d1} vs ${d1-d2}`);
});

test('world→local round-trips exactly',()=>{
  const c=cfg([{id:'a',name:'A',visible:true},{id:'b',name:'B',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
     {id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}},
     {id:'n3',entityId:'e3',layerId:'b',position:{x:3,y:7}},
     {id:'n4',entityId:'e4',layerId:'b',position:{x:10,y:0}}]);
  const l=layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:3,y:7}],['n4',{x:10,y:0}]]);
  const p=deriveAuthoredLayerPlan(c,l,0.01);
  for(const [id,pt] of [['a',{x:3.5,y:-2.5}],['b',{x:12.34,y:5.5}]]){
    const w=authoredWorldPoint(p,id,pt);
    const back=authoredLocalPoint(p,id,w);
    assert.ok(Math.abs(back.x-pt.x)<1e-9,`x ${back.x} != ${pt.x}`);
    assert.ok(Math.abs(back.y-pt.y)<1e-9,`y ${back.y} != ${pt.y}`);
  }
});

test('empty layer falls back to unitScale, single/coincident nodes stay finite',()=>{
  const c=cfg([{id:'a',name:'A',visible:true},{id:'empty',name:'E',visible:false},{id:'one',name:'O',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
     {id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}},
     {id:'n3',entityId:'e3',layerId:'one',position:{x:5,y:5}}]);
  const l=layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:5,y:5}]]);
  const p=deriveAuthoredLayerPlan(c,l,0.01);
  for(const [id,t] of p.transforms){
    assert.ok(Number.isFinite(t.scale)&&t.scale>0,`scale of ${id}=${t.scale}`);
    assert.ok(Number.isFinite(t.originX)&&Number.isFinite(t.originY));
    assert.ok(Number.isFinite(t.depth));
  }
  // empty layer keeps unitScale
  assert.equal(p.transforms.get('empty').scale,0.01);
});

test('coincident (all same point) layers derive a usable finite scale',()=>{
  const c=cfg([{id:'a',name:'A',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:9,y:9}},
     {id:'n2',entityId:'e2',layerId:'a',position:{x:9,y:9}}]);
  const l=layout([['n1',{x:9,y:9}],['n2',{x:9,y:9}]]);
  const p=deriveAuthoredLayerPlan(c,l,0.01);
  const t=p.transforms.get('a');
  assert.ok(t&&Number.isFinite(t.scale)&&t.scale>0);
  const w=authoredWorldPoint(p,'a',{x:9,y:9});
  assert.ok(Number.isFinite(w[0])&&Number.isFinite(w[1])&&Number.isFinite(w[2]));
});

test('does not mutate its inputs',()=>{
  const nodeDisplays=[{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
    {id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}}];
  const nodePositions=new Map([['n1',{x:0,y:0}],['n2',{x:100,y:0}]]);
  const layers=[{id:'a',name:'A',visible:true}];
  const before=JSON.stringify({layers,nodeDisplays,pts:[...nodePositions]});
  deriveAuthoredLayerPlan(cfg(layers,nodeDisplays),layout(nodePositions),0.01);
  assert.equal(JSON.stringify({layers,nodeDisplays,pts:[...nodePositions]}),before);
});

test('unknown layer falls back to identity (unitScale, origin 0)',()=>{
  const c=cfg([{id:'a',name:'A',visible:true}],[{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}}]);
  const l=layout([['n1',{x:0,y:0}]]);
  const p=deriveAuthoredLayerPlan(c,l,0.01);
  const w=authoredWorldPoint(p,'missing',{x:7,y:8});
  assert.deepEqual(w,[7,-8,0]);
  const back=authoredLocalPoint(p,'missing',[7,-8,0]);
  assert.deepEqual(back,{x:7,y:8});
});

test('a persisted layer space is honored and immune to later node edits',()=>{
  const c=cfg([{id:'a',name:'A',visible:true},{id:'b',name:'B',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},
     {id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}},
     {id:'n3',entityId:'e3',layerId:'b',position:{x:0,y:0}},
     {id:'n4',entityId:'e4',layerId:'b',position:{x:10,y:0}}]);
  const l1=layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:0,y:0}],['n4',{x:10,y:0}]]);
  const before=deriveAuthoredLayerPlan(c,l1,0.01);
  const spaceOf=(id)=>before.transforms.has(id)?before.transforms.get(id):undefined;
  // n4 in layer b moves 10 -> 90, changing layer b's bounding box. The persisted space must not change.
  const after=deriveAuthoredLayerPlan(c,layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:0,y:0}],['n4',{x:90,y:0}]]),0.01,undefined,spaceOf);
  const ta=before.transforms.get('a'),tb=before.transforms.get('b');
  const fa=after.transforms.get('a'),fb=after.transforms.get('b');
  assert.ok(ta&&tb&&fa&&fb);
  assert.equal(fa.scale,ta.scale);assert.equal(fa.originX,ta.originX);assert.equal(fa.originY,ta.originY);
  assert.equal(fb.scale,tb.scale);assert.equal(fb.originX,tb.originX);assert.equal(fb.originY,tb.originY);
  // untouched node n1 keeps its exact world position.
  const w1=authoredWorldPoint(before,'a',{x:0,y:0});
  const w2=authoredWorldPoint(after,'a',{x:0,y:0});
  assert.deepEqual(w2,w1);
});

test('a new layer derives its own adaptive space without disturbing existing persisted layers',()=>{
  const c=cfg([{id:'a',name:'A',visible:true}],[{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},{id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}}]);
  const before=deriveAuthoredLayerPlan(c,layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}]]),0.01);
  const spaceOf=(id)=>id==='a'?before.transforms.get('a'):undefined;
  const c2=cfg([{id:'a',name:'A',visible:true},{id:'b',name:'B',visible:true}],
    [{id:'n1',entityId:'e1',layerId:'a',position:{x:0,y:0}},{id:'n2',entityId:'e2',layerId:'a',position:{x:100,y:0}},
     {id:'n3',entityId:'e3',layerId:'b',position:{x:0,y:0}},{id:'n4',entityId:'e4',layerId:'b',position:{x:20,y:0}}]);
  const after=deriveAuthoredLayerPlan(c2,layout([['n1',{x:0,y:0}],['n2',{x:100,y:0}],['n3',{x:0,y:0}],['n4',{x:20,y:0}]]),0.01,undefined,spaceOf);
  const ta=before.transforms.get('a'),fa=after.transforms.get('a'),fb=after.transforms.get('b');
  assert.ok(ta&&fa&&fb);
  assert.equal(fa.scale,ta.scale);
  assert.equal(fa.originX,ta.originX);assert.equal(fa.originY,ta.originY);
  // the new layer derives a finite adaptive scale, with the fixed author-order depth spacing.
  assert.ok(Number.isFinite(fb.scale)&&fb.scale>0);
  assert.equal(fb.depth,ta.depth-5.5);
});
