// Count resources separately from the uninstrumented response benchmark.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {run as addTopics} from './topicresponse.mjs';

function instrument(){
  if(window.__topicResources)return;
  const stats=window.__topicResources={programs:0,buffers:0,emptyOverlayReads:0};
  // This graph has topic links but no relationship captions or semantic hubs.
  for(const key of ['clientWidth','clientHeight']){
    const descriptor=Object.getOwnPropertyDescriptor(Element.prototype,key);
    Object.defineProperty(Element.prototype,key,{...descriptor,get(){
      if(this.matches('[data-authored-edge-labels],.semantic-badges')&&!this.firstElementChild)stats.emptyOverlayReads++;
      return descriptor.get.call(this);
    }});
  }
  const gl=WebGL2RenderingContext.prototype;
  for(const [method,key] of [['createProgram','programs'],['createBuffer','buffers']]){
    const create=gl[method];
    gl[method]=function(...args){stats[key]++;return create.apply(this,args);};
  }
}

export async function run(ctx){
  const {page,dir}=ctx;
  await page.addInitScript(instrument);
  await page.evaluate(instrument);
  const counts=[];
  await addTopics({...ctx,step:async(label,action)=>ctx.step(label,async()=>{
    await action();
    counts.push(await page.evaluate(()=>({...window.__topicResources})));
    await writeFile(join(dir,'resources.json'),JSON.stringify(counts,null,2));
  })});
  // The first link may compile a line program. Subsequent changes use the
  // same materials, even when the subject or the viewport changes.
  const first=counts[1],last=counts.at(-2);
  if(process.env.MAILUO_REQUIRE_LAZY_OVERLAY==='1')assert.equal(last.emptyOverlayReads,0);
  assert.ok(first.programs>0&&first.buffers>0);
  assert.equal(last.programs,first.programs);
  assert.ok(last.buffers-first.buffers<counts.length-3,'expected storage reuse between topic insertions');
}
