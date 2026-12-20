import {clickParticipant} from './semantic-inspector.mjs';
import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}) {
  await openProject('demo');
  const badge=count=>page.getByRole('button',{name:new RegExp('查看 '+count+' 条判断')});
  const panel=page.getByRole('region',{name:'关系详情'});
  const add=page.getByRole('dialog',{name:'再加一种关系'});
  const save=button('确认添加',add);
  const type=add.getByLabel('判断类型');
  const roles=add.getByLabel('角色分配');

  await step('沿已有连线从叶宁连向陈冬，核对原来的师生方向',async()=>{
    await button('连线').click();
    await clickParticipant(page,'叶宁');
    await page.getByText('起点：叶宁',{exact:true}).waitFor();
    await clickParticipant(page,'陈冬');
    const dialog=add;
    await dialog.waitFor();
    assert.match(await dialog.innerText(),/老师\s+陈冬/);
  });
  await step('直接进入补充关系，尚未做出任何选择时不能保存',async()=>{
    assert.equal(await page.getByRole('dialog',{name:'选择关系'}).count(),0);
    await add.waitFor();
    assert.equal(await type.inputValue(),'','新增时已自动代选类型');
    assert.ok(await save.isDisabled());
    assert.ok(!await roles.isVisible());
  });
  await step('选择师生，未确定谁是老师时不能保存',async()=>{
    await type.selectOption({label:'师生'});
    assert.equal(await roles.locator('option:checked').innerText(),'选择角色分配');
    assert.ok(await save.isDisabled());
  });
  await step('明确选择相反方向，核对其他类型没有继承这次角色选择',async()=>{
    await roles.selectOption({label:'老师 · 叶宁　/　学生 · 陈冬'});
    await type.selectOption({label:'通信'});
    assert.ok(await save.isDisabled());
    await type.selectOption({label:'师生'});
    assert.equal(await roles.locator('option:checked').innerText(),'老师 · 叶宁　/　学生 · 陈冬');
    await add.getByLabel('简述').fill('反向授课记录');
    await add.getByLabel('来源',{exact:true}).selectOption({label:'来往书信汇编'});
    assert.ok(await save.isEnabled());
  });
  await step('保存明确选择的方向，两条师生语义分别保留',async()=>{
    await save.click();await badge(4).waitFor();
    assert.match(await badge(4).getAttribute('aria-description'),/叶宁 · 通信/);
    assert.equal(await badge(4).getAttribute('aria-pressed'),'true');
    assert.match(await badge(4).textContent(),/师生 × 2/);
    const rows=panel.locator('summary').filter({hasText:'师生'});
    assert.equal(await rows.count(),2);
    assert.match(await rows.filter({hasText:'讲授天文学'}).innerText(),/老师\s*陈冬/);
    assert.match(await rows.filter({hasText:'反向授课记录'}).innerText(),/老师\s*叶宁/);
  });
  await step('切到人物层，确认保存的授课方向和来源',async()=>{
    await button('选择「人物」').click();
    await panel.waitFor({state:'hidden'});await badge(4).click();
    const detail=panel.locator('details').filter({hasText:'反向授课记录'});
    await detail.locator('summary').click();
    await button('编辑判断',detail).waitFor();
    assert.match(await detail.innerText(),/来往书信汇编/);
  });
  await step('撤销后仅保留原来的师生关系',async()=>{
    await button('撤销').click();
    await badge(3).waitFor();
    assert.equal(await panel.locator('summary').filter({hasText:'师生'}).count(),1);
    assert.match(await panel.innerText(),/老师\s*陈冬/);
  });
  await step('从详情添加也不能代选语义，取消后没有新增记录',async()=>{
    await button('再加一种关系',panel).click();await add.waitFor();
    assert.equal(await type.inputValue(),'');
    assert.ok(await save.isDisabled());
    await button('取消',add).click();await add.waitFor({state:'hidden'});
    await badge(3).waitFor();
  });
}
