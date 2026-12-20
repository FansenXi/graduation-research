import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

async function bundle(entry){
  const result=await build({entryPoints:[entry],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

test('relation label DOM and canvas measurement share one exported font token',async()=>{
  const tokens=await bundle('apps/web-react/src/spatial/visual-tokens.ts');
  assert.equal(tokens.authoredRelationLabelFont,`11px ${tokens.visualTokens.typography.family}`);
  const fonts=[];
  const context={measureText:text=>({width:text.length*7})};
  Object.defineProperty(context,'font',{get:()=>fonts.at(-1),set:value=>fonts.push(value)});
  const canvas={getContext(){assert.equal(this.lang,'ko');return context;}};
  globalThis.document={documentElement:{lang:'ko'},createElement:()=>canvas};
  try{
    const measurement=await bundle('apps/web-react/src/authored-layout-measurement.ts');
    const labels={nodes:new Map(),edges:new Map([['edge:1',{text:'师生关系',width:1,height:1}]])};
    measurement.measureAuthoredLayoutLabels(labels);
    assert.equal(fonts.at(-1),tokens.authoredRelationLabelFont);
    assert.ok(labels.edges.get('edge:1').width>1);
  }finally{delete globalThis.document;}
});
