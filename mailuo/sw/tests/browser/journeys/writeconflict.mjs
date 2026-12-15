import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

// Let another edit commit after the original save. Its newer snapshot must
// not become the writable baseline of our old text when the receipt replays.
export async function run(ctx){
  const {page,step,button,dir}=ctx,{heading,center,count}=readingMap(ctx);
  const root='口述资料的整理',note='需要区分亲历和转述。';
  const dialog=page.getByRole('dialog',{name:'主题写作'}),editor=dialog.getByLabel('主题笔记',{exact:true});
  const path='**/commit',calls=[],receipts=[];
  const collect=r=>{if(new URL(r.url()).pathname.endsWith('/commit'))calls.push(r.postDataJSON());};
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const later='新补充的另一条记录。';
  await step('空白项目只建一个主题，无需资料或自定义类型就能动笔',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});await input.fill(root);await input.press('Enter');
    await count(1);await button('关闭编辑面板').click();
    await settle(page);await page.mouse.click(...await center(root));await heading(root).waitFor();
    await button('写笔记').click();
    assert.equal(await dialog.getByRole('textbox').count(),1);
    await editor.fill(note);assert.equal(await editor.inputValue(),note);
  });
  page.on('request',collect);
  try{
    await step('首次写入后模拟另一处修改，截断首次保存回执',async()=>{
      await page.route(path,async route=>{
        const response=await route.fetch();receipts.push((await response.json()).receipt);
        const other=route.request().postDataJSON();
        other.requestId=randomUUID();
        other.expectedRevision=receipts[0].committedRevision;
        const op=other.action.operations[0];op.expectedRevision++;op.value.revision++;op.value.mailuoNote=later;
        const second=await route.fetch({postData:other});
        assert.equal(second.ok(),true);
        receipts.push((await second.json()).receipt);
        await route.abort('failed');
      },{times:1});
      await button('保存笔记',dialog).click();
      await button('重试并核对保存',dialog).waitFor();
      assert.equal(calls.length,1);assert.equal(receipts[0].replayed,false);
      assert.equal(await editor.isEditable(),false);assert.equal(await editor.inputValue(),note);
    });
    await step('核对原回执，保留原稿并禁止覆盖更新后的笔记',async()=>{
      assert.equal(receipts[1].committedRevision,receipts[0].committedRevision+1);
      const [reply]=await Promise.all([page.waitForResponse(path),button('重试并核对保存',dialog).click()]);
      const receipt=(await reply.json()).receipt;
      assert.deepEqual(receipt,{...receipts[0],replayed:true});receipts.push(receipt);
      await button('重试并核对保存',dialog).waitFor({state:'hidden',timeout:4500});
      assert.equal(await editor.inputValue(),note);
      assert.equal(await button('保存笔记',dialog).isDisabled(),true);
      await dialog.getByRole('alert').filter({hasText:'项目已变化'}).waitFor();
      await editor.press('Control+s');assert.equal(calls.length,2);
    });
    await step('关闭草稿后核对另一笔修改仍在',async()=>{
      await button('关闭',dialog).click();await button('放弃修改',dialog).click();
      assert.equal((await save('并发修改')).records[0].mailuoNote,later);
    });
  }finally{
    page.off('request',collect);await page.unrouteAll({behavior:'wait'});
    await writeFile(join(dir,'history.json'),JSON.stringify({calls,receipts},null,2));
  }
}
