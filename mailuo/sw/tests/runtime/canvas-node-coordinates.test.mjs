import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {PerspectiveCamera,Vector3} from 'three';

const bundled=await build({entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/canvas-node-coordinates.ts',import.meta.url))],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {screenToLayer2D,screenToLayer3D}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const rect={left:100,top:50,width:200,height:200};
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,`${a} != ${b}`);

test('2D translation, zoom and layer offset are inverted in CSS pixels',()=>{
  const result=screenToLayer2D({client:{x:250,y:100},rect,camera:{x:25,y:35,scale:2},
    layer:{depth:6,offset:{x:10,y:-5}}});
  assert.deepEqual(result,{x:52.5,y:12.5});
  assert.equal(screenToLayer2D({client:{x:99,y:100},rect,camera:{x:0,y:0,scale:1},layer:{depth:0,offset:{x:0,y:0}}}),null);
  assert.equal(screenToLayer2D({client:{x:150,y:100},rect,camera:{x:0,y:0,scale:0},layer:{depth:0,offset:{x:0,y:0}}}),null);
  assert.equal(screenToLayer2D({client:{x:150,y:100},rect,camera:{x:0,y:0,scale:1},layer:{depth:NaN,offset:{x:0,y:0}}}),null);
});

test('perspective clicks intersect the explicitly specified world depth and honor scale and layer origin',()=>{
  const camera=new PerspectiveCamera(90,1,.1,100);
  camera.position.set(0,0,10);camera.lookAt(0,0,0);camera.updateMatrixWorld();
  const input={client:{x:250,y:100},rect,camera,layer:{depth:0,origin:{x:1,y:1},unitScale:2}};
  const first=screenToLayer3D(input);
  close(first.x,2);close(first.y,-2);
  const nearer=screenToLayer3D({...input,layer:{...input.layer,depth:5}});
  close(nearer.x,.75);close(nearer.y,-.75);
  assert.equal(screenToLayer3D({...input,layer:{...input.layer,depth:20}}),null,'a plane behind the camera has no forward hit');
  assert.equal(screenToLayer3D({...input,layer:{...input.layer,unitScale:0}}),null);
  assert.equal(screenToLayer3D({...input,client:{x:NaN,y:100}}),null);
  assert.equal(screenToLayer3D({...input,rect:{...rect,width:0}}),null);
  assert.equal(screenToLayer3D({...input,client:{x:301,y:100}}),null);
  assert.equal(screenToLayer3D({...input,layer:{...input.layer,depth:-200}}),null,'a plane beyond the far clipping plane is not visible');
  const badCamera=camera.clone();badCamera.zoom=0;
  assert.equal(screenToLayer3D({...input,camera:badCamera}),null);
  camera.lookAt(new Vector3(10,0,10));camera.updateMatrixWorld();
  assert.equal(screenToLayer3D({...input,client:{x:200,y:150}}),null,'a parallel ray has no stable intersection');
});

test('a tilted perspective camera maps a projected known world point back to layer coordinates',()=>{
  const camera=new PerspectiveCamera(52,1,.1,100);
  camera.position.set(4,3,12);camera.lookAt(0,0,0);camera.updateMatrixWorld();
  const world=new Vector3(3,-2,2),projected=world.clone().project(camera);
  const client={x:rect.left+(projected.x+1)*rect.width/2,y:rect.top+(1-projected.y)*rect.height/2};
  const result=screenToLayer3D({client,rect,camera,layer:{depth:2,origin:{x:1,y:-1},unitScale:2}});
  close(result.x,1);close(result.y,.5);
});
