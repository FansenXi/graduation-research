import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {build} from 'esbuild';

const result=await build({stdin:{contents:`
  export {contextTitleWeight,markerOpacity,isEditingPeer,editingPeerOpacity,editingPeerLabelWeight} from './apps/web-react/src/spatial/topic-readability.ts';
  export {PerspectiveCamera,Vector3} from 'three';
  export {TopicCurves,projectTopicCurve} from './apps/web-react/src/spatial/scene/topic-curves.ts';
  export {visualTokens} from './apps/web-react/src/spatial/visual-tokens.ts';`,resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',write:false});
const {contextTitleWeight,markerOpacity,isEditingPeer,editingPeerOpacity,editingPeerLabelWeight,TopicCurves,projectTopicCurve,PerspectiveCamera,Vector3,visualTokens}=
  await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

const edit={layerId:'current',subjectRenderId:'selected'};
const topic={kind:'record',layerId:'current',topic:{parentRenderId:'parent'}};
const rgb=hex=>hex.match(/[\da-f]{2}/gi).map(x=>parseInt(x,16)/255);
const blend=(fg,bg,alpha)=>fg.map((channel,i)=>channel*alpha+bg[i]*(1-alpha));
const luminance=channels=>channels.map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
  .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>{const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (hi+.05)/(lo+.05);};

test('same-layer topic titles and branches remain legible while the selected branch stands out',async()=>{
  assert.ok(isEditingPeer(topic,'context',undefined,edit));
  const css=await readFile('apps/web-react/src/style.css','utf8');
  const foreground=rgb(css.match(/--ml-text:\s*(#[\da-f]{6})/i)[1]);
  const background=rgb(visualTokens.color.background);
  // CSS applies .95 to the computed weight and paints on the canvas background.
  const textContrast=contrast(blend(foreground,background,editingPeerLabelWeight(1,1)*.95),background);
  assert.ok(textContrast>=7&&textContrast<11,`topic text contrast: ${textContrast}`);

  const frames=new Map([
    ['parent',{position:[0,0,0],opacity:.91}],
    ['peer',{position:[2,1,0],opacity:editingPeerOpacity(1,1)}],
    ['selected',{position:[2,-1,0],opacity:1,attention:'subject'}],
  ]);
  const curves=new TopicCurves();
  curves.update([{parent:'parent',child:'peer'},{parent:'parent',child:'selected'}],frames,new Set(['selected']));
  const colors=curves.geometry.attributes.color.array;
  const peerAlpha=colors[3],selectedAlpha=colors[32*4+3];
  const lineContrast=contrast(blend(rgb(visualTokens.color.terrace.line),background,peerAlpha),background);
  assert.ok(lineContrast>=3&&lineContrast<5,`topic branch contrast: ${lineContrast}`);
  assert.ok(selectedAlpha>peerAlpha);
  curves.geometry.dispose();
});

test('both flat records and topics stay legible without changing other layers, hubs, reading mode or fades',()=>{
  assert.equal(isEditingPeer(topic,'context',edit,edit),false);
  assert.equal(isEditingPeer({...topic,layerId:'far'},'context',undefined,edit),false);
  assert.equal(isEditingPeer({kind:'record',layerId:'current'},'context',undefined,edit),true);
  assert.equal(isEditingPeer({kind:'aggregate',layerId:'current'},'context',undefined,edit),false);
  assert.equal(isEditingPeer(topic,'subject',undefined,edit),false);
  assert.equal(isEditingPeer(topic,'context',undefined,undefined),false);
  assert.equal(markerOpacity(true,{opacity:.7,editingPeer:true},false),.7);
  assert.equal(markerOpacity(true,{opacity:.7,relationEndpoint:true},false),.7);
  assert.equal(markerOpacity(true,{opacity:.7},false),.7*.48);
  assert.equal(markerOpacity(true,{opacity:.7},true),1);
  assert.equal(editingPeerOpacity(0,1),0);
  assert.ok(editingPeerOpacity(1,.3)<editingPeerOpacity(1,1));
  assert.equal(editingPeerLabelWeight(0,1),0);
  assert.ok(editingPeerLabelWeight(1,.3)<editingPeerLabelWeight(1,1));
});

test('topic title and caption obstacles follow the rendered 3D curve under perspective',()=>{
  const curve=new TopicCurves(),camera=new PerspectiveCamera(48,1.5,.1,200);
  camera.position.set(12,42,50);camera.lookAt(0,0,0);camera.updateMatrixWorld();
  const a=[-14.56789,1.2,3],b=[18.34567,7,8];
  const frames=new Map([['a',{position:a,opacity:1}],['b',{position:b,opacity:1}]]);
  curve.update([{parent:'a',child:'b'}],frames);
  const vertex=curve.geometry.getAttribute('position');
  let count=0;
  projectTopicCurve(a,b,camera,960,640,new Vector3(),(from,to,step)=>{
    assert.equal(step,++count);
    for(const [j,point] of [from,to].entries()){
      const sample=new Vector3().fromBufferAttribute(vertex,2*(step-1)+j).project(camera);
      assert.ok(Math.abs(point.x-480*(1+sample.x))<1e-8&&Math.abs(point.y-320*(1-sample.y))<1e-8);
    }
  });
  assert.equal(count,16);
  curve.geometry.dispose();
});

test('only raise independent text on the same editing or flat reading plane',()=>{
  const weight=(scope,layer='current',expanded=1,depth=1,w=.43)=>
    contextTitleWeight(w,expanded,depth,layer,scope?{...edit,scope}:undefined,edit);
  assert.equal(weight(),.64);
  assert.equal(weight('layer'),.64);
  assert.equal(weight('all'),.64);
  assert.equal(weight('all','other'),.43);
  assert.equal(weight(undefined,'current',1,.25,.1),.16);
  assert.equal(weight(undefined,'current',0,1,0),0);
  assert.equal(weight(undefined,'current',1,1,.80),.80);
  for(const scope of ['overhead','pyramid','space','focus'])assert.equal(weight(scope),.43);
  assert.equal(contextTitleWeight(.43,1,1,'current',undefined,undefined),.43);
});
