import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx;
  const title='第三天行程',draft='我还想留一个上午看展。';
  const {heading,panel}=readingMap(ctx);
  const editor=page.getByRole('region',{name:'锁定编辑 · '+title,exact:true});
  const note=editor.getByLabel('主题笔记',{exact:true});
  const decision=page.getByRole('dialog',{name:'未保存的修改'});
  await step('给首个节点写笔记，保留未提交的内容',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const name=page.getByLabel('名称',{exact:true});
    await name.fill(title);await name.press('Enter');await button('关闭编辑面板').click();
    await heading(title).waitFor();await button('固定窗口',panel).click();await note.fill(draft);
  });
  await step('取消切换保留草稿，保存后撤销再重做，笔记跟随项目内容',async()=>{
    await chooseCommand(button,'项目文件','新建工作区');await button('放弃草稿并新建工作区',decision).waitFor();
    await button('取消',decision).click();assert.equal(await note.inputValue(),draft);
    await note.press('Control+s');await editor.getByText('已存本机',{exact:true}).waitFor();
    for(const [action,value] of [['撤销',''],['重做',draft]]){
      await button(action).click();
      await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
      assert.equal(await note.inputValue(),value);
    }
  });
  const path='**/api/sessions';
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  try{
    await page.route(path,async route=>{
      held.resolve();await release.promise;await route.continue();
    },{times:1});
    await step('延迟新工作区的创建响应，旧窗口不再接收新的键入',async()=>{
      await chooseCommand(button,'项目文件','新建工作区');
      await button('新建工作区',decision).click();
      await held.promise;
      const box=await page.locator('.writing-dialog textarea').first().boundingBox();
      assert.ok(box);
      await page.mouse.click(box.x+20,box.y+14);await page.keyboard.insertText('追加');
      assert.equal(await page.locator('.writing-dialog textarea').first().inputValue(),draft);
    });
  }finally{release.resolve();await page.unrouteAll({behavior:'wait'});}
  await step('新工作区没有继承旧窗口和记录',async()=>{
    await button('新建节点').waitFor();
    await editor.waitFor({state:'hidden'});
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    assert.equal(await page.locator('.writing-dialog').count(),0);
  });
}
