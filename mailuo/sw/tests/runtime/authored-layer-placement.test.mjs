import test from 'node:test';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {importPack} from '../../dist/package-io/src/index.js';
import {deriveAuthoredLayerPlan,prepareAuthoredSpatial,prepareAuthoredLayerPositions,inspectAuthoredLayerGeometry} from '../../dist/spatial-engine/src/index.js';
import {inspectAuthoredLayerSpaces} from '../../dist/view-engine/src/index.js';
import {layeredLayout} from '../../dist/layout-engine/src/local-layout.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function input(){
  const view=structuredClone(fixture.views[0]),snapshot=importPack(fixture).editor.snapshot;
  const config=view.authoredDisplay;
  config.layers[1].visible=false;
  config.layers.push({id:'blank',name:'待编辑',visible:true,mailuoLayoutMode:'auto'});
  config.layers[0].mailuoLayerSpace={format:'mailuo-authored-layer-space',version:1,scale:.072,originX:7,originY:8};
  config.transitions=[{id:'across',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  config.nodeDisplays[0].position={x:0,y:-52,extra:{untouched:true}};
  config.nodeDisplays[1].fixed=false;
  return {view,snapshot,schema:structuredClone(fixture.schema)};
}
async function compare(inputs){
  const before=structuredClone(inputs);
  const full=await prepareAuthoredSpatial(inputs),actual=await prepareAuthoredLayerPositions(inputs);
  assert.equal(full.status,'authored');assert.equal(actual.status,'authored');
  assert.equal(actual.unitScale,full.unitScale);
  assert.deepEqual(actual.layout.nodePositions,full.layout.nodePositions);
  const config=inputs.view.authoredDisplay,spaces=inspectAuthoredLayerSpaces(config).spaces;
  const transform=p=>deriveAuthoredLayerPlan(config,p.layout,p.unitScale,undefined,id=>spaces.get(id));
  assert.deepEqual(transform(actual),transform(full));
  actual.layout.nodePositions.values().next().value.x=9000;
  assert.deepEqual(inputs,before);
}
test('service coordinates for manual, implicit, hidden and empty layers match the full spatial transforms',async()=>{
  const data=input();
  await compare(data);
  data.view.authoredDisplay.layers[0].mailuoLayoutMode='manual';
  data.view.authoredDisplay.layers[1].mailuoLayoutMode='manual';
  data.view.authoredDisplay.nodeDisplays[1].mailuoParentDisplayId='node:a:letters';
  await compare(data);
  // The recipient appears on a different, hidden layer. This is a diagnosed
  // partial display, not an instruction to move the local endpoint.
  data.view.authoredDisplay.relationDisplays[0].branches.find(b=>b.role==='recipient').nodeDisplayId='node:b:people';
  await compare(data);
  const pending=prepareAuthoredLayerPositions(data);
  data.view.authoredDisplay.nodeDisplays[0].position.x=17;
  assert.equal((await pending).layout.nodePositions.get('node:a:letters').x,0);
});
test('stored coordinates on an automatic layer and a missing manual point still require full placement',async()=>{
  const original=layeredLayout.layout;
  let calls=0;
  layeredLayout.layout=async function(...args){calls++;return original.apply(this,args);};
  try{
    const automatic=input();automatic.view.authoredDisplay.layers[1].mailuoLayoutMode='auto';
    await compare(automatic);
    assert.equal(calls,2);
    const mixed=input();mixed.view.authoredDisplay.layers[0].mailuoLayoutMode='manual';
    delete mixed.view.authoredDisplay.nodeDisplays[0].position;
    await compare(mixed);
    assert.equal(calls,4);
  }finally{layeredLayout.layout=original;}
});
test('coordinate-only reads keep configuration validation, absent and occupied results',async()=>{
  for(const [field,value,err] of [['visuals',false,/view.visuals/],['spatial',{unitScale:-1},/unitScale/],
    ['authoredStyles',{format:'mailuo-authored-styles',version:1,node:42},/authoredStyles.node/]]){
    const data=input();data.view[field]=value;
    await assert.rejects(prepareAuthoredSpatial(data),err);
    await assert.rejects(prepareAuthoredLayerPositions(data),err);
    assert.throws(()=>inspectAuthoredLayerGeometry(data),err);
  }
  const data=input();
  for(const state of ['occupied','absent']){
    if(state==='occupied')data.view.authoredDisplay={format:'unknown',version:27};
    else delete data.view.authoredDisplay;
    assert.deepEqual(await prepareAuthoredLayerPositions(data),await prepareAuthoredSpatial(data));
    assert.deepEqual(inspectAuthoredLayerGeometry(data),await prepareAuthoredSpatial(data));
  }
});


test('stored geometry includes hidden and folded records, with detached coordinates and projected target diagnostics',async()=>{
  const source=input(),before=structuredClone(source);
  const config=source.view.authoredDisplay;
  config.nodeDisplays[0].mailuoCollapsed=true;
  config.nodeDisplays[1].mailuoParentDisplayId=config.nodeDisplays[0].id;
  config.relationDisplays[0].branches.find(b=>b.role==='recipient').nodeDisplayId='node:b:people';
  const projected=inspectAuthoredLayerGeometry(source);
  assert.equal(projected.status,'authored');
  assert.equal(projected.projection.nodes.filter(n=>n.kind==='record').length,config.nodeDisplays.length);
  assert.ok(projected.issues.length>0);
  assert.deepEqual(projected.config,config);
  projected.config.nodeDisplays[0].position.x=-104;
  assert.deepEqual(config.nodeDisplays[0].position,before.view.authoredDisplay.nodeDisplays[0].position);
});
