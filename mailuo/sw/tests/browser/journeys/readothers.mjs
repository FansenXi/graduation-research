import assert from 'node:assert/strict';
import {download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const network='从观测到出版',initial='三项发现 · 分类阅读',paper='《原理》从手稿到初版';
  const view=page.getByRole('combobox',{name:'当前视图'}),reader=page.getByRole('region',{name:'记录内容'});
  const input=page.getByLabel('搜索知识对象'),results=page.getByRole('region',{name:'搜索结果'});
  const event='1758 年末再次观测到彗星',prediction='《彗星概要》1705',alias='第一卷为何获准付印';
  const heading=name=>reader.getByRole('heading',{name,exact:true});
  const find=async q=>{
    if(!await input.isVisible())await button('搜索').click();
    await input.fill(q);await results.waitFor();await settle(page);
  };
  const back=button('返回上一视点');
  let original;
  await openProject('newton',{read:true});
  await step('选择从观测到出版，查找并打开 1705 年的预言',async()=>{
    await view.click();await page.keyboard.press('End');await page.keyboard.press('Enter');await settle(page);
    assert.equal(await view.getAttribute('title'),network);
    await find(prediction);
    await results.getByRole('button',{name:new RegExp('^'+prediction)}).first().click();
    await heading(prediction).waitFor();await settle(page);original=await download(ctx,'查找前');
  });
  await step('搜 1758，直接看到后续观测在另一种读法的小事件层',async()=>{
    await find('1758');
    const target=results.getByRole('button',{name:new RegExp('^'+event)});
    assert.equal(await target.count(),1);
    const text=await target.innerText();
    assert.ok(text.includes(initial)&&text.includes('小事件'),'结果应给出其他读法和图层，实际为 '+text);
    assert.ok(await target.isEnabled());
  });
  await step('从搜索结果打开观测，核对正文和读法',async()=>{
    await results.getByRole('button',{name:new RegExp('^'+event)}).click();await settle(page);
    await heading(event).waitFor({timeout:5000});
    assert.equal(await view.getAttribute('title'),initial);
    assert.match(await reader.innerText(),/12 月 25 日/);
    assert.equal(await input.inputValue(),'1758');
    assert.equal(await page.getByRole('tab',{name:'搜索',exact:true}).getAttribute('aria-selected'),'true');
    await results.getByRole('button',{name:new RegExp('^'+event)}).waitFor();
  });
  await step('返回上一视点，回到原来的预言',async()=>{
    await back.click();await heading(prediction).waitFor();await settle(page);
    assert.equal(await view.getAttribute('title'),network);
    assert.equal(await input.inputValue(),prediction);
  });
  await step('输入唯一观测题名，按回车打开，再返回',async()=>{
    await find(event);await input.press('Enter');await heading(event).waitFor({timeout:5000});
    await settle(page);await back.click();await heading(prediction).waitFor();await settle(page);
  });
  await step('同一记录在多层出现时，点记录名折叠和展开位置，不代选任一处',async()=>{
    await find('哈雷');
    const person=results.getByRole('group',{name:'埃德蒙·哈雷',exact:true});
    const label=person.getByText('埃德蒙·哈雷',{exact:true}).first();
    const route=person.getByRole('button',{name:/^埃德蒙·哈雷 · /});
    assert.equal(await route.count(),4);await label.click();assert.equal(await route.count(),0);
    await heading(prediction).waitFor();await label.click();assert.equal(await route.count(),4);
    await route.filter({hasText:'开卷导览'}).click();await heading('埃德蒙·哈雷').waitFor();
  });
  await step('搜索只在另一读法显示的题名，按回车到该处，保留本图的原记录',async()=>{
    await find(alias);
    const target=results.getByRole('button').filter({hasText:paper});
    assert.equal(await target.count(),1);assert.match(await target.innerText(),/《原理》如何成书/);
    await input.press('Enter');await heading(alias).waitFor({timeout:5000});
    assert.equal(await view.getAttribute('title'),paper);
    assert.equal(await input.inputValue(),alias);
    await settle(page);assert.deepEqual(await download(ctx,'查找后'),original);
  });
}
