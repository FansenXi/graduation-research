import assert from 'node:assert/strict';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx,{heading,center}=readingMap(ctx);
  const dialog=page.getByRole('dialog',{name:'主题写作'});
  const name=page.getByLabel('主题名称',{exact:true});
  const active='钟楼管理员',next='值班护士',note='案发时钟楼停摆，指针指向六点。';
  await step('新建人物并在画布上选中',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(active);await button('创建节点').click();
    await page.locator('.spatial-label[data-selected=true]').getByText(active,{exact:true}).waitFor();
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);await page.mouse.click(...await center(active));await heading(active).waitFor();
  });
  await step('点右栏写笔记，保存后关闭',async()=>{
    await button('写笔记').click();await dialog.getByLabel('主题笔记').fill(note);
    await button('保存笔记',dialog).click();await dialog.getByText('已存本机',{exact:true}).waitFor();
    await button('关闭',dialog).click();await dialog.waitFor({state:'hidden'});
    console.log('focus',await page.evaluate(()=>[document.activeElement.tagName,document.activeElement.innerText?.slice(0,20)]));
  });
  await step('直接按 Enter 输入下一个人物，不能续写上一份笔记',async()=>{
    await page.keyboard.press('Enter');await page.keyboard.insertText(next);
    await name.or(dialog).first().waitFor();
    assert.equal(await dialog.isVisible(),false,'按回车重新开启旧笔记，输入进了错误的记录');
    assert.equal(await name.inputValue(),next);await page.keyboard.press('Enter');
    await heading(next).waitFor();
  });
  await step('下载核对笔记及人名归属',async()=>{
    const w=await download(ctx,'保存的人物');
    assert.equal(w.records.length,2);
    assert.equal(w.records.find(r=>r.fields.name===active).mailuoNote,note);
    assert.equal(w.records.some(r=>r.fields.name===next),true);
  });
}
