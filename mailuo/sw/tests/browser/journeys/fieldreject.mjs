// Hold a definite rejection while newer text accumulates in the same focus.
// No interrupted command may run until the author explicitly retries.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,dir,button}=ctx;
  const {center,count,heading,panel}=readingMap(ctx);
  const before='星图校对',after='Southern Sky',trace=[];
  await step('新建一个主题，再从画布打开记录编辑器',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const name=page.getByLabel('名称',{exact:true});
    await name.fill(before);await name.press('Enter');await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);await page.mouse.click(...await center(before));await heading(before).waitFor();
    await button('编辑记录',panel).click();
  });
  const field=page.locator('#field-name');
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  const save=()=>writeFile(join(dir,'requests.json'),JSON.stringify(trace,null,2));
  const path='**/*-field-intent';
  await page.route(path,async route=>{
    const request=route.request(),body=request.postDataJSON();
    const item={kind:request.url().split('/').at(-1),requestId:body.requestId,revision:body.expectedRevision,
      group:body.intent.groupId,value:body.intent.edits[0].value,direct:body.direct===true};
    trace.push(item);
    if(trace.length===1){
      item.status=409;held.resolve();await release.promise;
      await route.fulfill({status:409,json:{error:'模拟拒绝首个字符'}});return;
    }
    const response=await route.fetch();
    item.status=response.status();await route.fulfill({response});
  });
  try{
    await step('暂扣首个字符的请求，输入完整名称并按 Tab 离开',async()=>{
      await field.click();await page.keyboard.press('Control+a');
      await page.keyboard.type(after[0]);
      let timer;
      try{await Promise.race([held.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('没有收到首笔请求')),15000);})]);}
      finally{clearTimeout(timer);}
      await page.keyboard.type(after.slice(1));await page.keyboard.press('Tab');
      assert.equal(await field.inputValue(),after);
      assert.equal(await field.evaluate(el=>el===document.activeElement),false);
      assert.equal(trace.length,1);assert.equal(trace[0].value,after[0]);await save();
    });
    await step('首笔被拒绝后，保留完整输入与拒绝原因，禁止自动重发',async()=>{
      release.resolve();await button('重试此输入').waitFor();
      await page.getByText(/模拟拒绝首个字符/).first().waitFor();
      assert.equal(await field.inputValue(),after);
      assert.equal(await button('下载副本').isDisabled(),true);
      assert.equal(trace.length,1);
    });
    await step('重试只提交完整名称，校验导出和一次撤销、重做',async()=>{
      await button('重试此输入').click();await button('重试此输入').waitFor({state:'hidden'});
      await page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
      await button('关闭编辑面板').click();await heading(after).waitFor();
      await save();
      const calls=trace.slice(1);
      assert.deepEqual(calls.map(it=>it.kind),trace[0].direct?['commit-field-intent']:['preview-field-intent','commit-field-intent']);
      assert.ok(calls.every(it=>it.value===after&&it.status===200&&it.requestId!==trace[0].requestId&&it.revision===trace[0].revision));
      assert.deepEqual((await download(ctx,'重试成功')).records.map(item=>item.fields.name),[after]);
      await button('关闭项目文件').click();await button('撤销').click();await heading(before).waitFor();
      await button('重做').click();await heading(after).waitFor();
    });
  }finally{release.resolve();await page.unrouteAll({behavior:'wait'});await save();}
}
