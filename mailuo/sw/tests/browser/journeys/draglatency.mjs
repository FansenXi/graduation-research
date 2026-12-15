// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs draglatency /tmp/drag 1440
// No synthetic DOM input, product instrumentation or screenshots during a drag.
// The read-only projection reports marker centres at animation callbacks, not
// physical display times. All sampled timestamps use the page's monotonic clock.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {download,settle} from '../authoring/files.mjs';
import {gravity,readingMap} from './linked.mjs';

function observe(id){
  const position=()=>{
    const n=window.__spatialDebug?.diagnose()?.nodes.find(n=>n.entityId===id&&n.frame?.visible);
    return n?.screen?.inFront?{x:n.screen.x,y:n.screen.y}:null;
  };
  window.__dragTrace=null;
  window.addEventListener('pointerdown',event=>{
    const start=performance.now(),baseline=position(),moves=[],frames=[];
    let release;
    const sample=e=>({x:e.clientX-event.clientX,y:e.clientY-event.clientY,at:performance.now()-start,input:e.timeStamp-start});
    const move=e=>moves.push(sample(e));
    window.addEventListener('pointermove',move,true);
    window.addEventListener('pointerup',e=>{
      release=sample(e);
      release.eventMarker=window.__journeyTiming?.mark(e);
      window.removeEventListener('pointermove',move,true);
    },{once:true,capture:true});
    let after=0;
    function capture(){
      const at=performance.now()-start,p=position();
      frames.push({at,inputCount:moves.length,...(p?{x:p.x-baseline.x,y:p.y-baseline.y}:{missing:true})});
      if(release){
        const requests=performance.getEntriesByType('resource')
          .filter(r=>r.startTime>=start&&r.initiatorType==='fetch'&&r.name.endsWith('-position-offset'))
          .map(r=>({name:new URL(r.name).pathname.split('/').at(-1),status:r.responseStatus,
            start:r.startTime-start,end:r.responseEnd-start}));
        if(requests.some(r=>r.name==='commit-position-offset')&&++after===3){
          window.__dragTrace={moves,frames,release,requests};return;
        }
      }
      if(at<60000)requestAnimationFrame(capture);
      else window.__dragTrace={moves,frames,release,timeout:true};
    }
    requestAnimationFrame(capture);
  },{capture:true,once:true});
}
const percentile=(values,p)=>values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
function summarize({moves,frames,release,requests,timeout},index){
  assert.ok(!timeout&&moves.length&&release,'未收到完整的拖动与位置提交');
  const active=moves.find(m=>Math.hypot(m.x,m.y)>4); // editor drag threshold
  assert.ok(active,'指针未超过拖动阈值');
  const held=frames.filter(f=>f.at>=active.at&&f.at<release.at);
  const intervals=held.slice(1).map((f,i)=>f.at-held[i].at);
  // Marker displacement and pointer displacement use the same CSS pixel scale.
  const first=frames.find(f=>f.at>=active.at&&Math.hypot(f.x,f.y)>2);
  const reached=frames.find(f=>Math.hypot(f.x-release.x,f.y-release.y)<2);
  const visible=held.filter(f=>!f.missing);
  const errors=visible.map(f=>{
    const input=moves[f.inputCount-1];
    return Math.hypot(f.x-input.x,f.y-input.y);
  });
  assert.ok(intervals.length&&first&&first.at<release.at&&reached,'拖动期间应看到节点移动并抵达终点');
  const required=index===1?process.env.MAILUO_REQUIRE_DIRECT_OFFSET_FREEZE:process.env.MAILUO_REQUIRE_DIRECT_OFFSET;
  const direct=required==='1'||requests.length===1;
  const expected=[['commit-position-offset',200]];
  if(!direct)expected.unshift(['preview-position-offset',200]);
  assert.deepEqual(requests.map(r=>[r.name,r.status]),expected);
  const settled=frames.filter(f=>f.at>=Math.max(release.at,reached.at));
  assert.ok(settled.length&&settled.every(f=>Math.hypot(f.x-release.x,f.y-release.y)<2),
    '抵达落点后，切换正式坐标时节点不应回跳');
  const response=requests.at(-1).end;
  const responseGaps=frames.slice(1).flatMap((f,i)=>f.at>=response?[f.at-frames[i].at]:[]);
  return {moves:moves.length,frames:held.length,missing:held.length-visible.length,
    downToThresholdMs:active.at,downToFirstMotionMs:first.at,firstMotionMs:first.at-active.at,
    dragMs:release.at-active.at,intervalP50Ms:percentile(intervals,.5),
    intervalP95Ms:percentile(intervals,.95),trackingP50Px:percentile(errors,.5),trackingP95Px:percentile(errors,.95),
    releaseToTargetMs:Math.max(0,reached.at-release.at),releaseToResponseMs:response-release.at,
    maxFrameGapAtResponseMs:Math.max(...responseGaps)};
}

export async function run(ctx){
  const {page,button,step,dir,openProject,width}=ctx;
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),copy=join(dir,'牛顿拖动练习.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  const {workspace,manifest}=await decodeProject(bytes);
  const id=workspace.records.find(n=>n.fields.name===gravity).id;
  const display=w=>w.views.find(v=>v.id===manifest.defaultViewId).authoredDisplay;
  const moved=display(workspace).nodeDisplays.find(n=>n.entityId===id);
  assert.ok(moved.fixed&&moved.position);
  const report={sha256:createHash('sha256').update(bytes).digest('hex'),id,samples:[]};
  const save=()=>writeFile(join(dir,'drag.json'),JSON.stringify(report,null,2));
  const {count,fullTitle}=readingMap(ctx);
  const positions=()=>page.evaluate(()=>window.__spatialDebug.diagnose().nodes
    .filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>({id:n.entityId,x:n.screen.x,y:n.screen.y})));
  // Coordinates from the existing Newton edit-mode screenshots, not a live
  // diagnosis. Preserve the same pointer path and step count across builds.
  const [x,y]=width===1024?[472,345]:[684,411];
  const path=[[0,0],[36,70],[72,-8],[-18,-70],[-73,16]];
  const check=async([dx,dy])=>{
    await settle(page);const current=await positions();
    assert.equal(current.length,3);
    for(const node of report.initial){
      const now=current.find(n=>n.id===node.id);
      const distance=Math.hypot(now.x-node.x-(node.id===id?dx:0),now.y-node.y-(node.id===id?dy:0));
      assert.ok(distance<3,'位置偏差 '+node.id+' '+distance+' px');
    }
    return current;
  };
  await openProject(copy);
  await step('悬停引力节点，核对原图三个发现并选择移动工具',async()=>{
    await count(3);await page.mouse.move(x,y);await fullTitle(gravity,'hovered');
    await button('移动').click();await settle(page);
    report.initial=await positions();assert.equal(report.initial.length,3);
  });
  for(let i=1;i<path.length;i++){
    const [a,b]=path[i-1],[c,d]=path[i];
    await step('沿原画布拖动引力节点至偏移（'+c+'，'+d+'），核对其余发现',async()=>{
      await page.mouse.move(x+a,y+b);
      await page.evaluate(observe,id);
      await page.mouse.down();
      await page.mouse.move(x+c,y+d,{steps:24});
      await page.mouse.up();
      await page.waitForFunction(()=>window.__dragTrace,null,{timeout:65000});
      const trace=await page.evaluate(()=>window.__dragTrace);
      const sample={from:[a,b],to:[c,d],trace};report.samples.push(sample);await save();
      sample.metrics=summarize(trace,i);await save();
      await page.getByText('已移动 1 个节点显示',{exact:true}).waitFor();
      sample.positions=await check([c,d]);await save();
      console.log(i,sample.metrics);
    });
  }
  async function verify(name){
    const w=await download(ctx,name);
    await button('关闭项目文件').click();
    const others=w=>display(w).nodeDisplays.filter(n=>n.id!==moved.id);
    assert.deepEqual(others(w),others(workspace));
    for(const key of ['records','relations','sources'])assert.deepEqual(w[key],workspace[key]);
    for(const key of ['transitions','relationDisplays'])assert.deepEqual(display(w)[key],display(workspace)[key]);
    const point=display(w).nodeDisplays.find(n=>n.id===moved.id).position;
    assert.notDeepEqual(point,moved.position);
    return w;
  }
  let saved;
  await step('下载四次拖动后的副本，检查其余 51 个节点显示和关系',async()=>{
    await button('选择').click();saved=await verify('移动后');
  });
  await step('撤销最后一次拖动，核对第三次落点',async()=>{
    await button('撤销').click();await page.getByRole('button',{name:'重做',exact:true,disabled:false}).waitFor();
    await check(path.at(-2));const undo=await verify('撤销后');
    assert.notDeepEqual(display(undo).nodeDisplays,display(saved).nodeDisplays);
  });
  await step('重做最后一次拖动，下载并核对完整工作区',async()=>{
    await button('重做').click();await page.getByRole('button',{name:'重做',exact:true,disabled:true}).waitFor();
    await check(path.at(-1));assert.deepEqual(await verify('重做后'),saved);
    assert.deepEqual(await readFile(file),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
