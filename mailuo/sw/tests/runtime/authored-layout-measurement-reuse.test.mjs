import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const code=await build({entryPoints:['apps/web-react/src/authored-layout-measurement.ts'],bundle:true,platform:'node',format:'esm',write:false});
const moduleUrl='data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64');

test('equal captions use the current font metrics without leaking measurements across revisions',async()=>{
 const prior=globalThis.document,measured=[];let font='',factor=1;
 const context={get font(){return font;},set font(value){font=value;},measureText(text){measured.push({font,text});return {width:text.length*factor};}};
 globalThis.document={createElement:()=>({getContext:()=>context})};
 try{
  const {measureAuthoredLayoutLabels}=await import(moduleUrl);
  const make=()=>({nodes:new Map([['a',{text:'abc',width:12,height:10}],['b',{text:'abc',width:60,height:20}],['c',{text:'长',width:12,height:10}]]),
    edges:new Map([['a',{text:'abc',width:0,height:16}],['b',{text:'abc',width:0,height:16}],['c',{text:'长',width:0,height:16}]])});
  const first=make();measureAuthoredLayoutLabels(first);
  assert.equal(measured.length,4);assert.notEqual(measured[0].font,measured[2].font);
  assert.deepEqual([...first.nodes.values()].map(item=>[item.width,item.height]),[[12,16.25],[60,20],[12,16.25]]);
  assert.deepEqual([...first.edges.values()].map(item=>item.width),[12,12,12]);
  factor=50;const second=make();measureAuthoredLayoutLabels(second);
  assert.equal(measured.length,8,'a later font state is measured again');
  assert.deepEqual([...second.nodes.values()].map(item=>item.width),[157,157,57]);
  assert.deepEqual([...second.edges.values()].map(item=>item.width),[156,156,56]);
  assert.deepEqual([...first.nodes.values()].map(item=>item.width),[12,60,12]);
 }finally{globalThis.document=prior;}
});

test('unavailable canvas preserves the reference label measurements',async()=>{
 const prior=globalThis.document;globalThis.document={createElement(){throw Error('unavailable');}};
 try{
  const {measureAuthoredLayoutLabels}=await import(moduleUrl+'#unavailable');
  const labels={nodes:new Map([['a',{text:'abc',width:32,height:12}]]),edges:new Map()};
  const before=structuredClone(labels);
  assert.equal(measureAuthoredLayoutLabels(labels),labels);assert.deepEqual(labels,before);
 }finally{globalThis.document=prior;}
});
