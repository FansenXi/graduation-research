// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs readswitch /absolute/evidence 1024
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,load,settle} from '../authoring/files.mjs';

const edition='《原理》1687 初版',target='从观测到出版',layer='《原理》：写作与付印';
const network='view:network',subject='display:principia:principia';
const id=(kind,display)=>JSON.stringify([kind,network,display]);

// The DOM may commit a new adapter before WebGL has painted it. Observe
// continuity of the actual canvas separately from each published scene.
function observeSwitch(button,{subject,count}){
  const surface=()=>document.querySelector('.spatial-canvas-host canvas');
  const canvas=surface();
  const frames=window.__switchFrames=[];
  button.addEventListener('click',event=>{
    if(!event.isTrusted)return;
    const sample=()=>{
      const debug=window.__spatialDebug,scene=debug?.diagnose();
      const visible=scene?.nodes.filter(n=>n.kind==='record'&&n.frame?.visible&&n.screen.inFront&&
        n.screen.x>=0&&n.screen.x<canvas.clientWidth&&n.screen.y>=0&&n.screen.y<canvas.clientHeight)??[];
      const selected=document.querySelector('.spatial-label[data-selected="true"]');
      const ms=Math.round(performance.now()-event.timeStamp);
      const frame={ms,sameCanvas:surface()===canvas,pending:!!document.querySelector('.canvas-frame[data-projection-pending="true"]'),
        inert:!!canvas.closest('[inert]'),serial:scene?.currentFrameSerial??null,arrived:scene?.readingSubjectRenderId===subject,
        count:visible.length,subject:visible.some(n=>n.renderId===subject),
        title:selected?.dataset.renderId===subject&&selected.getClientRects().length>0&&Number(getComputedStyle(selected).opacity)>.8,
        distance:debug?.snapshot().camera.distance};
      frames.push(frame);
      if(ms<8000&&(!frame.arrived||frame.count!==count||!frame.title||debug?.snapshot().animating))requestAnimationFrame(sample);
      else window.__switchDone=true;
    };
    window.__switchDone=false;
    requestAnimationFrame(sample);
  },{once:true,capture:true});
}

// Compare every branch of each complete relation against other branches.
// Shared endpoints are junctions. They do not count as crossings.
function crossings(points,relations){
  const edges=relations.flatMap(r=>r.branches.map(b=>[points[id('relation-display',r.id)],points[id('node-display',b.nodeDisplayId)]]));
  assert.equal(edges.length,24);
  assert.ok(edges.every(([a,b])=>a&&b&&Math.hypot(a.x-b.x,a.y-b.y)>10));
  const side=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  let count=0;
  for(const [i,[a,b]] of edges.entries())for(const [c,d] of edges.slice(i+1)){
    if(a===c||b===d)continue;
    if(side(a,b,c)*side(a,b,d)<-1e-6&&side(c,d,a)*side(c,d,b)<-1e-6)count++;
  }
  return count;
}

// CSS panel transitions may leave a fractional pixel of projection drift.
function samePosition(actual,expected){
  assert.equal(actual.inFront,expected.inFront);
  assert.ok(Math.hypot(actual.x-expected.x,actual.y-expected.y)<.5);
}
export async function run({page,openProject,button,step,dir}){
  const w=await load(new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url));
  const config=w.views.find(view=>view.id===network).authoredDisplay;
  const layerId=config.nodeDisplays.find(n=>n.id===subject).layerId;
  const count=config.nodeDisplays.filter(n=>n.layerId===layerId).length;
  assert.equal(count,18);
  const relations=config.relationDisplays.filter(r=>r.branches.some(b=>b.nodeDisplayId===subject));
  const link=button('在「'+target+'」中查看 · '+layer);
  const selected=name=>page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name,exact:true});
  const report=[];
  const scene=()=>page.evaluate(()=>{
    const d=window.__spatialDebug.diagnose();
    return {camera:window.__spatialDebug.snapshot().camera,subject:d.readingSubjectRenderId,
      points:Object.fromEntries(d.nodes.filter(n=>n.frame?.visible).map(n=>[n.renderId,n.screen])),
      geometry:Object.fromEntries(d.nodes.map(n=>[n.renderId,n.projectionPosition]))};
  });
  const pick=async record=>{
    const point=await page.evaluate(record=>{
      const r=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const n=window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===record&&n.frame?.visible&&n.screen.inFront);
      return n&&[r.left+n.screen.x,r.top+n.screen.y];
    },record);
    assert.ok(point,record);await page.mouse.click(...point);await page.mouse.move(4,4);
  };
  const save=()=>writeFile(join(dir,'frames.json'),JSON.stringify(report,null,2));
  await openProject('newton',{read:true});
  let origin,focused;
  await step('从逐层展开选中《原理》初版，打开正文',async()=>{
    await pick('r:principia');
    if(await button('详情').getAttribute('aria-expanded')!=='true')await button('读正文').click();
    await selected(edition).waitFor();await link.waitFor();await settle(page);
    origin=await scene();
  });
  for(let i=1;i<=2;i++){
    await step('第 '+i+' 次从详情切换到「从观测到出版」',async()=>{
      await link.evaluate(observeSwitch,{subject:id('node-display',subject),count});
      await link.click();
      await page.waitForFunction(()=>window.__switchDone);
      const frames=await page.evaluate(()=>window.__switchFrames);
      const first=frames.find(f=>f.arrived&&f.serial!==null);
      const result={frames,firstPublished:first?.ms,firstTitle:frames.find(f=>f.title)?.ms};
      report.push(result);await save();
      assert.ok(frames.length&&frames.every(f=>f.sameCanvas&&!f.pending),'切换读法期间应保留画布，避免等待全图排布');
      assert.ok(frames.every(f=>!f.arrived||f.serial!==null||f.inert),'发布前旧画面上的操作不应改变新选择');
      assert.ok(first?.subject&&first.title,'目标画面的首帧应有选中记录及其标题');
      assert.ok(!frames.at(-1).inert,'切换完成后画布应能继续操作');
      assert.ok(frames.filter(f=>f.arrived&&f.serial!==null).every(f=>f.subject),'选中记录在过渡中消失');
      assert.ok(frames.at(-1).title&&frames.at(-1).count===count);
      await selected(edition).waitFor();
      await page.getByRole('button',{name:'聚焦',pressed:false,exact:true}).waitFor();
      await settle(page);
    });
    await step('主动聚焦初版，再核对直接关联和多方关系交叉',async()=>{
      await button('聚焦').click();await page.getByText('13 个可见节点',{exact:true}).waitFor();
      await page.getByRole('button',{name:'聚焦',pressed:true,exact:true}).waitFor();
      await settle(page);focused=await scene();
      report.at(-1).crossings=crossings(focused.points,relations);await save();
      assert.ok(report.at(-1).crossings<19,'初版聚焦图的多方关系应减少分支交叉');
    });
    if(i===1)await step('返回原图，恢复逐层展开、原记录和镜头',async()=>{
      await button('返回上一视点').click();
      await link.waitFor();await selected(edition).waitFor();await settle(page);
      const restored=await scene();
      assert.equal(restored.subject,origin.subject);
      assert.deepEqual(restored.camera,origin.camera);
      samePosition(restored.points[origin.subject],origin.points[origin.subject]);
    });
  }
  await step('切换全图，再回到初版聚焦图',async()=>{
    await button('全图').click();
    await page.getByText('69 个可见节点',{exact:true}).waitFor({timeout:20000});
    await settle(page);
    const full=await scene();
    assert.notDeepEqual(full.geometry[focused.subject],focused.geometry[focused.subject]);
    await button('聚焦').click();
    await page.getByText('13 个可见节点',{exact:true}).waitFor();await settle(page);
    assert.deepEqual((await scene()).geometry,focused.geometry);
  });
  await step('单击牛顿只改变选择，保留聚焦图的节点和镜头',async()=>{
    await pick('r:isaac');await selected('艾萨克·牛顿').waitFor();await settle(page);
    const changed=await scene();
    assert.deepEqual(changed.camera,focused.camera);
    assert.deepEqual(changed.geometry,focused.geometry);
    for(const [key,point] of Object.entries(focused.points))samePosition(changed.points[key],point);
  });
  await step('进入编辑，核对作者位置、样式、显隐与关系均未改写',async()=>{
    await button('进入编辑').click();await button('预览').waitFor();await settle(page);
    const editing=await scene(),record=id('node-display','display:principia:isaac');
    assert.ok(editing.geometry[record]);
    assert.notDeepEqual(editing.geometry[record],focused.geometry[record]);
    assert.equal(await button('撤销').isEnabled(),false);
    const saved=await download({page,button,dir},'切换读法后');
    assert.deepEqual(saved,w);
  });
}
