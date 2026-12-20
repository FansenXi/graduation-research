import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {join} from 'node:path';

export async function run({page,step,button,openProject,dir}){
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const within=async locator=>{
    const box=await locator.boundingBox(),dock=await page.locator('.properties-dock').boundingBox();
    assert.ok(box&&dock&&box.x>=dock.x-1&&box.x+box.width<=dock.x+dock.width+1&&
      box.y>=dock.y-1&&box.y+box.height<=dock.y+dock.height+1,'操作应完整显示在属性栏内');
  };
  await openProject('demo');
  await step('打开关系表单并检查窄窗口中的操作',async()=>{
    await chooseCommand(button,'关系','新建关系');
    await page.setViewportSize({width:390,height:640});
    await within(button('取消',form));await within(button('建立关系',form));
    assert.equal(await form.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  });
  await step('空角色提交后在操作旁显示错误',async()=>{
    await button('建立关系',form).click();
    await form.getByRole('alert').filter({hasText:'参与者数量不符合要求'}).waitFor();
    await within(button('取消',form));await within(button('建立关系',form));
  });
  await step('分配角色并暂扣检查，提交期间不能取消',async()=>{
    const sender=form.getByLabel('选择发信人记录'),recipient=form.getByLabel('选择收信人记录');
    const before=await recipient.boundingBox();
    await sender.selectOption({label:'叶宁'});
    await button('移除发信人「叶宁」',form).waitFor();
    assert.equal(await sender.locator('option:checked').innerText(),'叶宁');
    assert.deepEqual(await recipient.boundingBox(),before,'选定上一位参与者后，下一个选择框仍应留在原位');
    await form.getByLabel('选择收信人记录').selectOption({label:'陈冬'});
    assert.equal(await form.getByRole('alert').count(),0);
    const gate=Promise.withResolvers();
    await page.route('**/relation-candidates',async route=>{await gate.promise;await route.continue();});
    try{
      await Promise.all([page.waitForRequest('**/relation-candidates'),button('建立关系',form).click()]);
      assert.equal(await button('取消',form).isDisabled(),true);
      assert.equal(await button('关闭编辑面板').isDisabled(),true);
      assert.equal(await button('建立关系',form).getAttribute('aria-busy'),'true');
    }finally{gate.resolve();}
    const add=page.getByRole('dialog',{name:'再加一种关系'});await add.waitFor();
    assert.equal(await page.getByRole('dialog',{name:'选择关系'}).count(),0);
    await page.unroute('**/relation-candidates');
    await button('取消',add).click();
    await add.waitFor({state:'hidden'});
    await button('移除发信人「叶宁」',form).waitFor();
  });
  await step('取消草稿可继续编辑，也可确认放弃',async()=>{
    const confirm=page.getByRole('dialog',{name:'未应用的编辑'});
    await form.getByLabel('现有关系',{exact:true}).selectOption({index:1});
    await confirm.waitFor();await button('继续编辑',confirm).click();
    assert.equal(await form.getByLabel('现有关系',{exact:true}).inputValue(),'');
    await button('移除发信人「叶宁」',form).waitFor();
    await button('取消',form).click();await confirm.waitFor();
    await button('继续编辑',confirm).click();
    await button('移除发信人「叶宁」',form).waitFor();
    await button('取消',form).click();await button('放弃并关闭',confirm).click();
    await form.waitFor({state:'hidden'});
    await page.setViewportSize({width:1024,height:768});
    await chooseCommand(button,'关系','新建关系');
    assert.equal(await form.getByRole('button',{name:/^移除/}).count(),0);
    await button('取消',form).click();await form.waitFor({state:'hidden'});
  });
  await step('判断类型选择后的取消确认在窄窗口完整显示',async()=>{
    await page.getByRole('button',{name:/查看 3 条判断/}).click();
    const panel=page.getByRole('region',{name:'关系详情'});
    await button('再加一种关系',panel).click();
    const dialog=page.getByRole('dialog',{name:'再加一种关系'});
    await dialog.getByLabel('判断类型').selectOption({label:'师生'});
    await page.setViewportSize({width:390,height:640});
    const dialogBox=await dialog.boundingBox();
    for(const name of ['取消','确认添加']){
      const box=await button(name,dialog).boundingBox();
      assert.ok(box&&dialogBox&&box.x>=dialogBox.x&&box.y>=dialogBox.y&&
        box.x+box.width<=dialogBox.x+dialogBox.width&&box.y+box.height<=dialogBox.y+dialogBox.height);
    }
    await page.screenshot({path:join(dir,'semantic-narrow.png')});
    await button('取消',dialog).click();await dialog.getByText('放弃未保存的更改？').waitFor();
    await page.screenshot({path:join(dir,'semantic-discard-narrow.png')});
    await button('继续编辑',dialog).click();assert.equal(await dialog.getByLabel('判断类型').inputValue(),'fixture.teaching');
    await button('取消',dialog).click();await button('放弃更改',dialog).click();
    await dialog.waitFor({state:'hidden'});
    await panel.getByText('3 条判断',{exact:true}).waitFor();
  });
}
