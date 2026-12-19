import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';

export async function run({page,openProject,step,button,dir}){
  const edition='《原理》1687 初版',manuscript='《原理》付印手稿';
  const reader=page.getByRole('region',{name:'记录内容'});
  const heading=name=>reader.getByRole('heading',{name,exact:true});
  const home=async()=>{await button('返回工作区首页').click();const leave=button('返回首页');
    await leave.or(button('新建项目')).first().waitFor();if(await leave.isVisible())await leave.click();};
  const resume=async id=>{await page.locator('.project-row__open[href*="'+id+'"]').click();await heading(manuscript).waitFor({timeout:30000});await settle(page);};
  const pick=async id=>{const point=await page.evaluate(id=>{const host=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
    const n=window.__spatialDebug.diagnose().nodes.find(n=>n.entityId===id&&n.frame?.visible&&n.screen.inFront);
    return n&&[host.x+n.screen.x,host.y+n.screen.y];},id);assert.ok(point,id);await page.mouse.click(...point);await page.mouse.move(5,105);};
  const scene=()=>page.evaluate(()=>{const d=window.__spatialDebug.diagnose(),c=window.__spatialDebug.snapshot().camera;
    return {camera:c,nodes:d.nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>({id:n.renderId,x:n.screen.x,y:n.screen.y})).sort((a,b)=>a.id.localeCompare(b.id))};});
  const same=(a,b)=>{assert.deepEqual(a.nodes.map(n=>n.id),b.nodes.map(n=>n.id));
    for(const [i,n] of a.nodes.entries())assert.ok(Math.hypot(n.x-b.nodes[i].x,n.y-b.nodes[i].y)<1.5,JSON.stringify([n,b.nodes[i]]));
    for(const k of ['distance','yaw','pitch','zoom','fitDistance'])assert.ok(Math.abs(a.camera[k]-b.camera[k])<.05,k);};
  await openProject('newton',{read:true});const id=new URL(page.url()).searchParams.get('project-session');
  await step('选中初版并打开正文',async()=>{await pick('r:principia');if(await button('详情').getAttribute('aria-expanded')!=='true')await button('读正文').click();await heading(edition).waitFor();});
  await step('沿正文切换两次读法',async()=>{
    await button('在「从观测到出版」中查看 · 《原理》：写作与付印').click();await settle(page);
    await button('在「《原理》从手稿到初版」中查看 · 皇家学会决定印刷').click();await settle(page);
    assert.equal((await scene()).nodes.length,4);
    assert.equal(await button('聚焦').getAttribute('aria-pressed'),'false');
  });
  await step('聚焦初版，收窄到手稿与初版',async()=>{
    await button('聚焦').click();await settle(page);
    assert.equal((await scene()).nodes.length,2);
  });
  let before;
  await step('单击手稿并保存笔记',async()=>{await pick('r:ms69');await heading(manuscript).waitFor();
    await button('写笔记',reader).click();const writing=page.getByRole('dialog',{name:'主题写作'});
    await writing.getByLabel('主题笔记',{exact:true}).fill('续读：核对付印手稿。');await button('保存笔记',writing).click();
    await writing.getByText('已存本机',{exact:true}).waitFor();await button('关闭',writing).click();await settle(page);before=await scene();
    assert.equal(before.nodes.length,2);await writeFile(join(dir,'before.json'),JSON.stringify(before,null,2));
  });
  await step('回首页从最近项目续读',async()=>{await home();await resume(id);assert.ok(await reader.getByText('续读：核对付印手稿。').isVisible());
    const after=await scene();same(before,after);await writeFile(join(dir,'after.json'),JSON.stringify(after,null,2));
    assert.ok(await button('返回上一视点').isVisible());
  });
  await step('跨视图续开后返回，恢复历史视点的焦点',async()=>{
    await button('在「从观测到出版」中查看 · 《原理》：写作与付印').click();await heading(manuscript).waitFor();await settle(page);
    await home();await resume(id);await button('返回上一视点').click();await heading(manuscript).waitFor();await settle(page);
    same(before,await scene());
  });
  await step('再次点击聚焦当前手稿并沿来路返回',async()=>{await button('聚焦').click();await settle(page);const focused=await scene();assert.equal(focused.nodes.length,4);
    await button('返回上一视点').click();await heading(manuscript).waitFor();await settle(page);same(before,await scene());
    await button('返回上一视点').click();await heading(edition).waitFor();await settle(page);});
  await step('单击只选择，双击才居中',async()=>{
    const a=await scene();await pick('r:ms69');await heading(manuscript).waitFor();await settle(page);const single=await scene();
    same(a,single);
    const point=await page.evaluate(()=>{const r=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const n=window.__spatialDebug.diagnose().nodes.find(n=>n.entityId==='r:ms69'&&n.frame?.visible&&n.screen.inFront);return [r.x+n.screen.x,r.y+n.screen.y];});
    await page.mouse.dblclick(...point);await settle(page);const double=await scene();assert.equal(double.nodes.length,4);
    assert.ok(Math.abs(single.camera.distance-double.camera.distance)<.05);
    await button('返回上一视点').click();await heading(edition).waitFor();await settle(page);
  });
  await step('窄窗口保存并恢复',async()=>{await page.setViewportSize({width:320,height:768});await page.waitForTimeout(900);await settle(page);
    const a=await scene();await home();await page.locator('.project-row__open[href*="'+id+'"]').click();await heading(edition).waitFor({timeout:30000});await settle(page);same(a,await scene());});
  await step('沿保存的跨视图来路继续返回',async()=>{
    await page.setViewportSize({width:1024,height:768});await page.waitForTimeout(500);
    await button('返回上一视点').click();await heading(edition).waitFor();await settle(page);
    assert.equal(await page.getByRole('combobox',{name:'当前视图'}).getAttribute('title'),'从观测到出版');
    await button('返回上一视点').click();await heading(edition).waitFor();await settle(page);
    assert.equal(await page.getByRole('combobox',{name:'当前视图'}).getAttribute('title'),'三项发现 · 分类阅读');
  });
  await step('彗星概要中选择 1758，重新聚焦后一次返回',async()=>{
    await button('搜索').click();await page.getByLabel('搜索知识对象').fill('《彗星概要》1705');
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button').first().click();
    await heading('《彗星概要》1705').waitFor();await button('聚焦').click();await settle(page);
    await button('适配视图').click();await settle(page);await pick('event:comet-return');await heading('1758 年末再次观测到彗星').waitFor();await settle(page);
    const prior=await scene();await button('聚焦').click();await settle(page);const focused=await scene();
    assert.notDeepEqual(prior.nodes.map(n=>n.id),focused.nodes.map(n=>n.id));
    await button('返回上一视点').click();await heading('1758 年末再次观测到彗星').waitFor();await settle(page);
    same(prior,await scene());
  });
  await step('失效的焦点与足迹安全降级',async()=>{
    await home();await page.evaluate(id=>{const key='mailuo.work-location.v1:'+id,value=JSON.parse(localStorage.getItem(key));
      value.readingResume={focus:{displayId:'missing',recordId:'missing'},visits:[{viewId:'missing'}]};localStorage.setItem(key,JSON.stringify(value));},id);
    await page.locator('.project-row__open[href*="'+id+'"]').click();await heading('1758 年末再次观测到彗星').waitFor({timeout:30000});await settle(page);
    assert.equal(await button('返回上一视点').count(),0);
  });
  await step('无存储权限时仍能打开项目',async()=>{
    await home();await page.evaluate(()=>{Storage.prototype.getItem=function(){throw Error('denied');};Storage.prototype.setItem=function(){throw Error('denied');};});
    await page.locator('.project-row__open[href*="'+id+'"]').click();await page.locator('canvas:visible').first().waitFor({timeout:30000});
  });
}
