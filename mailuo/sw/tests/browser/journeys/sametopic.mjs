import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,step,button,openProject}){
  const views=page.getByRole('combobox',{name:'当前视图'});
  const layer=name=>page.locator('.canvas-status-layer strong').filter({hasText:name});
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
    await layer('开卷 · 牛顿时代的三个问题').waitFor();
    assert.equal(await views.getAttribute('title'),'《原理》从手稿到初版');
    await settle(page);
  });
  await step('搜索底稿上的手迹，从成书层进入同一主题的另一层',async()=>{
    await button('层级').click();
    await page.getByLabel('搜索知识对象').fill(label);
    const results=page.getByRole('region',{name:'搜索结果'});
    const first=results.getByRole('button').first();
    await first.waitFor();
    const record=results.getByRole('group',{name:label,exact:true});
    assert.ok((await record.innerText()).startsWith(label));
    assert.equal(await record.getByRole('button').count(),2);
    assert.equal(await first.getAttribute('aria-label'),await record.getByRole('button').first().getAttribute('aria-label'),
      '完整题名应排在正文提及之前');
    assert.ok((await first.innerText()).startsWith(source));
    await first.click();
    await layer(source).waitFor();
    await heading.waitFor();
    await route.waitFor();
    assert.ok((await route.innerText()).includes(target));
    assert.match(await route.innerText(),/同一主题的另一层/);
  });
  await step('换层后保留原主题',async()=>{
    await route.click();
    await layer(target).waitFor();
    await heading.waitFor();
  });
  await step('沿来路返回原层，仍是同一主题',async()=>{
    await button('沿来路返回').click();
    await layer(source).waitFor();
    await heading.waitFor();
  });
}
