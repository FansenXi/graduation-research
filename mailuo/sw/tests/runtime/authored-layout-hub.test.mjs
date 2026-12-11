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


test('fully manual layers are laid out independently even when local coordinates are identical',async()=>{
  const cfg={
    format:'mailuo-authored-display',version:1,
    layers:[
      {id:'layer:upper',name:'上层',visible:true},
      {id:'layer:lower',name:'下层',visible:true},
    ],
    nodeDisplays:[
      {id:'upper:a',entityId:'entity:a',layerId:'layer:upper',position:{x:0,y:0}},
      {id:'upper:b',entityId:'entity:b',layerId:'layer:upper',position:{x:200,y:0}},
      {id:'lower:a',entityId:'entity:a',layerId:'layer:lower',position:{x:0,y:0}},
      {id:'lower:b',entityId:'entity:b',layerId:'layer:lower',position:{x:200,y:0}},
    ],
    relationDisplays:[],transitions:[],
  };
  const graph={
    nodes:[
      {renderId:'upper:record:a',kind:'record',nodeDisplayId:'upper:a',entityId:'entity:a',layerId:'layer:upper',label:'A'},
      {renderId:'upper:record:b',kind:'record',nodeDisplayId:'upper:b',entityId:'entity:b',layerId:'layer:upper',label:'B'},
      {renderId:'lower:record:a',kind:'record',nodeDisplayId:'lower:a',entityId:'entity:a',layerId:'layer:lower',label:'A'},
      {renderId:'lower:record:b',kind:'record',nodeDisplayId:'lower:b',entityId:'entity:b',layerId:'layer:lower',label:'B'},
      {renderId:'upper:hub',kind:'aggregate',displayId:'upper:display',relationId:'upper:rel',layerId:'layer:upper',
        memberRenderIds:['upper:record:a','upper:record:b'],visibleMemberRenderIds:['upper:record:a','upper:record:b']},
      {renderId:'lower:hub',kind:'aggregate',displayId:'lower:display',relationId:'lower:rel',layerId:'layer:lower',
        memberRenderIds:['lower:record:a','lower:record:b'],visibleMemberRenderIds:['lower:record:a','lower:record:b']},
    ],
    edges:[
      {renderId:'upper:branch:a',displayId:'upper:display',branchId:'a',relationId:'upper:rel',source:'upper:hub',target:'upper:record:a'},
      {renderId:'upper:branch:b',displayId:'upper:display',branchId:'b',relationId:'upper:rel',source:'upper:hub',target:'upper:record:b'},
      {renderId:'lower:branch:a',displayId:'lower:display',branchId:'a',relationId:'lower:rel',source:'lower:hub',target:'lower:record:a'},
      {renderId:'lower:branch:b',displayId:'lower:display',branchId:'b',relationId:'lower:rel',source:'lower:hub',target:'lower:record:b'},
    ],
    hubs:[],layers:[],warnings:[],
  };
  const result=await layoutAuthoredDisplays('view:multi-layer',cfg,graph);
  assert.deepEqual(result.nodePositions.get('upper:a'),{x:0,y:0});
  assert.deepEqual(result.nodePositions.get('lower:a'),{x:0,y:0});
  assert.deepEqual(result.nodePositions.get('upper:b'),{x:200,y:0});
  assert.deepEqual(result.nodePositions.get('lower:b'),{x:200,y:0});
  assert.deepEqual(result.positionsByRenderId.get('upper:hub'),result.positionsByRenderId.get('lower:hub'));
});
