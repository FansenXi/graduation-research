// From sw: node tests/browser/measure-reading-density.mjs > density.json
// A geometry probe, not a usability pass. Reuse the 10 CSS px warning level from
// pyramid-spacing.test.mjs. It is not a claim about a sufficient touch target.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({stdin:{resolveDir:process.cwd(),contents:`
  export {CameraRig} from './apps/web-react/src/spatial/interaction/CameraRig.ts';
  export {readingStop,pyramidLayout} from './apps/web-react/src/spatial/pyramid.ts';
  export {overheadLayout} from './apps/web-react/src/spatial/overhead.ts';
`},bundle:true,platform:'node',write:false,format:'esm'});
const {CameraRig,readingStop,pyramidLayout,overheadLayout}=await import(
  'data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

function measure(width,depth,perLayer,shape,mode){
  const layers=Array.from({length:depth},(_,i)=>({id:'layer-'+i}));
  const columns=shape==='grid'?Math.ceil(Math.sqrt(perLayer)):perLayer;
  const nodes=layers.flatMap(({id})=>Array.from({length:perLayer},(_,i)=>({
    kind:'record',renderId:id+'-'+i,layerId:id,
    position:shape==='coincident'?[0,0,0]:[i%columns,-Math.floor(i/columns),0]})));
  const input=structuredClone(nodes);
  const viewport={width,height:602,canvasHeight:690};
  const rig=new CameraRig({dom:{},width,height:viewport.canvasHeight,fov:40,near:.1,far:600,
    motion:{pitchInitial:.14,pitchMax:.5,yawLimit:.55,semanticOverviewScale:.52,panSpeed:1},reducedMotion:true});
  rig.setViewOffset({x:0,y:0,width,height:viewport.height},{width,height:viewport.canvasHeight});
  rig.enterReadingView();
  const project=mode==='overhead'?overheadLayout:pyramidLayout;
  const {positions,planes}=project(nodes,layers,viewport,40);
  assert.deepEqual(input,nodes);
  assert.equal(positions.size,nodes.length);
  assert.equal(planes.length,depth);
  const levels=layers.map(({id})=>{
    rig.restore({...rig.snapshot(),...readingStop(planes,id)},0);
    const points=nodes.filter(n=>n.layerId===id).map(n=>rig.projectToScreen(positions.get(n.renderId)));
    let minimum=Infinity,closePairs=0;
    const crowded=new Set();
    for(const [i,a] of points.entries()){
      assert.ok(Number.isFinite(a.x)&&Number.isFinite(a.y));
      for(let j=i+1;j<points.length;j++){
        const b=points[j],gap=Math.hypot(a.x-b.x,a.y-b.y);
        minimum=Math.min(minimum,gap);
        if(gap<10-1e-6){crowded.add(i);crowded.add(j);closePairs++;}
      }
    }
    return {id,minimumPx:+minimum.toFixed(3),closePairs,crowdedNodes:crowded.size,
      outside:points.filter(p=>!p.visible||p.x<0||p.x>width||p.y<0||p.y>viewport.canvasHeight).length};
  });
  rig.dispose();
  return {width,depth,perLayer,shape,mode,levels};
}

const cases=[];
for(const width of [564,1124])for(const depth of [2,4,8])for(const count of [8,24,64])
  for(const shape of ['grid','row','coincident'])for(const mode of ['pyramid','overhead'])
    cases.push(measure(width,depth,count,shape,mode));
console.log(JSON.stringify({canvasHeight:690,unobstructedHeight:602,gapPx:10,cases},null,2));
