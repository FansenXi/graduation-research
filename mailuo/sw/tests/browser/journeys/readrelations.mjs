import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,openProject,step,button}){
  await openProject('newton',{read:true});
  const reader=page.getByRole('region',{name:'记录内容'});
  const entry='预言彗星再次回归',prediction='1705 年预言彗星回归';
  await step('从书页直接看到记录之间的判断，区分后来的观测和预言',async()=>{
    const book=page.locator('button.spatial-content-badge[data-reading-entry]');
    await book.and(page.getByRole('button',{name:new RegExp(entry)})).click();
    await reader.getByRole('heading',{name:entry,exact:true}).waitFor();
    const link=reader.getByRole('button',{name:/前往 .*1758 年末再次观测到彗星/});
    await link.waitFor();
    assert.match(await link.innerText(),/后来再次观测/);
    await reader.getByRole('button',{name:/前往 .*1705 年预言彗星回归/}).click();
    await reader.getByRole('heading',{name:prediction,exact:true}).waitFor();
    await settle(page);
  });
  await step('打开画布上的具体关系名称，核对两端和证据',async()=>{
    const title='预言与后来的观测';
    const caption=page.locator('button[data-relation-caption]:visible').filter({hasText:title});
    await caption.waitFor();
    assert.equal(await caption.count(),1);
    assert.match(await caption.getAttribute('aria-description')??'',/1758 年末再次观测到彗星/);
    await caption.click();
    const relation=page.getByRole('region',{name:'关系详情'});
    await relation.waitFor();
    const body=await relation.innerText();
    for(const text of [title,prediction,'1758 年末再次观测到彗星','NASA'])assert.ok(body.includes(text),body);
  });
  await step('从阅读工具栏直接搜索标题，输入焦点随面板打开',async()=>{
    const lookup=button('搜索');
    await lookup.click();
    const input=page.getByLabel('搜索知识对象');
    await input.waitFor();
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    await page.keyboard.insertText('白光由不同色光组成');
    const results=page.getByRole('region',{name:'搜索结果'});
    await results.getByRole('button').first().click();
    await reader.getByRole('heading',{name:'白光由不同色光组成',exact:true}).waitFor();
  });
}
