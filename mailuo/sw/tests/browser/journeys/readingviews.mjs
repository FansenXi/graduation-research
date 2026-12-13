import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('newton');
  const undo=button('撤销'),view=page.getByRole('combobox',{name:'当前视图'});
  const first=await view.inputValue();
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
  await step('用视图菜单切到下一张图，检查选择和返回入口没有串入',async()=>{
    await view.click();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
    await page.waitForTimeout(1500);
    assert.notEqual(await view.inputValue(),first);
    await button('返回编辑').waitFor({state:'hidden'});
    assert.equal(await selected.isVisible(),false);
    assert.equal(await button('返回上一视点').isVisible(),false);
  });
  await step('通过菜单回到三项发现，确认原始显示范围',async()=>{
    await view.click();await page.keyboard.press('Home');await page.keyboard.press('Enter');
    await count(3);await page.waitForTimeout(1000);
    assert.equal(await view.inputValue(),first);
    await button('预览').waitFor();
    assert.equal(await selected.isVisible(),false);
  });
}
