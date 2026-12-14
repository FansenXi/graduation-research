// Reproduce a new author's plan from the home screen. Measure the intended
// destination BEFORE choosing the source, then click that exact screen point.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,dir}=ctx;
  const main=page.getByRole('main');
  const origin='周六环湖骑行',prep='出发前准备',rest='途中停靠',tire='检查胎压',meet='南门 8 点集合';
  const label=name=>main.locator('.spatial-label:visible').filter({hasText:name}).first();
  const ready=page.getByText('请选择起点。',{exact:true});
  const point=async name=>label(name).evaluate(el=>{
    const node=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===el.dataset.renderId);
    const canvas=document.querySelector('.spatial-canvas-host canvas').getBoundingClientRect();
    return [canvas.left+node.screen.x,canvas.top+node.screen.y];
  });
  await step('新建项目，输入周六环湖骑行',async()=>{
    await button('新建项目').click();
    await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(origin);
    await page.keyboard.press('Enter');
    await label(origin).waitFor();
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);
  });
  await step('在空白处连续添加六个节点，进入连线模式',async()=>{
    await button('画布建点').click();
    const box=await main.locator('canvas:visible').first().boundingBox();
    for(const name of [prep,rest,tire,meet,'东岸 10 公里','补水 10 分钟']){
      await page.mouse.click(box.x+box.width*.22,box.y+box.height*.37);
      await page.getByRole('textbox',{name:'节点名称'}).fill(name);
      await page.keyboard.press('Enter');
      await label(name).waitFor();
      await settle(page);
    }
    await page.keyboard.press('Escape');
    await button('连线').click();
    await ready.waitFor();
  });
  const edges=[[origin,prep],[origin,rest],[prep,tire],[prep,meet]];
  const checks=[];
  for(const [a,b] of edges){
    const target=await point(b);
    const obstacle=()=>page.evaluate(([x,y])=>{
      const el=document.elementFromPoint(x,y);
      return el?.closest('[aria-label="连线工具"]')?el.textContent:null;
    },target);
    const before=await obstacle();
    await step('选起点「'+a+'」，保留「'+b+'」原来的落点',async()=>{
      await page.mouse.click(...await point(a));
      await page.getByText('起点：'+a,{exact:true}).waitFor();
    });
    await step('点击原位置的「'+b+'」',async()=>{
      const after=await obstacle();
      checks.push({a,b,target,before,after});
      await writeFile(join(dir,'points.json'),JSON.stringify(checks,null,2));
      await page.mouse.click(...target);
      assert.equal(before,null);
      assert.equal(after,null,'连线工具挡住了「'+b+'」');
      await ready.waitFor({timeout:5000});
      await settle(page);
    });
  }
  await step('下载副本，核对四条关系的端点和方向',async()=>{
    await button('退出连线').click();
    const w=await download(ctx,'骑行计划');
    assert.equal(w.relations.length,edges.length);
    const id=name=>w.records.find(r=>r.fields.name===name).id;
    for(const [a,b] of edges)assert.ok(w.relations.some(r=>
      r.roles.source?.[0]===id(a)&&r.roles.target?.[0]===id(b)),a+' → '+b);
  });
}
