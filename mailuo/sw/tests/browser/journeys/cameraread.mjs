// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs cameraread /absolute/evidence 1024
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';
export async function run({page,step,button,openProject,dir}){
  const camera=()=>page.evaluate(()=>window.__spatialDebug.snapshot().camera);
  const observe={};
  await openProject('newton',{read:true});
  const id=new URL(page.url()).searchParams.get('project-session');
  await step('无选择时调整阅读镜头并打开详情，再从首页续开',async()=>{
    const details=button('详情');if(await details.getAttribute('aria-expanded')!=='true')await details.click();
    const before=await camera(),host=await page.locator('.spatial-canvas-host').boundingBox();
    await page.mouse.move(host.x+host.width*.5,host.y+host.height*.8);await page.mouse.wheel(0,-50);
    await page.waitForTimeout(700);await settle(page);observe.unselectedBefore=await camera();
    assert.notEqual(observe.unselectedBefore.zoom,before.zoom,'滚轮应调整镜头');
    const status=await page.locator('.canvas-status').innerText();
    await button('返回工作区首页').click();
    const leave=button('返回首页');await leave.or(button('新建项目')).first().waitFor();if(await leave.isVisible())await leave.click();
    await page.locator('.project-row__open[href*="'+id+'"]').click();
    await page.locator('canvas:visible').first().waitFor();await page.waitForTimeout(900);await settle(page);
    observe.unselectedAfter=await camera();
    assert.equal(await details.getAttribute('aria-expanded'),'true');
    assert.equal((await page.locator('.canvas-status').innerText()).split('\n')[0],status.split('\n')[0]);
    for(const key of ['distance','yaw','pitch','fitDistance','zoom','readingDepth']){
      if(observe.unselectedBefore[key]===undefined){assert.equal(observe.unselectedAfter[key],undefined);continue;}
      assert.ok(Math.abs(observe.unselectedBefore[key]-observe.unselectedAfter[key])<.05,key);
    }
  });
  await step('在分层阅读中选择人物并记录镜头',async()=>{
    await page.getByRole('button',{name:'逐层展开',pressed:true}).waitFor();
    if(await button('详情').getAttribute('aria-expanded')!=='true')await button('详情').click();
    const marker=async id=>await page.evaluate(id=>{
      const r=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const n=window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===id&&n.frame?.visible&&n.screen.inFront&&n.screen.x>=0&&n.screen.x<r.width&&n.screen.y>=0&&n.screen.y<r.height);
      return n&&[r.left+n.screen.x,r.top+n.screen.y];
    },id);
    const gravity=await marker('guide:gravity');assert.ok(gravity);await page.mouse.click(...gravity);
    await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name:'用引力解释天体运动',exact:true}).waitFor();
    const point=await marker('r:isaac');assert.ok(point);await page.mouse.click(...point);
    await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name:'艾萨克·牛顿',exact:true}).waitFor();
    await settle(page);observe.before=await camera();
  });
  await step('首页续开后恢复阅读层深与所选人物',async()=>{
    await button('返回工作区首页').click();
    const leave=button('返回首页');await leave.or(button('新建项目')).first().waitFor();if(await leave.isVisible())await leave.click();
    await page.locator('.project-row__open[href*="'+id+'"]').click();
    await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name:'艾萨克·牛顿',exact:true}).waitFor({timeout:30000});
    await settle(page);observe.after=await camera();
    for(const key of ['distance','yaw','pitch','fitDistance','zoom','readingDepth']){
      if(observe.before[key]===undefined){assert.equal(observe.after[key],undefined);continue;}
      assert.ok(Math.abs(observe.before[key]-observe.after[key])<.05,`${key}: ${observe.before[key]} != ${observe.after[key]}`);
    }
    observe.before.target.forEach((v,i)=>assert.ok(Math.abs(v-observe.after.target[i])<.05));
    await writeFile(join(dir,'geometry.json'),JSON.stringify(observe,null,2));
  });
}
