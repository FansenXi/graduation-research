// Mouse fitting should return keyboard focus to the selected diagram, while
// keyboard activation of the same toolbar control retains native focus.
import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,step,button}){
  const fit=button('适配视图');
  const selected=page.getByRole('region',{name:'选中节点操作'});
  async function select(name){
    const label=page.locator('main .spatial-label:visible').filter({has:page.getByText(name,{exact:true})}).first();
    const box=await label.boundingBox();assert.ok(box,`画布上找不到${name}`);
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await selected.getByRole('heading',{name,exact:true}).waitFor();
  }
  await step('从大纲建立多节点项目',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill('修复旧车\n  检验\n  清洁\n  找零件\n  保养\n    选润滑油\n    更换滤芯\n  试驾');
    await button('添加',dialog).click();await fit.click();await settle(page);
  });
  await step('选中保养，鼠标适配后 Enter 新建同级主题',async()=>{
    await select('保养');await fit.click();await settle(page);await page.keyboard.press('Enter');
    const input=page.getByLabel('主题名称',{exact:true});await input.waitFor();
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Escape');await input.waitFor({state:'hidden'});
  });
  await step('选中清洁，鼠标适配后 F2 打开改名',async()=>{
    await select('清洁');await fit.click();await settle(page);await page.keyboard.press('F2');
    const dialog=page.getByRole('dialog',{name:'重命名节点'});await dialog.waitFor();
    assert.equal(await dialog.getByRole('textbox',{name:'节点名称'}).inputValue(),'清洁');
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  });
  await step('通过 Tab 进入适配按钮，Enter 后保留按钮焦点',async()=>{
    await select('清洁');await button('选择').click();
    for(let i=0;i<8&&!await fit.evaluate(el=>el===document.activeElement);i++)await page.keyboard.press('Tab');
    assert.ok(await fit.evaluate(el=>el===document.activeElement),'Tab 应能到达适配视图');
    await page.keyboard.press('Enter');await settle(page);
    assert.ok(await fit.evaluate(el=>el===document.activeElement),'键盘激活后焦点应留在按钮');
    assert.equal(await page.getByRole('dialog',{name:'重命名节点'}).count(),0);
  });
}
