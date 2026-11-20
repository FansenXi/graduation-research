import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/authoring-layer-focus.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {planAuthoringLayerFocus}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const config={format:'mailuo-authored-display',version:1,
  layers:[{id:'layer:people',name:'人物',visible:true},{id:'layer:books',name:'著作',visible:true},{id:'layer:empty',name:'空层',visible:true}],
  nodeDisplays:[{id:'node:newton',entityId:'person:newton',layerId:'layer:people'},
    {id:'node:principia',entityId:'work:principia',layerId:'layer:books'},
    {id:'node:letter',entityId:'work:letter',layerId:'layer:books'}],relationDisplays:[],
  transitions:[{id:'transition:authorship',upperNodeDisplayId:'node:newton',lowerNodeDisplayId:'node:principia'}]};

test('a cached camera wins when returning to an edited layer',()=>{
  assert.deepEqual(planAuthoringLayerFocus(config,'layer:books','node:newton',true),{kind:'cached-camera'});
});
test('a unique explicit correspondence provides the initial focus without inferring from proximity',()=>{
  assert.deepEqual(planAuthoringLayerFocus(config,'layer:books','node:newton',false),{kind:'node',nodeDisplayId:'node:principia'});
  assert.deepEqual(planAuthoringLayerFocus(config,'layer:people','node:principia',false),{kind:'node',nodeDisplayId:'node:newton'});
  assert.deepEqual(planAuthoringLayerFocus(config,'layer:empty','node:newton',false),{kind:'origin',reason:'no-linked-display'});
});
test('an unambiguous second display of the same object is usable while several candidates remain explicit',()=>{
  const modified=structuredClone(config);
  modified.transitions=[];
  modified.nodeDisplays.push({id:'node:newton:books',entityId:'person:newton',layerId:'layer:books'});
  assert.deepEqual(planAuthoringLayerFocus(modified,'layer:books','node:newton',false),{kind:'node',nodeDisplayId:'node:newton:books'});
  modified.nodeDisplays.push({id:'node:newton:books:2',entityId:'person:newton',layerId:'layer:books'});
  assert.deepEqual(planAuthoringLayerFocus(modified,'layer:books','node:newton',false),{kind:'origin',reason:'ambiguous-linked-displays'});
});
test('a missing source or a layer with no correspondence starts at the origin without altering the view',()=>{
  const before=structuredClone(config);
  assert.deepEqual(planAuthoringLayerFocus(config,'layer:books',undefined,false),{kind:'origin',reason:'no-linked-display'});
  assert.throws(()=>planAuthoringLayerFocus(config,'layer:missing','node:newton',false),/unknown layer/i);
  assert.deepEqual(config,before);
});
