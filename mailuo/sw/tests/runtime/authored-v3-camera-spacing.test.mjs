import test from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera,Vector3} from 'three';
import {createAuthoredLayerWithDepth} from '../../dist/view-engine/src/index.js';

test('the proposed 5.5 world-unit spacing is visible for an off-axis point with the app camera scale',()=>{
  const empty={format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[]};
  const one=createAuthoredLayerWithDepth(empty,{id:'first',name:'第一层',visible:true});
  const two=createAuthoredLayerWithDepth(one,{id:'second',name:'第二层',visible:true});
  assert.deepEqual(two.layers.map(layer=>layer.mailuoLayerDepth.depth),[0,-5.5]);
  const camera=new PerspectiveCamera(40,1920/1080,0.1,600);
  camera.position.set(0,0,30);camera.lookAt(0,0,0);camera.updateMatrixWorld();camera.updateProjectionMatrix();
  const a=new Vector3(10,0,0).project(camera),b=new Vector3(10,0,-5.5).project(camera);
  assert.ok(Math.abs(a.x)<1&&Math.abs(b.x)<1&&Math.abs(a.z)<1&&Math.abs(b.z)<1);
  const pixelSeparation=Math.abs(a.x-b.x)*1920/2;
  const analytic=1080/(2*Math.tan(20*Math.PI/180))*10*(1/30-1/35.5);
  assert.ok(Math.abs(pixelSeparation-analytic)<1e-9,`separation: ${pixelSeparation}`);
  assert.ok(pixelSeparation>76&&pixelSeparation<77);
  const centerA=new Vector3(0,0,0).project(camera),centerB=new Vector3(0,0,-5.5).project(camera);
  assert.equal(centerA.x,centerB.x);assert.equal(centerA.y,centerB.y);
});
