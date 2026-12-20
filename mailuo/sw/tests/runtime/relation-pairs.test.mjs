import test from 'node:test';
import assert from 'node:assert/strict';
import {relationPairs,markColor} from '../../apps/web-react/src/spatial/interaction/relation-pairs.ts';

function display(id,nodes,layerId='board',extra={}){
  return nodes.map((node,i)=>({renderId:JSON.stringify([id,i]),displayId:id,relationId:'shared-relation',layerId,
    endpointRenderIds:['hub:'+id,node],...extra}));
}
function geometry(edges){
  return {edges,bySegment:new Map(),styles:new Map(edges.map(e=>[e.renderId,{semanticTitle:'共同负责',opacity:.28}]))};
}
const edges=[...display('first',['a','b']),...display('second',['c','a']),...display('third',['d','e'],'other')];

test('same name and same logical relation still use separate display numbers in the active layer',()=>{
  const plan=relationPairs(geometry(edges),'board');
  assert.deepEqual([...plan.displays.keys()],['first','second']);
  assert.deepEqual([...plan.nodes.get('a').offsets.keys()],[1,2]);
  assert.deepEqual([...plan.nodes.get('b').offsets.keys()],[1]);
  assert.deepEqual([...plan.nodes.get('c').offsets.keys()],[2]);
  assert.notEqual(plan.displays.get('first').number,plan.displays.get('second').number);
  assert.notEqual(markColor(plan.displays.get('first').number),markColor(plan.displays.get('second').number));
  assert.equal(relationPairs(geometry(edges),null).displays.size,3);
});

test('permutation, initial branch and opacity changes never switch two endpoints',()=>{
  const a=geometry(edges),b=geometry([...edges].reverse());
  for(const style of b.styles.values())style.opacity=1;
  assert.deepEqual(relationPairs(a),relationPairs(b));
  const pairs=relationPairs(a);
  assert.deepEqual(pairs.displays.get('second').nodes,['a','c']);
  assert.deepEqual(pairs.displays.get('third').nodes,['d','e']);
});

test('do not invent a pair from incomplete, multi-party, hidden, self or role-only branches',()=>{
  const g=geometry([...display('partial',['a','b'],'board',{partial:{missing:[{participantId:'c'}]}}),
    ...display('self',['a','a']),...display('multi',['a','b','c']),...display('one',['a']),
    ...display('hidden',['a','b']),...display('roles',['c','d']),...display('empty',['a','c'])]);
  g.styles.get(JSON.stringify(['hidden',0])).opacity=0;
  g.styles.delete(JSON.stringify(['empty',1]));
  delete g.styles.get(JSON.stringify(['roles',0])).semanticTitle;
  const plan=relationPairs(g);
  assert.equal(plan.displays.size,0);assert.equal(plan.nodes.size,0);
});

test('shared nodes wrap two-digit keys into non-overlapping rows inside the host title',()=>{
  const all=Array.from({length:14},(_,i)=>display(String(i).padStart(2,'0'),['head','tail'+i])).flat();
  const plan=relationPairs(geometry(all)),strip=plan.nodes.get('head');
  assert.equal(strip.offsets.size,14);
  assert.ok(strip.height>16&&strip.width<90);
  assert.ok(strip.alternatives.some(s=>s.width<strip.width&&s.height>strip.height));
  assert.ok(strip.alternatives.some(s=>s.width>strip.width&&s.height<strip.height));
  for(const shape of [strip,...strip.alternatives]){
    assert.deepEqual([...shape.offsets.keys()],[...strip.offsets.keys()]);
    const boxes=[];
    for(const [id,offset] of shape.offsets){
      const pair=plan.displays.get(String(id-1).padStart(2,'0'));
      assert.ok(offset.x+pair.width<=shape.width&&offset.y+16<=shape.height);
      if(pair.number>=10)assert.ok(pair.width>=20);
      for(const box of boxes)assert.ok(offset.y>=box.y+16||offset.x>=box.x+box.width);
      boxes.push({...offset,width:pair.width});
    }
  }
});

test('two visible segments cannot turn a multi-claim bundle or repeated role into a binary assertion',()=>{
  const bundled=geometry([...display('many',['a','b']),...display('repeat',['a','b','b'])]);
  bundled.bySegment.set(bundled.edges[0].renderId,{hub:'many'});
  const plan=relationPairs(bundled);
  assert.equal(plan.displays.size,0);
  assert.equal(plan.nodes.size,0);
});

test('a multi-semantic display has one number only for a complete two-person bundle',()=>{
  const fixture=geometry(edges);
  const multi={completePair:true};
  const partial={completePair:false};
  for(const e of edges)fixture.bySegment.set(e.renderId,e.displayId==='first'?multi:partial);
  const result=relationPairs(fixture,'board');
  assert.deepEqual([...result.displays.keys()],['first']);
  assert.deepEqual([...result.nodes.keys()].sort(),['a','b']);
});
