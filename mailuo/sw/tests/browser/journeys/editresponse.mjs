// MAILUO_EDGE=/usr/bin/chromium MAILUO_EXPECT_FEEDBACK=1 node tests/browser/journeys/run.mjs editresponse /tmp/edit-response 1440
// No request interception or screenshots during the six timing samples.
// The delayed seventh submission checks ownership, focus and duplicates separately.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,load} from '../authoring/files.mjs';

function observe(trigger,{name,visible,ids,operation}){
  const marker='[data-edit-pending][aria-busy=true]';
  const style=()=>{
    const css=getComputedStyle(trigger);
    return [css.background,css.boxShadow,css.outline,css.opacity,css.color,css.border,css.filter,
      ...['::before','::after'].map(key=>{
        const extra=getComputedStyle(trigger,key);
        return [extra.content,extra.background,extra.border,extra.animationName].join('/');
      })].join('|');
  };
  const before=style();
  const initialSerial=window.__spatialDebug?.diagnose()?.currentFrameSerial;
  window.__editResponse=null;
  trigger.addEventListener('click',event=>{
    const start=event.timeStamp,elapsed=()=>performance.now()-start;
    const sample={name,visible,operation,dispatchMs:elapsed(),pendingDomMs:null,pendingFrameMs:null,
      responseMs:null,layerFrameMs:null,initialSerial,legacyCanvasFrameMs:null,publishedMs:null,canvasFrameMs:null};
    window.__editResponse=sample;
    sample.eventMarker=window.__journeyTiming?.mark(event);
    const pending=()=>trigger.matches(marker)&&trigger.checkVisibility({opacityProperty:true,visibilityProperty:true});
    const dom=()=>{if(sample.pendingDomMs===null&&pending())sample.pendingDomMs=elapsed();};
    const observer=new MutationObserver(dom);
    observer.observe(trigger,{attributes:true,attributeFilter:['data-edit-pending','aria-busy']});
    dom();
    function frame(){
      if(window.__editResponse!==sample){observer.disconnect();return;}
      if(sample.pendingFrameMs===null&&pending()){
        sample.pendingFrameMs=elapsed();
        sample.focused=document.activeElement===trigger;
        sample.styled=style()!==before;
      }
      if(sample.layerFrameMs===null&&document.querySelector('button[aria-label="'+(visible?'隐藏':'显示')+'「小事件」"]'))
        sample.layerFrameMs=elapsed();
      if(sample.layerFrameMs!==null&&!document.querySelector('.canvas-frame[data-projection-pending="true"]')){
        const diagnostic=window.__spatialDebug?.diagnose();
        if(diagnostic?.nodes){
          const shown=diagnostic.nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>n.renderId);
          const expected=shown.length===ids.length&&ids.every(id=>shown.includes(id));
          // On hide, the new node list is a subset of the old one. Preserve
          // the former endpoint, then wait for geometry from this projection.
          if(expected&&sample.legacyCanvasFrameMs===null)sample.legacyCanvasFrameMs=elapsed();
          const serial=diagnostic.currentFrameSerial;
          if(expected&&Number.isInteger(serial)&&serial>(initialSerial??0)){
            sample.canvasFrameSerial=serial;
            sample.canvasFrameMs=elapsed();
            if(Number.isFinite(diagnostic.firstPublishedAt))sample.publishedMs=diagnostic.firstPublishedAt-start;
            const commits=performance.getEntriesByType('resource').filter(r=>
              r.initiatorType==='fetch'&&r.startTime>=start&&r.name.endsWith('/'+operation));
            sample.responseMs=commits[0]?.responseEnd-start;
            sample.feedbackMs=sample.pendingFrameMs??sample.layerFrameMs;
            sample.within50ms=sample.feedbackMs<=50;
            observer.disconnect();
            return;
          }
        }
      }
      if(elapsed()<60000)requestAnimationFrame(frame);
      else{observer.disconnect();sample.timeout=true;}
    }
    requestAnimationFrame(frame);
  },{once:true,capture:true});
}

export async function run(ctx){
  const {page,button,dir,openProject,step}=ctx;
  const strict=process.env.MAILUO_EXPECT_FEEDBACK==='1';
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),copy=join(dir,'图层响应练习.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  const original=await load(copy),view=original.views[0],config=view.authoredDisplay;
  const events=config.layers.find(layer=>layer.name==='小事件');
  assert.equal(events.visible,false);
  const displayIds=visible=>config.nodeDisplays.filter(node=>node.layerId===events.id?visible:
    config.layers.some(layer=>layer.id===node.layerId&&layer.visible)).map(node=>JSON.stringify(['node-display',view.id,node.id]));
  const report={strict,budgetMs:50,samples:[],requests:[]};
  const save=()=>writeFile(join(dir,'editresponse.json'),JSON.stringify(report,null,2));
  await openProject(copy);
  const pending=page.locator('[data-edit-pending]');
  const record=request=>{
    const operation=new URL(request.url()).pathname.split('/').at(-1);
    if(!['preview-layer-action','commit-layer-action','commit-layer-visibility','commit'].includes(operation))return;
    const {expectedRevision,requestId,action}=request.postDataJSON();
    report.requests.push({operation,expectedRevision,requestId,kind:action?.kind});
  };
  page.on('request',record);
  async function begin(name,visible){
    const operation=['撤销','重做'].includes(name)?'commit':'commit-layer-visibility';
    const target=button(name);
    await target.hover();
    await target.evaluate(observe,{name,visible,operation,ids:displayIds(visible)});
    await target.click();
  }
  async function finish(delayed=false){
    await page.waitForFunction(()=>window.__editResponse?.canvasFrameMs!=null||window.__editResponse?.timeout,null,{timeout:65000});
    const sample=await page.evaluate(()=>window.__editResponse);
    if(delayed)report.delayed=sample;else report.samples.push(sample);
    await save();
    assert.ok(!sample.timeout,'图层目录和画布应同时反映预期的节点显示');
    assert.ok(Number.isFinite(sample.responseMs)&&sample.responseMs>0);
    assert.ok(sample.canvasFrameSerial>(sample.initialSerial??0));
    assert.ok(Number.isFinite(sample.publishedMs)&&sample.publishedMs>=0&&sample.publishedMs<=sample.canvasFrameMs,'目标投影应在输入后、首次观察到几何帧前发布');
    assert.ok(sample.legacyCanvasFrameMs!==null&&sample.legacyCanvasFrameMs<=sample.canvasFrameMs);
    // Fast replies may race a delayed animation callback. Keep slow frames in
    // the distribution. The separately held request below must paint pending.
    if(strict)assert.ok(sample.pendingDomMs!==null,'操作进行时应标记受理它的按钮');
    if(strict&&delayed)assert.ok(sample.pendingFrameMs!==null&&sample.pendingFrameMs<sample.responseMs);
    await pending.waitFor({state:'detached'});
    const toggle=button((sample.visible?'隐藏':'显示')+'「小事件」');
    assert.equal(await toggle.getAttribute('aria-pressed'),String(sample.visible));
    const n=report.samples.length+Number(delayed);
    assert.equal(report.requests.filter(r=>r.operation.startsWith('commit')).length,n);
    console.log(sample.name,sample.feedbackMs,sample.responseMs,sample.canvasFrameMs);
  }
  const show='显示「小事件」',hide='隐藏「小事件」';
  for(const [name,visible] of [[show,true],['撤销',false],['重做',true],[hide,false],['撤销',true],['重做',false]]){
    await step(name+'，核对目录和画布中的节点',async()=>{
      await begin(name,visible);
      await finish();
    });
  }
  const held=Promise.withResolvers(),resume=Promise.withResolvers();
  const path='**/commit-layer-visibility';
  const hold=async route=>{
    try{
      const response=await route.fetch();
      held.resolve(response.status());
      await resume.promise;
      await route.fulfill({response});
    }catch(error){held.reject(error);await route.abort();}
  };
  await page.route(path,hold,{times:1});
  try{
    await step('暂扣图层写入响应，复点同一按钮，核对焦点和待处理状态',async()=>{
      await Promise.all([page.waitForRequest(path),begin(show,true)]);
      assert.equal(await held.promise,200);
      const toggle=button(show);
      if(strict)await page.waitForFunction(()=>window.__editResponse?.pendingFrameMs!=null);
      const box=await toggle.boundingBox();
      assert.ok(box);
      await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
      report.blocked=await toggle.evaluate(el=>({focused:document.activeElement===el,
        busy:el.matches('[data-edit-pending][aria-busy=true]'),styled:window.__editResponse.styled}));
      await save();
      if(strict)assert.deepEqual(report.blocked,{focused:true,busy:true,styled:true});
      assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    });
    await step('放行响应，核对只执行一次并清除待处理状态',async()=>{
      resume.resolve();
      await finish(true);
      const commits=report.requests.filter(r=>r.operation.startsWith('commit'));
      assert.deepEqual(commits.map(r=>r.expectedRevision),[0,1,2,3,4,5,6]);
      assert.deepEqual(commits.map(r=>r.kind??'layer'),['layer','undo','redo','layer','undo','redo','layer']);
      assert.equal(new Set(commits.map(r=>r.requestId)).size,7);
      assert.equal(report.requests.filter(r=>r.operation==='preview-layer-action').length,0);
      assert.equal(report.requests.filter(r=>r.operation==='commit-layer-visibility').length,3);
    });
    await step('拒绝隐藏「小事件」的提交，核对按钮恢复且原图层仍显示',async()=>{
      const message='模拟项目拒绝隐藏图层';
      await page.route(path,route=>route.fulfill({status:400,json:{error:message}}),{times:1});
      await button(hide).click();
      await page.getByText(new RegExp(message)).first().waitFor();
      await pending.waitFor({state:'detached'});
      assert.ok(await button(hide).isEnabled());
      assert.equal(await button(hide).getAttribute('aria-pressed'),'true');
      assert.equal(report.requests.at(-1).operation,'commit-layer-visibility');
      assert.equal(report.requests.at(-1).expectedRevision,7);
      assert.equal(report.requests.filter(r=>r.operation.startsWith('commit')).length,8);
      assert.equal(report.requests.length,8);
    });
    await step('下载副本，核对仅「小事件」图层的可见性发生变化',async()=>{
      const expected=structuredClone(original);
      expected.views[0].authoredDisplay.layers.find(layer=>layer.id===events.id).visible=true;
      assert.deepEqual(await download(ctx,'显示小事件'),expected);
      assert.deepEqual(await readFile(source),bytes);
      assert.deepEqual(await readFile(copy),bytes);
    });
  }finally{
    resume.resolve();await page.unrouteAll({behavior:'wait'});page.off('request',record);await save();
  }
}
