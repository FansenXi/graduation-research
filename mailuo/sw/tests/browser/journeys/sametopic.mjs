import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,step,button,openProject}){
  const views=page.getByRole('combobox',{name:'当前视图'});
  const layer=page.locator('.canvas-status-layer strong');
  const label='底稿上的手迹',source='《原理》如何成书',target='手稿上的三种手迹';
  const heading=page.getByRole('region',{name:'记录内容'}).getByRole('heading',{name:label,exact:true});
  const route=button('前往 '+target+' · '+label);
  await openProject('newton',{read:true});
  await step('从右上角换到手稿与初版，核对视图和起点',async()=>{
    assert.match(await page.locator('.view-picker').innerText(),/切换读法/);
    assert.equal(await views.getAttribute('title'),'三项发现 · 分类阅读');
    await views.click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await layer.getByText(source,{exact:true}).waitFor();
    assert.equal(await views.getAttribute('title'),'《原理》从手稿到初版');
    await settle(page);
  });
  await step('点画布上的手迹，查看同一主题的另一层',async()=>{
    const labelOnPage=page.locator('.spatial-label[data-visible=true]').filter({has:page.getByText(label,{exact:true})}).first();
    await labelOnPage.waitFor();
    const box=await labelOnPage.boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    if(await button('详情').getAttribute('aria-expanded')!=='true')await button('详情').click();
    await heading.waitFor();
    await route.waitFor();
    assert.ok((await route.innerText()).includes(target));
    assert.match(await route.innerText(),/同一主题的另一层/);
  });
  await step('换层后保留原主题',async()=>{
    await route.click();
    await layer.getByText(target,{exact:true}).waitFor();
    await heading.waitFor();
  });
  await step('沿来路返回原层，仍是同一主题',async()=>{
    await button('沿来路返回').click();
    await layer.getByText(source,{exact:true}).waitFor();
    await heading.waitFor();
  });
}
