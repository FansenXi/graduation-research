// Timing probe anchored to a real Enter key. One sample per confirmed topic.
// No extra navigation. New occurrences must have their own visible geometry
// and a label inside the viewport. RAF observations precede hardware paint.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

function observe(input,title){
  const form=input.closest('dialog'),confirm=form.querySelector('[type="submit"]');
  const initial=window.__spatialDebug.diagnose(),initialSerial=initial.currentFrameSerial;
  const before=new Set(initial.nodes.filter(n=>n.kind==='record').map(n=>n.renderId));
  input.addEventListener('keydown',event=>{
    if(event.key!=='Enter')return;
    const start=event.timeStamp,time=()=>+(performance.now()-start).toFixed(2);
    const sample=window.__topicResponse={title,initialSerial,dispatchMs:time(),pendingFrameMs:null,
      responseMs:null,dialogClosedMs:null,publishedMs:null,geometryMs:null,focusMs:null,visibleMs:null,readyMs:null};
    sample.eventMarker=window.__journeyTiming?.mark(event);
    function frame(){
      if(sample.pendingFrameMs===null&&form.open&&confirm.disabled&&confirm.textContent.includes('保存'))sample.pendingFrameMs=time();
      if(!form.open){
        sample.dialogClosedMs??=time();
        if(document.activeElement?.tagName==='CANVAS')sample.focusMs??=time();
        const diagnostic=window.__spatialDebug.diagnose();
        const serial=diagnostic.currentFrameSerial;
        if(sample.geometryMs===null&&Number.isInteger(serial)&&serial>(initialSerial??0)
          &&diagnostic.nodes.some(n=>n.kind==='record'&&!before.has(n.renderId)&&n.frame?.visible)){
          sample.geometryMs=time();
          sample.canvasFrameSerial=serial;
          if(Number.isFinite(diagnostic.firstPublishedAt))sample.publishedMs=+(diagnostic.firstPublishedAt-start).toFixed(2);
        }
        const marker=[...document.querySelectorAll('.spatial-label[data-selected=true]')]
          .find(e=>e.querySelector('.spatial-label-text')?.textContent===title);
        if(marker){
          const box=marker.getBoundingClientRect(),rect=marker.parentElement.getBoundingClientRect();
          if(sample.geometryMs!==null&&!before.has(marker.dataset.renderId)&&diagnostic.nodes.some(n=>n.renderId===marker.dataset.renderId&&n.frame?.visible)
            &&box.width&&box.left>=rect.left&&box.right<=rect.right&&box.top>=rect.top&&box.bottom<=rect.bottom&&marker.checkVisibility({opacityProperty:true,visibilityProperty:true})){
            sample.visibleMs??=time();
            if(document.activeElement?.tagName==='CANVAS'){
              sample.readyMs=time();
              const requests=performance.getEntriesByType('resource').filter(e=>e.startTime>=start&&e.initiatorType==='fetch'&&e.name.endsWith('/commit'));
              sample.commitCount=requests.length;
              sample.responseMs=requests.length?+(requests[0].responseEnd-start).toFixed(2):null;
              return;
            }
          }
        }
      }
      if(time()<6500)requestAnimationFrame(frame);
      else sample.timeout=true;
    }
    requestAnimationFrame(frame);
  },{once:true,capture:true});
}
export async function run(ctx){
  const {page,dir,button,step}=ctx;
  const {center,count,heading}=readingMap(ctx);
  const root='野外观测',samples=[];
  const names=['行前准备','充电','校时','查天气','交通安排','集合','去程','返程','现场记录','时间','气温','观测笔记'];
  await step('新建野外观测主题，单击选中',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});await field.fill(root);await field.press('Enter');
    await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);await page.mouse.click(...await center(root));await heading(root).waitFor();
  });
  for(const [i,title] of names.entries()){
    const key=i%4<2?'Tab':'Enter';
    await step(key+' 新建「'+title+'」，回车提交并核对画布',async()=>{
      if(i>0&&i%4===0){
        await button('适配视图').click();await settle(page);
        await page.mouse.click(...await center(root));await heading(root).waitFor();
      }
      await page.keyboard.press(key);
      const input=page.getByLabel('主题名称',{exact:true});
      await input.fill(title);await input.evaluate(observe,title);
      await input.press('Enter');
      await page.waitForFunction(name=>{const v=window.__topicResponse;return v?.title===name&&(v.readyMs!==null||v.timeout);},title);
      const sample=await page.evaluate(()=>window.__topicResponse);
      const firstFeedbackMs=sample.pendingFrameMs??sample.dialogClosedMs;
      const feedbackKind=sample.pendingFrameMs!==null?'pending':sample.dialogClosedMs!==null?'closed':null;
      samples.push({...sample,key,firstFeedbackMs,feedbackKind});
      await writeFile(join(dir,'samples.json'),JSON.stringify(samples,null,2));
      assert.ok(!sample.timeout);assert.equal(sample.commitCount,1);
      assert.ok(sample.canvasFrameSerial>(sample.initialSerial??0));
      assert.ok(Number.isFinite(sample.publishedMs)&&sample.publishedMs>=0&&sample.publishedMs<=sample.geometryMs,'目标投影应在输入后、首次观察到几何帧前发布');
      await heading(title).waitFor();await settle(page);
    });
  }
  await step('核对三组一级主题和九个下级主题',async()=>{
    await button('适配视图').click();await settle(page);
    const w=await download(ctx,'观测记录');
    const nodes=config(w).nodeDisplays;
    assert.equal(nodes.length,13);assert.equal(w.relations.length,0);
    const lookup=name=>nodes.find(n=>w.records.find(r=>r.id===n.entityId)?.fields.name===name);
    for(const [i,name] of names.entries())assert.equal(lookup(name).mailuoParentDisplayId,lookup(i%4===0?root:names[i-i%4]).id);
  });
}
