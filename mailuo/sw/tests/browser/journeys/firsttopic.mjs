import assert from 'node:assert/strict';
import {config,download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const root='周末徒步',child='选择路线',sibling='准备装备';
  const name=page.getByLabel('名称',{exact:true});
  const selected=async title=>{
    await page.locator('main canvas:focus').waitFor();
    await page.locator('main .spatial-label[data-selected="true"]').getByText(title,{exact:true}).waitFor();
  };
  const add=async (key,action,title)=>{
    await page.keyboard.press(key);
    const dialog=page.getByRole('dialog',{name:action});
    await dialog.waitFor();
    await page.keyboard.insertText(title);
    assert.equal(await dialog.getByLabel('主题名称').inputValue(),title);
    await page.keyboard.press('Enter');
    await dialog.waitFor({state:'hidden'});
    await selected(title);
  };
  await step('新建节点后直接键入，点新建节点可回到原输入',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const inspector=page.getByRole('complementary',{name:'研究编辑器'});
    assert.equal(await inspector.locator('.properties-head strong').innerText(),'新建节点');
    assert.equal(await inspector.getByLabel('记录类型').count(),0);
    assert.ok(await button('创建节点',inspector).isVisible());
    await page.keyboard.insertText('周末');assert.equal(await name.inputValue(),'周末');
    await button('新建节点').click();await page.keyboard.insertText('徒步');
    assert.equal(await name.inputValue(),root);
  });
  await step('按回车选中首个节点，保留编辑表单与主题操作',async()=>{
    await page.keyboard.press('Enter');await selected(root);
    assert.equal(await name.inputValue(),root);
    await button('关闭编辑面板').waitFor();
    for(const action of ['添加子主题','添加同级主题']){
      const control=button(action);
      await control.waitFor();assert.ok(await control.isEnabled());
      assert.ok(await control.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight;}));
    }
  });
  await step('直接按 Tab 添加子主题',()=>add('Tab','添加子主题',child));
  await step('直接按回车添加同级主题',()=>add('Enter','添加同级主题',sibling));
  await step('下载项目并核对两个分支的上级',async()=>{
    const w=await download(ctx,'徒步安排'),nodes=config(w).nodeDisplays;
    assert.equal(nodes.length,3);assert.equal(w.records.length,3);
    const display=title=>nodes.find(n=>w.records.find(r=>r.id===n.entityId)?.fields.name===title);
    assert.equal(display(root).mailuoParentDisplayId,undefined);
    for(const title of [child,sibling])assert.equal(display(title).mailuoParentDisplayId,display(root).id);
  });
  await step('在另一个空项目用按钮建点，核对字段 Tab 和子主题按钮',async()=>{
    await button('关闭项目文件').click();await button('返回工作区首页').click();
    const unsaved=page.getByRole('dialog',{name:'未保存的修改'});
    await unsaved.or(button('新建项目')).first().waitFor();
    if(await unsaved.isVisible())await button('返回首页',unsaved).click();
    await button('新建项目').click();await button('新建节点').click();
    await page.keyboard.insertText('出发前');await button('创建节点').click();await selected('出发前');
    await name.click();await page.keyboard.press('Tab');
    assert.equal(await page.getByRole('dialog').count(),0);
    await button('添加子主题').click();
    const dialog=page.getByRole('dialog',{name:'添加子主题'});await dialog.waitFor();
    await page.keyboard.insertText('看天气');await page.keyboard.press('Enter');
    await dialog.waitFor({state:'hidden'});await selected('看天气');
  });
}
