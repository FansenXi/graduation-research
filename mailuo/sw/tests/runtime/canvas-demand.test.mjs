import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles}=await build({stdin:{
  contents:"export {CameraRig} from './interaction/CameraRig.ts';export {OverlayPasses} from './runtime.ts';",
  resolveDir:fileURLToPath(new URL('../../apps/web-react/src/spatial/',import.meta.url)),
},platform:'node',format:'esm',bundle:true,write:false,logLevel:'silent'});
const {CameraRig,OverlayPasses}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

function scene(reducedMotion=false){
  let requested=false;
  const rig=new CameraRig({dom:{},width:960,height:720,fov:40,near:.1,far:600,
    reducedMotion,motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,dampingMs:90,panSpeed:1,focusMs:460,semanticOverviewScale:.52},
    requestFrame:()=>{requested=true;}});
  function run(){
    let frames=0;
    while(requested){
      requested=false;
      rig.update(.016);
      assert.ok(++frames<200,'the editor must sleep once the move finishes');
    }
    assert.equal(rig.isMoving(),false,'no damped or cinematic motion may be abandoned');
    return frames;
  }
  return {rig,run};
}

test('sleeping canvas wakes for camera changes and draws through the final settled frame',()=>{
  const {rig,run}=scene();
  const original=rig.snapshot();
  assert.equal(run(),0);
  rig.panBy(82,20);
  assert.equal(rig.isAnimating(),false,'panning is damped input, not a cinematic move');
  assert.ok(run()>1);
  assert.notDeepEqual(rig.snapshot().target,original.target);
  rig.zoomAt(.75);
  assert.ok(run()>1);
  assert.equal(rig.snapshot().distance,45);
  rig.orbitBy(8,-20);
  assert.ok(run()>1);
  assert.notEqual(rig.snapshot().pitch,original.pitch);
  rig.focusNode([1,2,3],{duration:460});
  assert.ok(run()>1);
  assert.deepEqual(rig.snapshot().target,[1,2,3]);
  rig.restore(original,0);
  assert.equal(run(),1);
  assert.deepEqual(rig.snapshot(),original);
  rig.resize(800,600);
  assert.equal(run(),1);
  rig.revealOutside([5000,0,0]);
  assert.ok(run()>1);
  assert.equal(run(),0);
});

test('reduced motion presents immediate changes without a second frame',()=>{
  const {rig,run}=scene(true);
  rig.zoomAt(.8);
  rig.panBy(16,-2);
  assert.equal(run(),1);
  assert.equal(rig.snapshot().distance,48);
  rig.focusNode([0,5,20],{duration:500});
  assert.equal(run(),1);
  assert.deepEqual(rig.snapshot().target,[0,5,20]);
});

test('overlay priorities are stable across subscriptions and cleanup',()=>{
  const passes=new OverlayPasses(),calls=[];
  const capture=name=>(at,continuous)=>calls.push([name,at,continuous]);
  passes.register('hud',capture('hud'));
  const remove=passes.register('badges',capture('badges'));
  const stale=passes.register('roles',capture('previous'));
  passes.register('roles',capture('roles'));
  passes.register('titles',capture('titles'));
  stale();
  passes.render(8,false);
  remove();
  passes.render(16,true);
  assert.deepEqual(calls,[['titles',8,false],['badges',8,false],['roles',8,false],['hud',8,false],['titles',16,true],['roles',16,true],['hud',16,true]]);
});
