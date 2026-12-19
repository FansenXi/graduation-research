import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const bundle=await build({bundle:true,platform:'browser',write:false,format:'iife',define:{
 'process.env.NODE_ENV':'"production"','import.meta.url':'"https://example.invalid/useAuthoredCanvas.js"'},
 plugins:[{name:'observe-composition',setup(api){
  api.onLoad({filter:/spatial-engine[\\/]src[\\/]authored-spatial\.ts$/},async({path})=>{
   const source=await readFile(path,'utf8');
   const declaration=/function composeFrame\([^)]*\)\s*:\s*Scene\s*\{/g;
   assert.equal(source.match(declaration)?.length,1);
   return {loader:'ts',contents:source.replace(declaration,'$&globalThis.compositions++;')};
  });
  api.onLoad({filter:/spatial-engine[\\/]src[\\/]authored-layout-task\.ts$/},async({path})=>{
   const source=await readFile(path,'utf8');
   const layout=/const layoutNow=\(\)=>\{/g;
   assert.equal(source.match(layout)?.length,1);
   return {loader:'ts',contents:source.replace(layout,'$&globalThis.placements++;')};
  });
 }}],
 stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {useVersionedAuthoredCanvas} from './apps/web-react/src/useAuthoredCanvas.ts';
  import {planEditDisplayFocus} from './apps/web-react/src/edit-display-focus.ts';
  let current,prior;
  window.samples=[];window.compositions=0;window.placements=0;
  function App(){
   const {selectedHiddenLayers,editNodeDisplayIdsByLayer}=planEditDisplayFocus(
     current.workspace.view.authoredDisplay,current.selected?[{recordId:current.selected,nodeDisplayId:current.display}]:[]);
   const {scene,error,prepareAutomatic,readingOrderOnly}=useVersionedAuthoredCanvas(current.scope,current.workspace,current.revision,current.data,current.selected,
     undefined,selectedHiddenLayers,current.filter??editNodeDisplayIdsByLayer,undefined,new Set(),current.focus);
   React.useLayoutEffect(()=>{
    window.prepareAutomatic=prepareAutomatic;
    window.samples.push({ready:!!scene,error,readingOrderOnly,count:scene?.graph.nodes.filter(x=>x.kind==='record').length,
     selected:scene?.projection.nodes.filter(x=>x.state==='selected').map(x=>x.nodeDisplayId),
     graphShared:!!scene&&!!prior&&scene.graph===prior.graph,positionsShared:!!scene&&!!prior&&scene.positions===prior.positions,
     compositions:window.compositions,placements:window.placements,x:scene?.nodePositions.get('node:a:letters')?.x});
    prior=scene;
   });
   return null;
  }
  const root=createRoot(document.getElementById('app'));
  const render=()=>flushSync(()=>root.render(<App/>));
  window.setFocus=focus=>{current={...current,focus};render();};
  window.init=(fixture,focus=false)=>{
   const data=structuredClone(fixture),editor={},byId=items=>new Map(items.map(x=>[x.id,x]));
   current={scope:'one',revision:1,focus,selected:focus?'person:a':'',display:'node:a:letters',
     workspace:{editor,view:data.views[0],exchangeState:{raw:{formatVersion:'0.5.3'}}},
     data:{editor,snapshot:{records:byId(data.records),relations:byId(data.relations),sources:byId(data.sources)},definitions:data.schema}};
   render();
  };
  window.choose=(id,display)=>{current={...current,selected:id,display};render();};
  window.filter=(ids)=>{current={...current,filter:ids?new Map([['layer:letters',new Set(ids)]]):undefined};render();};
  window.changeView=()=>{
   const view=structuredClone(current.workspace.view);view.authoredDisplay.layers[1].visible=false;
   current={...current,revision:current.revision+1,workspace:{...current.workspace,view}};render();
  };
  window.moveDisplay=()=>{
   const view=structuredClone(current.workspace.view);
   view.authoredDisplay.nodeDisplays[0].position.x+=37;
   current={...current,revision:current.revision+1,workspace:{...current.workspace,view}};render();
  };
  window.changeScope=()=>{current={...current,scope:'two'};render();};
 `},
});

test('automatic layout can start without idle frames and ignores a superseded canvas',async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(6000);
  await page.setContent('<div id="app"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  const result=await page.evaluate(async data=>{
   const pending=new Map(),jobs=window.layoutJobs=[];
   let next=0;
   window.requestIdleCallback=(callback,options)=>{
    pending.set(++next,{callback,timeout:options?.timeout});return next;
   };
   window.cancelIdleCallback=id=>pending.delete(id);
   window.Worker=class{
    postMessage(_,[port]){this.port=port;port.onmessage=({data})=>jobs.push(data.task.config);}
    terminate(){this.port.close();}
   };
   window.init(data);
   const discard=window.prepareAutomatic('layer:letters');
   discard();
   const cancelled=pending.size===0;
   window.prepareAutomatic('layer:letters');
   const starved=()=>{
    const {callback,timeout}=pending.get(next);
    pending.delete(next);
    if(timeout>0&&timeout<=50)callback({didTimeout:true,timeRemaining:()=>0});
    return timeout;
   };
   window.moveDisplay();
   starved();
   window.prepareAutomatic('layer:people');
   const timeout=starved();
   return {cancelled,timeout};
  },fixture);
  assert.equal(result.cancelled,true);
  assert.ok(result.timeout>0&&result.timeout<=50,'a busy page needs a bounded wait for the layout worker');
  await page.waitForFunction(()=>window.layoutJobs.length);
  const jobs=await page.evaluate(()=>window.layoutJobs);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].nodeDisplays.find(node=>node.id==='node:a:letters').position.x,47);
  assert.ok(jobs[0].nodeDisplays.filter(node=>node.layerId==='layer:people').every(node=>!node.position));
 }finally{await browser.close();}
});

test('React selection reuses only the current projection and visibility or scope changes recompute it',async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(6000);
  await page.setContent('<div id="app"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(data=>window.init(data),fixture);
  await page.waitForFunction(()=>window.samples.at(-1)?.ready);
  const last=()=>page.evaluate(()=>window.samples.at(-1));
  let sample=await last(),count=sample.compositions;
  assert.equal(sample.count,4);assert.deepEqual(sample.selected,[]);
  await page.evaluate(()=>window.choose('person:a','node:a:letters'));sample=await last();
  assert.equal(sample.compositions,count);assert.equal(sample.graphShared,true);assert.equal(sample.positionsShared,true);
  assert.deepEqual(sample.selected.sort(),['node:a:letters','node:a:people']);
  await page.evaluate(()=>window.choose('person:b'));sample=await last();
  assert.equal(sample.compositions,count);assert.deepEqual(sample.selected.sort(),['node:b:letters','node:b:people']);
  await page.evaluate(()=>window.choose(''));sample=await last();
  assert.equal(sample.compositions,count);assert.deepEqual(sample.selected,[]);
  await page.evaluate(()=>window.filter(['node:a:letters']));sample=await last();
  assert.equal(sample.compositions,++count);assert.equal(sample.count,3);assert.equal(sample.graphShared,false);
  await page.evaluate(()=>window.choose('person:a'));sample=await last();
  assert.equal(sample.compositions,count);assert.deepEqual(sample.selected.sort(),['node:a:letters','node:a:people']);
  await page.evaluate(()=>window.filter(null));sample=await last();assert.equal(sample.compositions,++count);assert.equal(sample.count,4);
  await page.evaluate(()=>window.changeView());sample=await last();
  assert.equal(sample.ready,true);assert.equal(sample.count,2);assert.equal(sample.graphShared,false);assert.equal(sample.compositions,++count);
  await page.evaluate(()=>window.choose('person:a','node:a:people'));sample=await last();
  assert.equal(sample.count,3);assert.equal(sample.compositions,++count);
  assert.deepEqual(sample.selected.sort(),['node:a:letters','node:a:people']);
  await page.evaluate(()=>window.choose('person:a','node:a:letters'));sample=await last();
  assert.equal(sample.count,2);assert.equal(sample.compositions,++count);
  assert.deepEqual(sample.selected,['node:a:letters']);
  await page.evaluate(()=>window.filter([]));sample=await last();
  assert.equal(sample.count,0);assert.equal(sample.compositions,++count,'a layer with no allowed displays is still a filter');
  await page.evaluate(()=>window.filter(null));sample=await last();
  assert.equal(sample.count,2);assert.equal(sample.compositions,++count);
  assert.equal(sample.placements,1,'visibility alone changed the layout');
  const x=sample.x;
  await page.evaluate(()=>window.moveDisplay());sample=await last();
  assert.equal(sample.ready,true);assert.equal(sample.compositions,++count);
  assert.equal(sample.placements,2);assert.equal(sample.x,x+37);
  await page.evaluate(()=>window.changeScope());await page.waitForFunction(()=>window.samples.at(-1)?.ready);
  sample=await last();assert.equal(sample.count,2);assert.equal(sample.graphShared,false);assert.equal(sample.compositions,++count);
  assert.equal(sample.placements,3,'a different scope inherited the previous layout');
  assert.ok((await page.evaluate(()=>window.samples)).every(s=>!s.error));
 }finally{await browser.close();}
});

test('a focused order cannot become an automatic edit layout or replace a topic tree',async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
 try{
  const page=await browser.newPage();
  await page.setContent('<div id="app"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  const data=structuredClone(fixture),config=data.views[0].authoredDisplay;
  config.relationDisplays=[];
  config.layers[0].mailuoLayoutMode='auto';
  const focus=async input=>page.evaluate(input=>{
   window.Worker=undefined;window.init(input,true);
   return window.samples.at(-1);
  },input);
  const last=async()=>{
   await page.waitForFunction(()=>window.samples.at(-1).ready||window.samples.at(-1).error);
   return page.evaluate(()=>window.samples.at(-1));
  };
  // In automatic mode even stale stored coordinates are not edit positions.
  const initial=await focus(data);
  assert.ok(initial.ready&&initial.readingOrderOnly);assert.equal(initial.x,undefined);
  await page.evaluate(()=>window.setFocus(false));
  const full=await last();
  assert.ok(!full.error&&!full.readingOrderOnly&&Number.isFinite(full.x));
  assert.notEqual(full.x,config.nodeDisplays[0].position.x);
  await page.evaluate(()=>window.setFocus(true));
  const again=await last();
  assert.ok(again.readingOrderOnly);assert.equal(again.x,undefined);
  await page.evaluate(()=>window.setFocus(false));
  assert.equal((await last()).x,full.x);
  config.nodeDisplays[1].mailuoParentDisplayId=config.nodeDisplays[0].id;
  const tree=await focus(data);
  assert.equal(tree.readingOrderOnly,false);
  const placed=await last();
  assert.ok(!placed.error&&!placed.readingOrderOnly&&Number.isFinite(placed.x));
 }finally{await browser.close();}
});
