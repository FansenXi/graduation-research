import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {build} from 'esbuild';

const result=await build({stdin:{contents:`
  export {isEditTopicContext,editTopicOpacity,editTopicLabelWeight} from './apps/web-react/src/spatial/topic-readability.ts';
  export {TopicCurves} from './apps/web-react/src/spatial/scene/topic-curves.ts';
  export {visualTokens} from './apps/web-react/src/spatial/visual-tokens.ts';`,resolveDir:process.cwd()},
  bundle:true,platform:'node',format:'esm',write:false});
const {isEditTopicContext,editTopicOpacity,editTopicLabelWeight,TopicCurves,visualTokens}=
  await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

const edit={layerId:'current',subjectRenderId:'selected'};
const topic={layerId:'current',topic:{parentRenderId:'parent'}};
const rgb=hex=>hex.match(/[\da-f]{2}/gi).map(x=>parseInt(x,16)/255);
const blend=(fg,bg,alpha)=>fg.map((channel,i)=>channel*alpha+bg[i]*(1-alpha));
const luminance=channels=>channels.map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
  .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
const contrast=(a,b)=>{const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (hi+.05)/(lo+.05);};

test('same-layer topic titles and branches remain legible while the selected branch stands out',async()=>{
  assert.ok(isEditTopicContext(topic,'context',undefined,edit));
  const css=await readFile('apps/web-react/src/style.css','utf8');
  const foreground=rgb(css.match(/--ml-text:\s*(#[\da-f]{6})/i)[1]);
  const background=rgb(visualTokens.color.background);
  // CSS applies .95 to the computed weight and paints on the canvas background.
  const textContrast=contrast(blend(foreground,background,editTopicLabelWeight(1,1)*.95),background);
  assert.ok(textContrast>=4.5&&textContrast<7,`topic text contrast: ${textContrast}`);

  const frames=new Map([
    ['parent',{position:[0,0,0],opacity:.91}],
    ['peer',{position:[2,1,0],opacity:editTopicOpacity(1,1)}],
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

test('the adjustment respects reading mode, other layers, ordinary nodes and fades',()=>{
  assert.equal(isEditTopicContext(topic,'context',edit,edit),false);
  assert.equal(isEditTopicContext({...topic,layerId:'far'},'context',undefined,edit),false);
  assert.equal(isEditTopicContext({layerId:'current'},'context',undefined,edit),false);
  assert.equal(isEditTopicContext(topic,'subject',undefined,edit),false);
  assert.equal(isEditTopicContext(topic,'context',undefined,undefined),false);
  assert.equal(editTopicOpacity(0,1),0);
  assert.ok(editTopicOpacity(1,.3)<editTopicOpacity(1,1));
  assert.equal(editTopicLabelWeight(0,1),0);
  assert.ok(editTopicLabelWeight(1,.3)<editTopicLabelWeight(1,1));
});
