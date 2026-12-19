import {chooseCommand} from '../authoring/menus.mjs';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';
import assert from 'node:assert/strict';

export async function run(ctx){
 const {page,step,button}=ctx,{heading}=readingMap(ctx);
 const writing=page.getByRole('dialog',{name:'主题写作'}),title=writing.getByLabel('主题名称',{exact:true});
 const parent=writing.getByLabel('上级主题',{exact:true});
 const root='搬迁过渡中的读者需求',child='分阶段开放与过渡安排';
 const text='图书馆通告（虚构）\n4 月起，旧馆只办理还书业务。';
 await step('新建项目，先建一个主题',async()=>{
   await button('新建项目').click();await button('新建节点').click();
   const f=page.getByLabel('名称',{exact:true});await f.fill(root);await f.press('Enter');
   await page.locator('main canvas:focus').waitFor();await button('关闭编辑面板').click();await heading(root).waitFor();await settle(page);
 });
 await step('从新增的通告提炼另一主题',async()=>{
   await chooseCommand(button,'资料','管理来源');
   await page.getByLabel('来源标题',{exact:true}).fill('图书馆通告');
   await page.getByLabel('正文',{exact:true}).fill(text);await button('创建来源').click();
   await button('从原文提炼主题').click();
   const excerpt=writing.getByRole('textbox',{name:'资料一正文'});
   await excerpt.click();await excerpt.press('Control+a');await button('收下选文',writing).click();
   const r=await title.boundingBox();await page.mouse.click(r.x+r.width*.45,r.y+r.height/2);await page.keyboard.insertText(child);
   assert.equal(await title.inputValue(),child);
   await title.press('Home');
   await page.mouse.click(r.x+4,r.y+r.height/2);
   await page.keyboard.insertText('旧');
   assert.equal(await title.inputValue(),'旧'+child,'the next click must allow an ordinary caret edit');
   await title.press('Backspace');
   assert.equal(await title.inputValue(),child);
 });

 await step('点击上级，核对候选',async()=>{
   await parent.click();
   await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
   assert.equal(await parent.locator('option:checked').innerText(),root);
   await button('创建子主题',writing).waitFor();
   await writing.locator('footer').getByText('上级 · '+root,{exact:true}).waitFor();
 });
 await step('切回无上级，提交按钮恢复为创建主题，再明确选中上级',async()=>{
   await parent.press('Home');await button('创建主题',writing).waitFor();
   assert.equal(await parent.inputValue(),'');
   await parent.press('End');await button('创建子主题',writing).waitFor();
   assert.equal(await parent.locator('option:checked').innerText(),root);
 });
 await step('保存后按显示检查层级关系和引文',async()=>{
   await button('创建子主题',writing).click();
   await heading(child).waitFor();await settle(page);
   const w=await download(ctx,'图书馆');
   const nodes=config(w).nodeDisplays;
   const byName=name=>nodes.find(n=>n.entityId===w.records.find(r=>r.fields.name===name)?.id);
   assert.equal(nodes.length,2);assert.equal(w.citations.length,1);assert.equal(w.relations.length,0);
   assert.equal(byName(child).mailuoParentDisplayId,byName(root).id);
   assert.equal(w.citations[0].target.id,byName(child).entityId);
   assert.equal(w.citations[0].locator.excerpt,text);
 });
}
