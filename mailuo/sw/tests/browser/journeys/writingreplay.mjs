import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

// Lose the response to an explicit save. Resolve the same request, never
// create a fresh edit, then keep typing without closing the writing surface.
export async function run(ctx){
  const {page,step,button,dir}=ctx,{heading,center,count}=readingMap(ctx);
  const root='口述资料的整理',note='需要区分亲历和转述。',append='\n稍后对照两次访谈中的叙述顺序。';
  const dialog=page.getByRole('dialog',{name:'主题写作'}),editor=dialog.getByLabel('主题笔记',{exact:true});
  const path='**/commit',calls=[],receipts=[];
  const collect=r=>{if(new URL(r.url()).pathname.endsWith('/commit'))calls.push(r.postDataJSON());};
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  let before,after;
  await step('空白项目只建一个主题，无需资料或自定义类型就能动笔',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});await input.fill(root);await input.press('Enter');
    await count(1);await button('关闭编辑面板').click();
    before=await save('空白主题');await settle(page);await page.mouse.click(...await center(root));await heading(root).waitFor();
    await button('写笔记').click();
    assert.equal(await dialog.getByRole('textbox').count(),1);
    await editor.fill(note);assert.equal(await editor.inputValue(),note);
  });
  page.on('request',collect);
  try{
    await step('服务已写入，截断成功回复，保留内容并禁止重复保存',async()=>{
      await page.route(path,async route=>{
        const response=await route.fetch();receipts.push((await response.json()).receipt);
        await route.abort('failed');
      },{times:1});
      await button('保存笔记',dialog).click();
      await button('重新读取项目',dialog).waitFor();
      assert.equal(calls.length,1);assert.equal(receipts[0].replayed,false);
      assert.equal(await editor.isEditable(),false);assert.equal(await editor.inputValue(),note);
    });
    await step('重新读取同一请求，保持原位继续写作并再次保存',async()=>{
      const [reply]=await Promise.all([page.waitForResponse(path),button('重新读取项目',dialog).click()]);
      receipts.push((await reply.json()).receipt);
      assert.deepEqual(receipts[1],{...receipts[0],replayed:true});
      assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
      await dialog.getByText('已保存',{exact:true}).waitFor();
      await editor.press('Control+End');await page.keyboard.insertText(append);
      await button('保存笔记',dialog).click();await dialog.getByText('已保存',{exact:true}).waitFor();
      assert.equal(calls.length,3);
      await button('关闭',dialog).click();
      after=await save('续写后');
      assert.equal(after.records[0].mailuoNote,note+append);
      assert.deepEqual(after.records[0].fields,before.records[0].fields);
      assert.deepEqual(after.schema,before.schema);
    });
    for(const [i,expected] of [note,undefined].entries()){
      await step('撤销第 '+(i+1)+' 次，核对每次明确保存只占一条历史',async()=>{
        await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
        const w=await save('撤销'+(i+1));
        assert.equal(w.records[0].mailuoNote,expected);
        if(expected===undefined)assert.deepEqual(w,before);
      });
    }
  }finally{
    page.off('request',collect);await page.unrouteAll({behavior:'wait'});
    await writeFile(join(dir,'history.json'),JSON.stringify({calls,receipts},null,2));
  }
}
