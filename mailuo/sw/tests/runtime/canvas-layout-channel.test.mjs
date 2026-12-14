import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {receiveMessageOnPort} from 'node:worker_threads';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {planAuthoredSpatial} from '../../dist/spatial-engine/src/index.js';
import {solveAuthoredLayout} from '../../dist/spatial-engine/src/authored-layout-task.js';
import {setAuthoredLayerDepth} from '../../dist/view-engine/src/index.js';

const code=await build({entryPoints:['apps/web-react/src/canvas-layout-channel.ts'],bundle:true,format:'esm',write:false});
const {CanvasLayoutChannel,canvasLayoutTask}=await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].contents).toString('base64'));

function fake(){
  const sent=[];
  const worker={postMessage(_,[port]){this.port=port;},terminate(){this.closed=true;}};
  const channel=new CanvasLayoutChannel(()=>worker);
  const read=()=>{
    for(let data;(data=receiveMessageOnPort(worker.port));)sent.push(data.message);
    return sent;
  };
  const complete=(idx,value)=>worker.port.postMessage({id:read()[idx].id,layout:value});
  return {channel,read,worker,complete};
}

test('one running layout, one latest input, no construction for replaced requests and no old replies',async()=>{
  const {channel,read,complete}=fake();
  const first=channel.run('first',()=>({name:'first'}));
  const unused=channel.run('old',()=>assert.fail('an obsolete input was cloned'));
  const newest=channel.run('latest',()=>({name:'latest'}));
  assert.equal(await unused,undefined);
  assert.equal(channel.run('latest',()=>assert.fail('sent twice')),newest);
  assert.deepEqual(read().map(item=>item.task.name),['first']);
  complete(0,'first geometry');
  assert.equal(await first,'first geometry');
  assert.deepEqual(read().map(item=>item.task.name),['first','latest']);
  complete(0,'stale duplicate');
  complete(1,'latest geometry');
  assert.equal(await newest,'latest geometry');
  channel.close();
});

test('a return to the active geometry cancels queued work and scope disposal releases both slots',async()=>{
  const {channel,read,worker,complete}=fake();
  const first=channel.run('same',()=>({})),unused=channel.run('different',()=>assert.fail());
  assert.equal(first,channel.run('same',()=>assert.fail()));
  assert.equal(await unused,undefined);
  const waiting=channel.run('tomorrow',()=>assert.fail());
  channel.close();channel.close();
  assert.ok(worker.closed);
  assert.deepEqual(await Promise.all([first,waiting]),[undefined,undefined]);
  complete(0,'arrived after unmount');
  assert.equal(read().length,1);
  assert.equal(await channel.run('after',()=>assert.fail()),undefined);
});

test('a real solve failure leaves the channel usable; a transport failure falls back without hanging',async()=>{
  const {channel,read,worker,complete}=fake();
  const result=channel.run('broken',()=>({})),good=channel.run('other',()=>({}));
  worker.port.postMessage({id:read()[0].id,error:'invalid position'});
  await assert.rejects(result,/invalid position/);
  complete(1,'ok');assert.equal(await good,'ok');
  const a=channel.run('lost',()=>({})),b=channel.run('newest',()=>({}));
  worker.onerror({preventDefault(){}});
  assert.deepEqual(await Promise.all([a,b]),[undefined,undefined]);
  assert.equal(worker.closed,true);
  const unsupported=new CanvasLayoutChannel(()=>{throw Error('no workers');});
  assert.equal(await unsupported.run('x',()=>({})),undefined);
  const clone=fake();
  assert.equal(await clone.channel.run('not transferable',()=>({callback:()=>{}})),undefined);
  assert.equal(clone.worker.closed,true);
});

test('transferred geometry matches the full local layout with hidden displays, hubs, custom depths and measured labels',async()=>{
  const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  const view=structuredClone(input.views[0]),snapshot=importPack(input).editor.snapshot;
  view.authoredDisplay=setAuthoredLayerDepth(view.authoredDisplay,{type:'layer.depth.set',id:view.authoredDisplay.layers[1].id,depth:-14.3});
  const config=view.authoredDisplay;
  config.layers[1].visible=false;config.layers[0].mailuoLayoutMode='auto';
  config.layers[1].privateExtension='large value';
  for(const n of config.nodeDisplays)if(n.position)n.position.opaque='preserve';
  let labels;
  const plan=planAuthoredSpatial({view,snapshot,schema:input.schema,measureLabels:raw=>{
    for(const item of [...raw.nodes.values(),...raw.edges.values()]){item.text='not for layout';item.width*=1.23;}
    return labels=raw;
  }});
  const task=structuredClone(canvasLayoutTask({plan,labels}));
  assert.deepEqual(Object.keys(task).sort(),['config','graph','labels','unitScale','viewId']);
  assert.equal(task.config.layers[1].privateExtension,undefined);
  assert.equal(task.config.layers[1].mailuoLayerDepth.depth,-14.3);
  assert.equal(task.config.nodeDisplays[0].position.opaque,undefined);
  for(const box of [...task.labels.nodes.values(),...task.labels.edges.values()])assert.equal(box.text,undefined);
  const expected=await plan.layout(),actual=await solveAuthoredLayout(task);
  assert.deepEqual(actual,expected);
  assert.ok(actual.hubMembers.size>0);
  assert.equal(plan.base.config.nodeDisplays[0].position.opaque,'preserve');
});
