import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutAuthoredDisplays} from '../../dist/layout-engine/src/index.js';

const config=(positions)=>({format:'mailuo-authored-display',version:1,
  layers:[{id:'layer:main',name:'主线',visible:true}],
  nodeDisplays:positions.map(([id,entityId,position])=>({id,entityId,layerId:'layer:main',position})),
  relationDisplays:[],transitions:[]});

const projection=(members)=>({
  nodes:[...members.map((id,index)=>({renderId:`record:${id}`,kind:'record',nodeDisplayId:id,entityId:id,
    layerId:'layer:main',label:id})),
    {renderId:'relation-hub:rel',kind:'aggregate',displayId:'display:rel',relationId:'rel',
      layerId:'layer:main',memberRenderIds:members.map(id=>`record:${id}`),
      visibleMemberRenderIds:members.map(id=>`record:${id}`)}],
  edges:members.map((id,index)=>({renderId:`branch:${index}`,displayId:'display:rel',branchId:`role:${index}`,
    relationId:'rel',source:'relation-hub:rel',target:`record:${id}`,endpointRenderIds:['relation-hub:rel',`record:${id}`]})),
  hubs:[],layers:[],warnings:[]});

test('a three-role hub whose participants are collinear steps off the axis',async()=>{
  const cfg=config([['na','a',{x:0,y:0}],['nb','b',{x:100,y:0}],['nc','c',{x:200,y:0}]]);
  const layout=await layoutAuthoredDisplays('view:hub',cfg,projection(['na','nb','nc']));
  const hub=layout.positionsByRenderId.get('relation-hub:rel');
  assert.ok(hub);
  // The centroid would sit exactly on the participants' line, collapsing every branch onto one axis.
  assert.ok(Math.abs(hub.y)>20,`hub y=${hub.y}`);
  for(const id of ['na','nb','nc']){
    const point=layout.positionsByRenderId.get(`record:${id}`);
    assert.ok(Math.hypot(hub.x-point.x,hub.y-point.y)>=20);
  }
});

test('a two-role hub stays exactly at the participants midpoint',async()=>{
  const cfg=config([['na','a',{x:0,y:0}],['nb','b',{x:100,y:40}]]);
  const layout=await layoutAuthoredDisplays('view:hub',cfg,projection(['na','nb']));
  assert.deepEqual(layout.positionsByRenderId.get('relation-hub:rel'),{x:50,y:20});
});

test('manual coordinates far from the ELK origin keep a close, nonzero branch',async()=>{
  const positions=[['na','a',{x:12000,y:4000}],['nb','b',{x:12024,y:4000}]];
  const cfg=config(positions);
  const layout=await layoutAuthoredDisplays('view:hub',cfg,projection(['na','nb']));
  const hub=layout.positionsByRenderId.get('relation-hub:rel');
  for(const [id,,position] of positions){
    assert.deepEqual(layout.nodePositions.get(id),position);
    const distance=Math.hypot(hub.x-position.x,hub.y-position.y);
    assert.ok(distance>=24&&distance<=72,`local branch length ${distance}`);
  }
});
