import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const code=await build({entryPoints:['apps/web-react/src/canvas-arrangement.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {rememberArrangement,retainArrangement}=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'));

function plan(members=[],relation='coauthor'){
  const layers=[{id:'draft',name:'人物',visible:true,mailuoLayoutMode:'auto'},
    {id:'sources',name:'资料',visible:false,mailuoLayoutMode:'manual'}];
  const nodeDisplays=['A','B','C','D','E'].map((id,i)=>({id,entityId:id,layerId:i<4?'draft':'sources',
    ...(i===4&&{position:{x:28,y:44}})}));
  const nodes=nodeDisplays.map(n=>({kind:'record',layerId:n.layerId,nodeDisplayId:n.id,entityId:n.id,renderId:n.id}));
  const edges=members.map(id=>({source:relation,target:id,displayId:relation,renderId:relation+id,relationId:relation}));
  if(members.length)nodes.push({kind:'aggregate',layerId:'draft',renderId:relation,displayId:relation,memberRenderIds:members});
  const labels={nodes:new Map(nodes.map(n=>[n.renderId,{width:20,height:16}])),edges:new Map()};
  const base={view:{id:'v'},config:{layers,nodeDisplays},unitScale:1};
  return {scope:'local-workspace-view',labels,plan:{base,registry:{projection:{nodes,edges}}}};
}

const positions=new Map([['A',{x:0,y:0}],['B',{x:300,y:0}],['C',{x:150,y:180}],['D',{x:580,y:0}],['E',{x:28,y:44}]]);
const prior=()=>({...plan(),retained:false,placed:{nodePositions:structuredClone(positions)}});

test('stationary records receive the current hub, changed members and labels, then no stale route after removal',()=>{
  const first=plan(['A','B','C']);
  const original=structuredClone(first);
  const added=retainArrangement(first,prior());
  assert.deepEqual(first,original);
  assert.deepEqual(added.nodePositions,positions);
  assert.deepEqual(added.hubMembers.get('coauthor'),['A','B','C']);
  assert.equal(added.positionsByRenderId.size,6);
  const next=plan(['D','A','B'],'custody');
  const replaced=retainArrangement(next,{...first,placed:added,retained:true});
  assert.deepEqual(replaced.nodePositions,positions);
  assert.deepEqual([...replaced.hubMembers],[['custody',['A','B','D']]]);
  assert.ok(!replaced.positionsByRenderId.has('coauthor'));
  assert.notDeepEqual(replaced.positionsByRenderId.get('custody'),added.positionsByRenderId.get('coauthor'));
  const deleted=retainArrangement(plan(),{...next,placed:replaced,retained:true});
  assert.deepEqual(deleted.nodePositions,positions);
  assert.deepEqual(deleted.positionsByRenderId,positions);
  assert.equal(deleted.hubMembers.size,0);
});

test('structural and manual changes require their own placement, including a different underlying record',()=>{
  for(const mutate of [
    c=>c.nodeDisplays.pop(),c=>c.nodeDisplays.reverse(),c=>c.nodeDisplays[0].entityId='Z',
    c=>c.nodeDisplays[0].layerId='sources',c=>c.nodeDisplays[1].mailuoParentDisplayId='A',
    c=>c.nodeDisplays[1].mailuoTopicSide='right',c=>c.layers[0].mailuoLayoutMode='manual',
    c=>c.layers[0].mailuoLayerDepth=4,c=>c.nodeDisplays[4].position.x=90,
  ]){
    const next=plan();mutate(next.plan.base.config);assert.equal(retainArrangement(next,prior()),undefined);
  }
  assert.equal(retainArrangement({...plan(),scope:'different'},prior()),undefined);
  const next=plan();next.plan.base.config.layers[1].visible=true;
  assert.deepEqual(retainArrangement(next,prior()).nodePositions,positions);
});

test('local arrangement validates scope, manual constraints and every coordinate before reuse',t=>{
  const entries=new Map();
  const save=globalThis.localStorage;
  t.after(()=>{if(!save)delete globalThis.localStorage;else globalThis.localStorage=save;});
  globalThis.localStorage={
    getItem:k=>entries.get(k),setItem:(k,v)=>entries.set(k,v),removeItem:k=>entries.delete(k),
  };
  const active={...prior(),retained:true};
  rememberArrangement('here',active);
  assert.equal(entries.size,1);
  const [[key,raw]]=entries;
  assert.ok(!raw.includes('人物'));
  assert.deepEqual(retainArrangement(plan(),undefined,'here').nodePositions,positions);
  assert.equal(retainArrangement(plan(),undefined,'there'),undefined);
  assert.equal(retainArrangement({...plan(),scope:'alien'},undefined,'here'),undefined);
  for(const points of [[1,2],['0',1],[null,1],[1e99,1]]){
    const fake=JSON.parse(raw);
    fake[1][4]=points;
    entries.set(key,JSON.stringify(fake));
    assert.equal(retainArrangement(plan(),undefined,'here'),undefined);
  }
  entries.set(key,'{invalid');
  assert.equal(retainArrangement(plan(),undefined,'here'),undefined);
  rememberArrangement('here',prior());
  assert.equal(entries.size,0);
});
