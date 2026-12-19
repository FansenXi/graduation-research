import {chooseCommand} from '../authoring/menus.mjs';
// Start on the workspace home page. All data is produced through the editor.
import assert from 'node:assert/strict';
import {join} from 'node:path';
export async function run({page,step,button,dir}){
  const dialog=page.getByRole('dialog',{name:'未保存的修改'});
  const back=button('返回工作区首页');
  const title='周末出游清单';
  const current=page.getByRole('main').getByText(title,{exact:true}).first();
  const strict=process.env.MAILUO_BASELINE!=='1';
  const save=button('下载副本');
  const dismiss=button('取消',dialog);
  const leave=async()=>{
    await back.click();await dialog.waitFor();
    if(strict){
      await button('返回首页',dialog).waitFor();
      await dialog.getByText('保留，可从首页重开',{exact:true}).waitFor();
      assert.ok(await dismiss.evaluate(el=>document.activeElement===el));
    }
  };
  await step('新建项目，输入第一个主题',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(title);
    await button('创建节点').click();await current.waitFor();await button('关闭编辑面板').click();
  });
  await step('返回首页前核对会话状态',leave);
  await step('按 Esc 继续编辑，再下载当前项目',async()=>{
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await current.waitFor();
    if(strict)assert.ok(await back.evaluate(el=>document.activeElement===el));
    const downloading=page.waitForEvent('download');await save.click();
    await (await downloading).saveAs(join(dir,'旅行计划.mlproj'));
    await button('关闭项目文件').click();
    await page.getByText('已存本机 · 已请求当前副本',{exact:true}).first().waitFor();
  });
  await step('核对副本请求与会话保留状态',async()=>{
    await leave();
    if(strict)await dialog.getByText('已请求下载当前版本',{exact:true}).waitFor();
  });
  await step('取消返回并尝试新建工作区',async()=>{
    await dismiss.click();await chooseCommand(button,'项目文件','新建工作区');await dialog.waitFor();
    if(strict)await button('新建工作区',dialog).waitFor();
  });
  await step('取消新建，撤销建点，检查副本已过时',async()=>{
    await dismiss.click();await button('撤销').click();await current.waitFor({state:'hidden'});
    await leave();if(strict)await dialog.getByText('请求下载后有改动',{exact:true}).waitFor();
  });
  await step('重做后确认返回首页',async()=>{
    await dismiss.click();await button('重做').click();await current.waitFor();
    await leave();if(strict)await dialog.getByText('已请求下载当前版本',{exact:true}).waitFor();
    await button(strict?'返回首页':'继续',dialog).click();
    await button('新建项目').waitFor();
  });
  await step('从首页重开会话，验证中途未丢失输入',async()=>{
    await page.getByRole('region',{name:'项目',exact:true}).getByRole('link',{name:/^打开项目/}).click();
    await current.waitFor();
    assert.equal(await button('撤销').isEnabled(),true);
  });
}
