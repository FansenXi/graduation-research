import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject,dir}=ctx;
  const ms='《原理》付印手稿',edition='《原理》1687 初版',scribe='汉弗莱·牛顿';
  const reader=page.getByRole('region',{name:'记录内容'});
  const compare=page.getByRole('region',{name:'关联比较'});
  const body=compare.locator('.ob-content'),partner=compare.locator('.ob-partner');
  const primary=compare.locator('.ob-group').filter({has:page.locator('summary',{hasText:'仅 '+ms})});
  const evidence=primary.locator('.ob-row').filter({hasText:scribe}).locator('.ob-evidence');
  const header=reader.getByRole('heading',{name:ms,exact:true});
  const home=async()=>{
    await button('返回工作区首页').click();const leave=button('返回首页');
    await leave.or(button('新建项目')).first().waitFor();if(await leave.isVisible())await leave.click();
    await button('新建项目').waitFor();
  };
  const position=()=>body.evaluate(el=>({
    y:el.scrollTop,height:el.clientHeight,total:el.scrollHeight,
    groups:Array.from(el.querySelectorAll('.ob-group'),g=>g.open),
    opened:Array.from(el.querySelectorAll('.ob-row:has(.ob-evidence[open])'),r=>r.getAttribute('data-comparison-record')),
  }));
  let before,baseline,id;
  await openProject('newton',{read:true});
  await step('查找付印手稿，展开与初版的比较',async()=>{
    id=new URL(page.url()).searchParams.get('project-session');assert.ok(id);
    baseline=await download(ctx,'比较前');
    await button('搜索').click();await page.getByLabel('搜索知识对象').fill(ms);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button').first().click();
    await header.waitFor();await button('比较').click();
    await compare.locator('.ob-choices button').filter({has:page.getByText(edition,{exact:true})}).click();
    await partner.filter({hasText:edition}).waitFor();await settle(page);
  });
  await step('点共同关联中的人名展开证据，保留两侧记录和当前比较',async()=>{
    const name='埃德蒙·哈雷';
    const row=compare.locator('.ob-row').filter({has:page.getByText(name,{exact:true})});
    const label=row.getByText(name,{exact:true});
    await label.click();await row.locator('.ob-evidence[open]').waitFor();
    assert.equal(await partner.isVisible(),true);
    assert.match(await row.innerText(),/付印|印刷|校勘/);
    assert.equal(await button('定位 '+name,row).isVisible(),true);
  });
  await step('展开手稿独有的关联，读汉弗莱的誊写证据',async()=>{
    await compare.locator('.ob-evidence[open] > summary').getByText('埃德蒙·哈雷',{exact:true}).click();
    await primary.locator(':scope > summary').click();
    await evidence.locator(':scope > summary').click();
    const rect=await body.boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height*0.75);
    await page.mouse.wheel(0,515);await settle(page);
    assert.match(await evidence.innerText(),/誊/);
    before=await position();assert.ok(before.y>50,JSON.stringify(before));
    assert.equal(before.opened.length,1);
    await writeFile(join(dir,'before.json'),JSON.stringify(before,null,2));
  });
  const reopen=async()=>{await page.locator('.project-row__open[href*="'+id+'"]').click();
    await button('下载副本').waitFor({timeout:30000});
    await header.or(partner).first().waitFor({timeout:30000});await settle(page);};
  await step('从首页找到刚才的本机稿件',home);
  await step('另建一个项目，不应带入先前的比较对象或笔记归属',async()=>{
    await button('新建项目').click();await button('从大纲建图').waitFor();
    assert.equal(await compare.count(),0);
    assert.equal(await header.count(),0);
    assert.notEqual(new URL(page.url()).searchParams.get('project-session'),id);
    await home();
  });
  await step('继续阅读，两份材料、展开项和滚动位置都还在',async()=>{
    await reopen();
    assert.ok(await partner.isVisible(),'应继续比较两条记录');
    assert.match(await partner.innerText(),/1687 初版/);
    const after=await position();
    await writeFile(join(dir,'after.json'),JSON.stringify(after,null,2));
    assert.deepEqual(after.groups,before.groups);assert.deepEqual(after.opened,before.opened);
    assert.ok(Math.abs(before.y-after.y)<2,JSON.stringify({before,after}));
    assert.match(await evidence.innerText(),/誊/);
    assert.match(await evidence.locator(':scope > summary').innerText(),/誊/);
  });
  await step('退出比较后再从首页重开，停在手稿，不再强行展开比较',async()=>{
    await button('返回记录',compare).click();await header.waitFor();await home();await reopen();
    await header.waitFor();assert.equal(await compare.count(),0);
    assert.deepEqual(await download(ctx,'比较后'),baseline);
  });
}
