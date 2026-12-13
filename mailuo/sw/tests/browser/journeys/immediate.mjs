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
import {download,measure,settle,config} from '../authoring/files.mjs';

export const pendingSelector='.pending-node[data-state="saving"]';

export async function setup(ctx){
  const {button,page,dir,openProject,step}=ctx;
  page.setDefaultTimeout(60000);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),copy=join(dir,'建点练习.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  await openProject(copy);
  await step('新建模拟校勘图层，选择手动布局',async()=>{
    await button('新建图层').click();
    await page.getByRole('textbox',{name:'新图层名称',exact:true}).fill(workshop);
    await page.getByLabel('默认为节点自动选择最优位置').uncheck();
    await button('添加图层').click();
    await page.getByRole('combobox',{name:'正在编辑的图层'}).locator('option:checked').filter({hasText:workshop}).waitFor({state:'attached'});
    await button('关闭编辑面板').click();await settle(page);
  });
  await step('隐藏科学发现，进入画布建点模式',async()=>{
    await button('隐藏「科学发现」').click();await button('画布建点').click();await settle(page);
  });
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const input=page.getByRole('textbox',{name:'节点名称'});
  const submit=button('创建',page.getByRole('form',{name:'新建节点'}));
  async function place(i,name){
    const box=await canvas.boundingBox();
    const x=box.x+box.width*(.12+.152*i),y=box.y+box.height*.26;
    await page.mouse.click(x,y);
    await input.fill(name);
    return {x,y};
  }
  return {source,copy,bytes,submit,input,place};
}

// Arm before Playwright acts. All timestamps below come from the page's
// monotonic clock, independent of polling latency in the Node process.
function arm(button,{name,count,pendingSelector}){
  button.addEventListener('click',event=>{
    const start=performance.now();
    const sample={name,dispatchMs:start-event.timeStamp};
    const visible=el=>el?.getClientRects().length&&el.checkVisibility({opacityProperty:true,visibilityProperty:true});
    const capture=()=>{
      const elapsed=performance.now()-start;
      const pending=document.querySelector(pendingSelector);
      if(sample.pendingMs===undefined&&visible(pending)&&pending.textContent.includes(name)){
        const rect=pending.getBoundingClientRect();
        sample.pendingBounds={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
        sample.pendingMs=elapsed;
      }
      if(sample.labelMs===undefined){
        const label=[...document.querySelectorAll('.spatial-label[data-visible="true"] .spatial-label-text')]
          .find(el=>el.textContent===name&&visible(el));
        if(label)sample.labelMs=elapsed;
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
        sample.settledMs=elapsed;
        window.__immediateMeasurement=sample;
      }else if(elapsed<60000)requestAnimationFrame(capture);
      else window.__immediateMeasurement={...sample,timeout:true};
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
      await submit.evaluate(arm,{name,count:i+1,pendingSelector});
      await submit.click();
      await input.waitFor({state:'hidden'});
      await page.waitForFunction(()=>window.__immediateMeasurement);
      const sample=await page.evaluate(()=>window.__immediateMeasurement);
      report.samples.push({...sample,point,memory:await memory(cdp)});
      await save();
      assert.ok(!sample.timeout,'节点、计数或表单未完成更新');
      assert.equal(sample.name,name);
      assert.equal(sample.requests.filter(req=>req.operation==='commit-canvas-node'&&req.status===200).length,1);
      console.log(name,sample.firstFrameMs,sample.commitResponseMs,sample.labelMs,sample.countMs);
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
