// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs immediate <new-directory> 1440
// Compare fresh browser sessions and the same input. No throttling, screenshots,
// heap collections or injected delays in a timed submission. Measurement uses
// the first animation frame where a named marker is ready to paint. It is not
// a measurement of physical screen presentation or server CPU time.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {names,workshop} from '../authoring/plan.mjs';
import {download,measure,config} from '../authoring/files.mjs';
import {pendingSelector,setup} from '../authoring/queued-nodes.mjs';

// Arm before Playwright acts. All timestamps below come from the page's
// monotonic clock, independent of polling latency in the Node process.
function arm(button,{name,count,pendingSelector,point}){
  button.addEventListener('click',event=>{
    const start=performance.now();
    const sample={name,dispatchMs:start-event.timeStamp,unlabelledFrames:0,blankFrames:0,blankMs:0,coveredFrames:0,projectionFrames:0};
    sample.eventMarker=window.__journeyTiming?.mark(event);
    // Separate the DOM commit from the first render opportunity. Software
    // rendering can delay a frame even when the name was mounted immediately.
    const mounted=new MutationObserver(()=>{
      const marker=document.querySelector(pendingSelector);
      if(!marker?.textContent.includes(name))return;
      sample.pendingDomMs=performance.now()-start;
      mounted.disconnect();
    });
    mounted.observe(document.body,{childList:true,subtree:true});
    const visible=el=>el?.getClientRects().length&&el.checkVisibility({opacityProperty:true,visibilityProperty:true});
    // Check projected geometry only in the handoff gap. The dot may already
    // be present at the user's click, even if its DOM title is still absent.
    function nodeAtClick(){
      const canvas=[...document.querySelectorAll('.spatial-canvas-host canvas')].find(visible);
      if(!canvas)return false;
      const {left,top}=canvas.getBoundingClientRect();
      const scene=window.__spatialDebug?.diagnose?.();
      if(!scene){
        sample.unmeasuredFrames=(sample.unmeasuredFrames??0)+1;
        return undefined;
      }
      return scene.nodes.some(({frame,screen})=>
        frame?.visible&&frame.opacity>0&&screen.inFront&&Math.hypot(point.x-left-screen.x,point.y-top-screen.y)<2);
    }
    let blankSince;
    const capture=()=>{
      const elapsed=performance.now()-start;
      sample.firstCallbackMs??=elapsed;
      if(blankSince!==undefined){
        sample.blankMs+=elapsed-blankSince;
        blankSince=undefined;
      }
      // A mounted marker can still be hidden behind the old opaque loading
      // screen. Sample the actual paint candidate as well as DOM presence.
      if(document.querySelector('.canvas-frame[data-projection-pending="true"]')){
        sample.projectionFrames++;
        const cover=document.querySelector('.canvas-frame > .spatial-loading');
        if(visible(cover)&&getComputedStyle(cover).backgroundColor.startsWith('rgb('))sample.coveredFrames++;
      }
      const pending=document.querySelector(pendingSelector);
      const markerVisible=visible(pending)&&pending.textContent.includes(name);
      if(sample.pendingMs===undefined&&markerVisible){
        const rect=pending.getBoundingClientRect();
        sample.pendingBounds={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
        sample.pendingMs=elapsed;
      }
      if(sample.labelMs===undefined){
        const label=[...document.querySelectorAll('.spatial-label[data-visible="true"] .spatial-label-text')]
          .find(el=>el.textContent===name&&visible(el));
        if(label)sample.labelMs=elapsed;
      }
      if(sample.pendingMs!==undefined&&!markerVisible){
        sample.pendingRemovedMs??=elapsed;
        if(sample.labelMs===undefined){
          sample.unlabelledFrames++;
          if(nodeAtClick()===false){
            blankSince=elapsed;
            sample.blankFrames++;
          }
        }
      }
      if(sample.countMs===undefined&&document.querySelector('.canvas-status-count')?.textContent.trim()===count+' 个可见节点')
        sample.countMs=elapsed;
      if(!visible(button))sample.formClosedMs??=elapsed;
      if(sample.labelMs!==undefined&&sample.countMs!==undefined&&sample.formClosedMs!==undefined&&!pending){
        const requests=performance.getEntriesByType('resource').filter(item=>item.startTime>=start&&item.initiatorType==='fetch')
          .map(item=>({operation:new URL(item.name).pathname.split('/').at(-1),startMs:item.startTime-start,
            endMs:item.responseEnd-start,decodedBytes:item.decodedBodySize,status:item.responseStatus}));
        const commit=requests.find(item=>item.operation==='commit-canvas-node');
        sample.requests=requests;
        sample.commitResponseMs=commit?.endMs;
        sample.firstFrameMs=Math.min(sample.pendingMs??Infinity,sample.labelMs);
        mounted.disconnect();
        sample.eventToFeedbackMs=sample.firstFrameMs+sample.dispatchMs;
        sample.settledMs=elapsed;
        window.__immediateMeasurement=sample;
      }else if(elapsed<60000)requestAnimationFrame(capture);
      else {mounted.disconnect();window.__immediateMeasurement={...sample,timeout:true};}
    };
    window.__immediateMeasurement=null;
    requestAnimationFrame(capture);
  },{once:true,capture:true});
}

async function memory(cdp,collect=false){
  if(collect)await cdp.send('HeapProfiler.collectGarbage');
  const {usedSize,totalSize}=await cdp.send('Runtime.getHeapUsage');
  const {documents,nodes,jsEventListeners}=await cdp.send('Memory.getDOMCounters');
  return {collected:collect,usedSize,totalSize,documents,nodes,jsEventListeners};
}

export async function run(ctx){
  const {step,page,dir}=ctx;
  const {source,bytes,copy,place,input,submit}=await setup(ctx);
  const labels=names.slice(0,6);
  const cdp=await page.context().newCDPSession(page);
  const report={sha256:createHash('sha256').update(bytes).digest('hex'),before:await memory(cdp,true),samples:[]};
  const save=()=>writeFile(join(dir,'timings.json'),JSON.stringify(report,null,2));
  for(const [i,name] of labels.entries()){
    await step('创建 '+name+'，核对显示与服务提交',async()=>{
      const point=await place(i,name);
      await submit.evaluate(arm,{name,count:i+1,pendingSelector,point});
      await submit.click();
      await input.waitFor({state:'hidden'});
      await page.waitForFunction(()=>window.__immediateMeasurement);
      const sample=await page.evaluate(()=>window.__immediateMeasurement);
      report.samples.push({...sample,point,memory:await memory(cdp)});
      await save();
      assert.ok(!sample.timeout,'节点、计数或表单未完成更新');
      assert.equal(sample.name,name);
      if(process.env.MAILUO_REQUIRE_CONTINUOUS==='1')assert.equal(sample.coveredFrames,0,'已打开的图层不应被加载画面遮挡');
      if(process.env.MAILUO_REQUIRE_PENDING==='1'){
        assert.ok(sample.pendingMs<sample.commitResponseMs,'服务确认前应先显示带名称的待提交节点');
        assert.equal(sample.blankFrames,0,'待写标记与正式节点交接时不得空白');
        const b=sample.pendingBounds;
        assert.ok(Math.hypot(point.x-b.x-b.width/2,point.y-b.y-b.height/2)<2);
      }
      assert.equal(sample.requests.filter(req=>req.operation==='commit-canvas-node'&&req.status===200).length,1);
      if(process.env.MAILUO_REQUIRE_DIRECT_NODES==='1'){
        assert.deepEqual(sample.requests.filter(req=>req.operation?.endsWith('-canvas-node')).map(req=>req.operation),
          ['commit-canvas-node'],'创建一个节点只能发送一笔建点请求');
      }
      console.log(name,sample.firstFrameMs,sample.commitResponseMs,sample.labelMs,sample.countMs,
        {unlabelled:sample.unlabelledFrames,blank:sample.blankFrames,blankMs:sample.blankMs});
    });
  }
  report.after=await memory(cdp,true);
  await cdp.detach();
  await save();
  await step('退出建点并下载，检查六个节点和原始落点',async()=>{
    await page.keyboard.press('Escape');
    const w=await download(ctx,'保存结果');
    const geometry=await measure(ctx,w,workshop,'geometry');
    assert.deepEqual(geometry.nodes.map(n=>n.name).sort(),[...labels].sort());
    for(const {name,point} of report.samples){
      const n=geometry.nodes.find(n=>n.name===name);
      assert.ok(n.inside&&Math.hypot(point.x-n.x,point.y-n.y)<2,'实际位置与落点不符 '+name);
    }
    assert.ok(config(w).nodeDisplays.filter(d=>d.layerId===geometry.layerId).every(d=>d.fixed&&d.position));
    assert.deepEqual(await readFile(source),bytes);
    assert.deepEqual(await readFile(copy),bytes);
  });
}
