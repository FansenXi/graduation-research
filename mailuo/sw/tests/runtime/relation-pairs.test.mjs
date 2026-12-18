import test from 'node:test';
import assert from 'node:assert/strict';
import {relationPairs,keyPositions} from '../../apps/web-react/src/spatial/interaction/relation-pairs.ts';

function display(id,nodes,layerId='board',extra={}){
  return nodes.map((node,i)=>({renderId:JSON.stringify([id,i]),displayId:id,relationId:'shared-relation',layerId,
    endpointRenderIds:['hub:'+id,node],...extra}));
}
function geometry(edges){
  return {edges,styles:new Map(edges.map(e=>[e.renderId,{semanticTitle:'共同负责',opacity:.28}]))};
}
const edges=[...display('first',['a','b']),...display('second',['c','a']),...display('third',['d','e'],'other')];

test('same name and same logical relation still use separate display numbers in the active layer',()=>{
  const plan=relationPairs(geometry(edges),'board');
  assert.deepEqual([...plan.displays.keys()],['first','second']);
  assert.deepEqual([...plan.nodes.get('a').offsets.keys()],['first','second']);
  assert.deepEqual([...plan.nodes.get('b').offsets.keys()],['first']);
  assert.deepEqual([...plan.nodes.get('c').offsets.keys()],['second']);
  assert.notEqual(plan.displays.get('first').number,plan.displays.get('second').number);
  assert.notEqual(plan.displays.get('first').color,plan.displays.get('second').color);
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
  const boxes=[];
  for(const [id,offset] of strip.offsets){
    const pair=plan.displays.get(id);
    assert.ok(offset.x+pair.width<=strip.width&&offset.y+16<=strip.height);
    if(pair.number>=10)assert.ok(pair.width>=20);
    for(const box of boxes)assert.ok(offset.y>=box.y+16||offset.x>=box.x+box.width);
    boxes.push({...offset,width:pair.width});
  }
});

test('a margin caption has exactly its own two endpoint keys, or no keys if either title is unavailable',()=>{
  const plan=relationPairs(geometry(edges),'board'),pair=plan.displays.get('first');
  const positions=new Map(['a','b','c'].map((id,index)=>[id,{x:50,y:index*50,width:120,height:20,visible:true}]));
  const caption={x:12,y:646,width:96,height:22};
  const slots=keyPositions(pair,plan,positions,caption);
  assert.deepEqual(slots.map(s=>s.endpoint),['','a','b']);
  for(const slot of slots){
    const box=positions.get(slot.endpoint)??caption;
    assert.ok(slot.x>=box.x&&slot.y>=box.y&&slot.x+pair.width<=box.x+box.width&&slot.y+16<=box.y+box.height);
  }
  positions.get('b').visible=false;
  assert.equal(keyPositions(pair,plan,positions,caption),undefined);
  positions.delete('b');
  assert.equal(keyPositions(pair,plan,positions,caption),undefined);
});
