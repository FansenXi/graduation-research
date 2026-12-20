import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('demo');
  const details=page.getByRole('region',{name:'关系详情'});
  const edit=page.getByRole('dialog',{name:'编辑判断',exact:true});
  const pick=page.getByLabel('选择要编辑的判断');
  const row=label=>details.locator('details').filter({has:page.locator('summary').filter({hasText:label})});
  const teaching=row('师生');
  const summary=teaching.locator('summary');
  const editAction=page.locator('.properties-head').getByText('编辑',{exact:true});
  const checkTeaching=async()=>{
    await edit.waitFor();
    assert.equal(await edit.getByLabel('简述').inputValue(),'讲授天文学');
    assert.match(await edit.getByLabel('角色分配').locator('option:checked').innerText(),/老师 · 陈冬/);
  };
  await step('点开 3 条判断，展开师生',async()=>{
    await page.getByRole('button',{name:/查看 3 条判断/}).click();
    await summary.click();await button('编辑判断',teaching).waitFor();
  });
  await step('点属性栏右上角的编辑，直接核对师生',async()=>{
    await editAction.click();
    await checkTeaching();
    assert.ok(await details.isVisible());
  });
  await step('取消后仍能看到师生的角色和来源',async()=>{
    await button('取消',edit).click();await edit.waitFor({state:'hidden'});
    await button('编辑判断',teaching).waitFor();
    assert.match(await teaching.innerText(),/来往书信汇编/);
    assert.equal(await page.getByText('建立关系',{exact:true}).isVisible(),false);
  });
  await step('再展开通信，两个条目同时展开时不自动代选',async()=>{
    await row('通信').locator('summary').click();
    await pick.waitFor();
    assert.equal(await pick.inputValue(),'');
    assert.equal(await pick.locator('option:enabled').count(),3);
  });
  await step('从编辑下拉框选择师生，修改简述并保存',async()=>{
    const value=await pick.locator('option').filter({hasText:'师生'}).getAttribute('value');
    await pick.selectOption(value);
    await checkTeaching();
    await edit.getByLabel('简述').fill('师生书信研读');
    await button('保存更改',edit).click();
    await edit.waitFor({state:'hidden'});
    await summary.filter({hasText:'师生书信研读'}).waitFor();
    for(const label of ['师生','通信'])await button('编辑判断',row(label)).waitFor();
  });
  await step('撤销只恢复师生内容，再关闭重开关系，核对无残留选择',async()=>{
    await button('撤销').click();
    await summary.filter({hasText:'讲授天文学'}).waitFor();
    await button('关闭关系详情',details).click();await details.waitFor({state:'hidden'});
    await page.getByRole('button',{name:/查看 3 条判断/}).click();
    await pick.waitFor();
    assert.equal(await pick.inputValue(),'');
  });
}
