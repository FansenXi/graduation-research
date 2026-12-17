import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('newton');
  const undo=button('撤销'),view=page.getByRole('combobox',{name:'当前视图'});
  const first=await view.inputValue();
  const firstName=await view.locator('option:checked').innerText();
  const main=page.getByRole('main');
  const count=n=>main.getByText(n+' 个可见节点',{exact:true}).waitFor({timeout:25000});
  const gravity='用引力解释天体运动';
  const selected=page.getByRole('region',{name:'选中节点操作'});
  const reveal=button('显示「小事件」');
  await step('先显示小事件，保留真实可撤销操作',async()=>{
    await reveal.click();await count(14);
    assert.ok(await undo.isEnabled());
  });
  await step('进入全图并按 Ctrl+Z，确认阅读期间不会改写编辑历史',async()=>{
    await button('全图').click();await count(52);
    assert.ok(await undo.isDisabled());
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(1200);
    await count(52);
  });
  await step('退出全图，编辑状态仍有十四个节点，可以正常撤销',async()=>{
    await button('返回编辑').click();await count(14);
    await undo.click();await count(3);await reveal.waitFor();
    await page.waitForTimeout(950);
  });
  await step('在全图点引力，确认当前选择',async()=>{
    await button('全图').click();await count(52);
    await page.waitForTimeout(1200);
    const box=await main.getByText(gravity,{exact:true}).filter({visible:true}).first().boundingBox();
    assert.ok(box);await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await selected.getByRole('heading',{name:gravity,exact:true}).waitFor();
  });
  async function switchWithoutRecord(){
    await view.click();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
    await count(32);
    assert.equal(await view.inputValue(),'view:principia-reading');
    await button('返回编辑').waitFor();
    assert.ok(await undo.isDisabled());
    assert.equal(await selected.isVisible(),false);
    assert.equal(await main.locator('.spatial-label[data-selected="true"]').count(),0);
    await page.getByRole('button',{name:'逐层展开',pressed:true,exact:true}).waitFor();
    assert.ok(await button('沿来路返回').isEnabled());
    assert.ok((await button('沿来路返回').getAttribute('title')).includes(gravity));
    const from=await button('沿来路返回').innerText();
    assert.ok(from.includes(firstName)&&from.includes(gravity),'跨视图的返回目标不应只显示在悬浮提示中');
    for(const name of [firstName,gravity]){
      const target=button('沿来路返回').getByText(name,{exact:true});
      const visible=await target.evaluate(el=>el.clientWidth>0&&el.scrollWidth<=el.clientWidth+1);
      assert.ok(visible,'本次跨视图目的地应显示完整名称 '+name);
    }
    assert.equal(await button('返回上一视点').count(),0);
  }
  await step('换到没有引力记录的视图，仍在预览且不误选其他记录',switchWithoutRecord);
  await step('沿来路返回，恢复全图与引力记录',async()=>{
    await button('沿来路返回').click();
    await count(52);
    assert.equal(await view.inputValue(),first);
    await page.getByRole('button',{name:'全图',pressed:true,exact:true}).waitFor();
    await selected.getByRole('heading',{name:gravity,exact:true}).waitFor();
    assert.equal(await button('返回上一视点').isVisible(),false);
  });
  await step('再次切到《原理》从手稿到初版',switchWithoutRecord);
  await step('跨视图返回编辑，还原最初的三项发现和图层显隐',async()=>{
    await button('返回编辑').click();
    await count(3);await reveal.waitFor();
    assert.equal(await view.inputValue(),first);
    await button('预览').waitFor();
    assert.equal(await selected.isVisible(),false);
    assert.equal(await button('返回上一视点').isVisible(),false);
    assert.ok(await button('重做').isEnabled());
  });
}
