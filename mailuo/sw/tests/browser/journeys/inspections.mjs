import assert from 'node:assert/strict';
import {readingMap,viewportCount,gravity,printing} from './linked.mjs';

export async function run(context){
  const {page,button,step,openProject}=context;
  const {count,heading,click,center,selected,fullTitle}=readingMap(context);
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const marker=name=>canvas.evaluate((canvas,name)=>{
    const id=[...document.querySelectorAll('.spatial-label')].find(el=>
      el.querySelector('.spatial-label-text')?.textContent===name)?.dataset.renderId;
    const p=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id).screen;
    const rect=canvas.getBoundingClientRect();
    return [rect.left+p.x,rect.top+p.y];
  },name);
  const problems=[];
  await openProject('newton');
  await step('点预览，在逐层展开中点引力',async()=>{
    await button('预览').click();await count(52);await page.waitForTimeout(1250);
    await click(gravity,52);
  });
  await step('打开比较，在画布拉近镜头，保持同一主体',async()=>{
    await button('比较').click();await page.getByLabel('对比对象').waitFor();
    await page.mouse.move(...await center(gravity));
    for(let i=0;i<4;i++){await page.mouse.wheel(0,-110);await page.waitForTimeout(175);}
    await page.waitForTimeout(800);
    await page.getByLabel('对比对象').waitFor();
  });
  await step('关闭比较后轻滚一次，不继承面板内的跨层意图',async()=>{
    await button('返回记录').click();
    await page.mouse.move(...await center(gravity));
    await page.mouse.wheel(0,-25);await page.waitForTimeout(1100);
    if(!await heading(gravity).isVisible())problems.push('关闭比较后一次轻滚误入其他层');
  });
  await step('进入聚焦，在引力上核对十个节点',async()=>{
    if(!await heading(gravity).isVisible())await button('沿来路返回').click();
    await heading(gravity).waitFor();await fullTitle(gravity,'selected');
    assert.ok(await viewportCount(page,52)<52);
    await button('聚焦').click();await selected(gravity,10);
  });
  const details=page.getByRole('region',{name:'关系详情'});
  await step('点引力与彗星预言间的实线',async()=>{
    const [a,b]=[await marker(gravity),await marker('预言彗星再次回归')];
    await page.mouse.click((a[0]+b[0])/2,(a[1]+b[1])/2);
    await details.waitFor();
  });
  await step('直接点垂直通往印刷决定的虚线，查看阅读关联',async()=>{
    const [source,target]=[await marker(gravity),await marker(printing)];
    await page.mouse.click((source[0]+target[0])/2,(source[1]+target[1])/2);
    await page.mouse.move(7,105);await page.waitForTimeout(800);
    const route=page.getByRole('region',{name:'阅读路线'});
    if(await details.isVisible()||!await button('前往 小事件 · '+printing,route).isVisible())
      problems.push('真实关系详情切换到阅读路线时面板丢失');
    await count(10);
  });
  assert.deepEqual(problems,[]);
}
