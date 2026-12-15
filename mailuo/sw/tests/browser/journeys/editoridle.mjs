import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {join} from 'node:path';
export async function run(ctx) {
 const {page,openProject,step,dir}=ctx;
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Performance.enable');
 await openProject('newton');
 const selector='.spatial-canvas-host';
 const container=page.locator(selector);
 const canvas=container.locator('canvas');
 await page.evaluate(selector=>{
 const host=document.querySelector(selector);
 const target=host.querySelector('canvas');
 const gl=target.getContext('webgl2')||target.getContext('webgl');
 let painted=false;
 let result;
 window.beginMeasure=()=>result={raf:0,paint:0,draws:0,mutations:0};
 const observer=new MutationObserver(records=>{if(result) result.mutations+=records.length});
 observer.observe(host,{attributes:true,subtree:true,childList:true});
 for(const key of ['drawArrays','drawElements','drawElementsInstanced','drawArraysInstanced']){
 const fn=gl[key]; if(!fn)continue;
 gl[key]=function(...args){if(result){result.draws++;painted=true;}return fn.apply(this,args)};
 }
 const frame=()=>{if(result){result.raf++;if(painted)result.paint++}painted=false;requestAnimationFrame(frame)};
 requestAnimationFrame(frame);
 window.endMeasure=()=>{const r=result;result=undefined;return r};
 },selector);
 const metrics=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(({name,value})=>[name,value]));
 const report=[];
 const measure=async(name,fn)=>{
 const before=await metrics();await page.evaluate(()=>window.beginMeasure());
 await fn();
 const outcome=await page.evaluate(()=>window.endMeasure());
 const after=await metrics();
 for(const metric of ['Timestamp','TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration'])outcome[metric]=Math.round(1000*(after[metric]-before[metric]));
 report.push({name,...outcome});console.log(JSON.stringify(report.at(-1)));await writeFile(join(dir,'probe.json'),JSON.stringify(report,null,2));
 };
 const labels=()=>container.locator('.spatial-label[data-visible=true]').evaluateAll(labels=>labels.map(el=>[el.textContent,el.getBoundingClientRect().left,el.getBoundingClientRect().top]));
 const idle=name=>measure(name,()=>page.waitForTimeout(2000));
 await page.waitForTimeout(2600);
 await step('牛顿静止',()=>idle('idle'));
 const rect=await canvas.boundingBox();
 const {x,y,width,height}=rect;
 const pointer=[x+.25*width,y+.35*height];
 const initial=await labels();assert.ok(initial.length>1);
 await step('平移视角',async()=>{
 await page.mouse.move(...pointer);await page.mouse.down();
 await measure('pan',async()=>{await page.mouse.move(pointer[0]+75,pointer[1]+25,{steps:20});await page.mouse.up();await page.waitForTimeout(1100)});
 assert.notDeepEqual(await labels(),initial);});
 const panned=await labels();
 await step('滚轮放大',async()=>{
 await measure('wheel',async()=>{await page.mouse.wheel(0,-245);await page.waitForTimeout(1400)});
 assert.notDeepEqual(await labels(),panned);
 });
 await page.waitForTimeout(1200);
 await step('等待停止',()=>idle('after-camera'));
 const visible=container.locator('.spatial-label[data-visible=true]').first();
 const pos=await visible.boundingBox();
 await step('双击聚焦',async()=>{await measure('dblclick',async()=>{await page.mouse.dblclick(pos.x+pos.width/2,pos.y+pos.height/2);await page.waitForTimeout(1200)});assert.ok((await labels()).length);});
 await page.waitForTimeout(1200);await step('选中后静止',()=>idle('after-focus'));
}
