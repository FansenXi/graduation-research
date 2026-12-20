import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,step,button,openProject}){
  const view=page.getByRole('combobox',{name:'当前视图'});
  const input=page.getByLabel('搜索知识对象');
  const results=page.getByRole('region',{name:'搜索结果'});
  const details=page.getByRole('region',{name:'记录内容'});
  const original='1686 年呈交与印刷决定',alias='第一卷为何获准付印';
  const work='《原理》如何成书',decision='皇家学会决定印刷';
  const at=location=>results.getByRole('button',{name:new RegExp('^'+original+'.*'+location)});
  async function query(value){
    await input.fill(value);await results.waitFor();
    await results.getByRole('status').waitFor();
  }
  await openProject('newton',{read:true});
  await step('切到手稿读法并搜哈雷，检查同一人的多个去处',async()=>{
    await view.selectOption({label:'《原理》从手稿到初版'});await settle(page);
    if(!await input.isVisible())await button('层级').click();
    await query('哈雷');
    const halley=results.getByRole('button',{name:/^埃德蒙·哈雷/});
    assert.equal(await halley.count(),2);
    assert.match(await halley.first().innerText(),/手稿上的三种手迹/);
  });
  let offered;
  await step('用记录名缩小范围，核对两个图层的位置',async()=>{
    await query(original);assert.equal(await results.getByRole('button').count(),2);
    offered=await at(work).innerText();console.log({offered});
    assert.ok(await at(decision).isVisible());
  });
  await step('点击成书一层，核对读到的标题',async()=>{
    await at(work).click();await settle(page);
    if(!await details.isVisible())await button('详情').click();
    await details.getByRole('heading',{level:2,name:alias,exact:true}).waitFor();
    assert.equal(await at(work).getAttribute('aria-pressed'),'true');
  });
  await step('直接输入图上的标题，也能找回同一项和另一个位置',async()=>{
    await query(alias);
    console.log('命中',await results.innerText());
    assert.ok(offered.includes(alias),'点击前应看得到目标标题');
    assert.equal(await results.getByRole('button').count(),2);
    assert.equal(await results.getByText(original,{exact:true}).count(),1);
    assert.match(await results.getByRole('status').innerText(),/1 条记录/);
    assert.equal(await at(work).getAttribute('aria-pressed'),'true');
  });
  await step('选择同一记录的另一处，标题和图层应跟随所选位置',async()=>{
    await at(decision).click();await settle(page);
    await details.getByRole('heading',{level:2,name:original,exact:true}).waitFor();
    assert.equal(await at(decision).getAttribute('aria-pressed'),'true');
    assert.equal(await at(work).getAttribute('aria-pressed'),'false');
  });
  await step('记录名指向两处时，按回车保留选择，不能擅自换层',async()=>{
    await query(original);await input.press('Enter');
    await page.getByText('请选择搜索结果中的具体显示。',{exact:true}).waitFor();
    assert.equal(await at(decision).getAttribute('aria-pressed'),'true');
  });
  await step('输入唯一的图面标题并回车，返回对应的位置',async()=>{
    await query(alias);await input.press('Enter');await settle(page);
    await details.getByRole('heading',{level:2,name:alias,exact:true}).waitFor({timeout:4500});
    assert.equal(await at(work).getAttribute('aria-pressed'),'true');
  });
}
