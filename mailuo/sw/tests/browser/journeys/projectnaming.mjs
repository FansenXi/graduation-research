import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {readingMap} from './linked.mjs';
import {settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button}=ctx,{center,heading}=readingMap(ctx);
  const title=name=>page.getByRole('button',{name:`修改项目名称：${name}`,exact:true});
  const status=page.locator('.project-unsaved-state');
  const dialog=page.getByRole('dialog',{name:'未保存的修改'});
  const region=page.getByRole('region',{name:'项目',exact:true});
  const home=async()=>{
    await button('返回工作区首页').click();
    await dialog.or(region).first().waitFor();
    if(await dialog.isVisible())await button('返回首页',dialog).click();
    await region.waitFor();
  };
  const create=async topic=>{
    await button('新建项目').click();await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(topic);await button('创建新记录').click();
    await page.getByRole('main').getByText(topic,{exact:true}).first().waitFor();await button('关闭编辑面板').click();
    await title(topic).waitFor();
    return new URL(page.url()).searchParams.get('project-session');
  };
  let first,second,downloadBytes;
  await step('创建第一个项目并检查默认项目名称',async()=>{
    first=await create('海边旅行');
    assert.match(await status.innerText(),/已存本机/);
  });
  await step('修改首个主题，再撤销与重做，项目名保持原值',async()=>{
    await settle(page);await page.mouse.click(...await center('海边旅行'));
    await page.keyboard.press('F2');const rename=page.getByRole('dialog',{name:'重命名节点'});
    const input=rename.getByRole('textbox',{name:'节点名称'});
    await input.fill('海边日程');await input.press('Enter');await rename.waitFor({state:'hidden'});
    await heading('海边日程').waitFor();await title('海边旅行').waitFor();
    await button('撤销').click();await heading('海边旅行').waitFor();await title('海边旅行').waitFor();
    await button('重做').click();await heading('海边日程').waitFor();await title('海边旅行').waitFor();
  });
  await step('中文输入项目名称，组合输入期间回车不提交',async()=>{
    await title('海边旅行').click();const input=page.getByRole('textbox',{name:'项目名称'});
    await input.fill('沿海摄影计划');assert.match(await status.innerText(),/修改待确认/);
    await input.dispatchEvent('compositionstart');
    await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,keyCode:229});
    assert.ok(await input.isVisible());
    await input.dispatchEvent('compositionend');
    await page.route('**/rename-project',route=>route.fulfill({status:503,json:{error:'模拟名称保存失败'}}),{times:1});
    await input.press('Enter');await page.getByText(/项目名称未保存：模拟名称保存失败/).first().waitFor();
    assert.equal(await input.inputValue(),'沿海摄影计划');assert.match(await status.innerText(),/修改待确认/);
    await input.press('Enter');await title('沿海摄影计划').waitFor();assert.match(await status.innerText(),/已存本机/);
    assert.equal(await page.getByText(/项目名称未保存：模拟名称保存失败/).count(),0);
  });
  await step('下载并检查项目名、主题和状态，标题位置稳定',async()=>{
    const before=await page.locator('.project-title').boundingBox();
    const event=page.waitForEvent('download');await button('下载副本').click();
    const file=await event;assert.equal(file.suggestedFilename(),'沿海摄影计划-副本.mlproj');
    downloadBytes=await readFile(await file.path());const project=await decodeProject(downloadBytes);
    assert.equal(project.manifest.name,'沿海摄影计划');assert.equal(project.workspace.records[0].fields.name,'海边日程');
    await button('关闭项目文件').click();await page.getByText('已存本机 · 已请求当前副本',{exact:true}).first().waitFor();
    const after=await page.locator('.project-title').boundingBox();assert.equal(after.x,before.x);
    const visible=await status.evaluate(el=>{const range=document.createRange();range.selectNodeContents(el);return range.getBoundingClientRect().right<=el.parentElement.getBoundingClientRect().right;});
    assert.ok(visible,'顶栏状态文字应完整可见');
  });
  await step('回到首页并创建内容不同的第二个项目',async()=>{
    await home();await region.getByRole('link',{name:'打开项目沿海摄影计划'}).waitFor();
    second=await create('山地徒步');assert.notEqual(first,second);
    await home();
    await region.getByRole('link',{name:'打开项目沿海摄影计划'}).waitFor();
    await region.getByRole('link',{name:'打开项目山地徒步'}).waitFor();
  });
  await step('从首页重新打开第一个项目',async()=>{
    await region.getByRole('link',{name:'打开项目沿海摄影计划'}).click();
    assert.equal(new URL(page.url()).searchParams.get('project-session'),first);
    await title('沿海摄影计划').waitFor();await page.getByRole('main').getByText('海边日程',{exact:true}).first().waitFor();
  });
  await step('重新打开下载副本并核对内容与项目名',async()=>{
    await home();
    await page.locator('input[type=file][accept=".mlproj"]').setInputFiles({name:'沿海摄影计划-副本.mlproj',mimeType:'application/zip',buffer:downloadBytes});
    await title('沿海摄影计划').waitFor();await page.getByRole('main').getByText('海边日程',{exact:true}).first().waitFor();
    assert.notEqual(new URL(page.url()).searchParams.get('project-session'),first);
  });
}
