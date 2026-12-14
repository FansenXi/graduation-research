// Confirming an accepted value while preview is in flight must not supersede
// the preview. Hold a real response so the same race is repeatable on fast CPUs.
import assert from 'node:assert/strict';
import {usePreviewProtocol} from './field-protocol.mjs';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  await usePreviewProtocol(ctx.page);
  const {page,button,dir,step}=ctx;
  const {heading,center,panel,count}=readingMap(ctx);
  const first='周末观星',updated='北山观景台停车场';
  const trace=[];
  const save=()=>writeFile(join(dir,'requests.json'),JSON.stringify(trace,null,2));
  await step('空白项目中创建观星主题，在画布选择编辑记录',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});
    await field.fill(first);await field.press('Enter');await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);await page.mouse.click(...await center(first));
    await heading(first).waitFor();await button('编辑记录',panel).click();
  });
  const field=page.locator('#field-name');
  let readyForEnter,releasePreview,refuseOnce=false;
  const reached=new Promise(resolve=>{readyForEnter=resolve;});
  const release=new Promise(resolve=>{releasePreview=resolve;});
  await page.route('**/*-field-intent',async route=>{
    const req=route.request(),body=req.postDataJSON();
    const item={kind:req.url().split('/').at(-1),version:body.expectedRevision,value:body.intent.edits[0].value};
    trace.push(item);
    if(refuseOnce&&item.kind==='preview-field-intent'){
      refuseOnce=false;item.status=409;
      await route.fulfill({status:409,json:{error:'模拟拒绝本次预览'}});
      return;
    }
    const response=await route.fetch();
    item.status=response.status();
    if(trace.length===1){readyForEnter();await release;}
    await route.fulfill({response});
  });
  await step('全选改名，预览成功但响应尚未送达时按回车',async()=>{
    try{
      await field.click();await page.keyboard.press('Control+a');await page.keyboard.insertText(updated);
      let timer;
      try{
        await Promise.race([reached,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('未收到预览响应')),20000);
        })]);
      }finally{clearTimeout(timer);}
      await save();
      assert.equal(trace[0].status,200);
      await page.keyboard.press('Enter');
      assert.equal(await field.inputValue(),updated);
    }finally{releasePreview();}
  });
  await step('放行响应，确认只产生一次预览和一次提交',async()=>{
    const failure=button('重试此输入');
    const ready=page.getByRole('button',{name:'下载副本',exact:true,disabled:false});
    await ready.or(failure).first().waitFor();await save();
    assert.equal(await failure.isVisible(),false,'已接收的字段不应被 Enter 标记为失效');
    assert.deepEqual(trace.map(item=>item.kind),['preview-field-intent','commit-field-intent']);
    assert.equal(trace[0].version,trace[1].version);
    assert.equal(trace[1].status,200);
    await button('关闭编辑面板').click();await heading(updated).waitFor();
    assert.deepEqual((await download(ctx,'确认改名')).records.map(r=>r.fields.name),[updated]);
    await button('关闭项目文件').click();
  });
  await step('只撤销一次就回到原名',async()=>{
    await button('撤销').click();await heading(first).waitFor();
    assert.deepEqual((await download(ctx,'撤销改名')).records.map(r=>r.fields.name),[first]);
  });
  await step('模拟拒绝新预览，按回车重试仍应成功',async()=>{
    await button('关闭项目文件').click();
    await button('编辑记录',panel).click();
    refuseOnce=true;
    const next='折叠伞';
    await field.click();await page.keyboard.press('Control+a');await page.keyboard.insertText(next);
    await button('重试此输入').waitFor();
    assert.equal(await field.inputValue(),next);
    await field.press('Enter');
    await button('重试此输入').waitFor({state:'hidden'});
    await page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
    await save();
    assert.deepEqual(trace.slice(2).map(item=>[item.kind,item.status]),[
      ['preview-field-intent',409],['preview-field-intent',200],['commit-field-intent',200]]);
    await button('关闭编辑面板').click();await heading(next).waitFor();
    assert.deepEqual((await download(ctx,'拒绝后重试')).records.map(r=>r.fields.name),[next]);
  });
}
