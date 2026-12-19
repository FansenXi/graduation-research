import {chooseCommand} from '../authoring/menus.mjs';
// Save a two-page source, check the actual text through the catalog, then
// verify that reading the pages did not silently create or modify a version.
import assert from 'node:assert/strict';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step,openProject}=ctx;
  const title='《观测手记》',version='虚构手记节录';
  const pages=[['第 3 页','周芷与陆可分别记录了两次月食'],['附录 A','附图 1\n观测地点与时间']];
  const entry=page.locator('details').filter({has:page.getByText(title,{exact:true}).and(page.locator('summary'))});
  const summary=entry.getByText(version+' · 共 2 页',{exact:true});
  const select=entry.getByRole('combobox',{name:version+'的页面'});
  await openProject('demo');
  await step('在来源目录添加《观测手记》，录入两页文字',async()=>{
    await chooseCommand(button,'资料','管理来源');
    await page.getByLabel('来源标题',{exact:true}).fill(title);
    await button('创建来源').click();
    await entry.locator('summary').first().click();
    await button('添加正文版本',entry).click();
    await entry.getByLabel('版本名称',{exact:true}).fill(version);
    for(const [name,text] of pages){
      await button('添加页面',entry).click();
      await entry.getByLabel('页面名称',{exact:true}).last().fill(name);
      await entry.getByLabel('正文',{exact:true}).last().fill(text);
    }
    await button('保存正文版本',entry).click();
    await summary.waitFor();
  });
  const saved=await download(ctx,'保存后');
  assert.deepEqual(saved.sourceVersions.at(-1).pages.map(p=>[p.label,p.text]),pages);
  await step('展开已保存的版本，核对首页页名和原句',async()=>{
    await button('关闭项目文件').click();
    await summary.click();
    await entry.getByText(pages[0][1],{exact:true}).waitFor();
    assert.equal(await select.locator('option:checked').textContent(),pages[0][0]);
  });
  await step('切换到附录，仅显示本页，保留正文换行',async()=>{
    await select.selectOption({label:pages[1][0]});
    assert.equal(await entry.getByText(pages[1][1],{exact:true}).textContent(),pages[1][1]);
    assert.equal(await entry.getByText(pages[0][1],{exact:true}).count(),0);
  });
  await step('收起再展开同一版，核对阅读页和下载的项目内容',async()=>{
    await summary.click();
    await select.waitFor({state:'detached'});
    await summary.click();
    await entry.getByText(pages[1][1],{exact:true}).waitFor();
    assert.ok(await button('下载副本').isEnabled(),'浏览页码不应产生编辑草稿');
    assert.deepEqual(await download(ctx,'查阅后'),saved);
    await button('关闭项目文件').click();
  });
  await step('填写新来源再切换页码，保留未提交输入和下载保护',async()=>{
    const field=page.getByLabel('来源标题',{exact:true});
    await field.fill('待补资料');
    await select.selectOption({label:pages[0][0]});
    assert.equal(await field.inputValue(),'待补资料');
    assert.ok(await button('下载副本').isDisabled());
  });
}
