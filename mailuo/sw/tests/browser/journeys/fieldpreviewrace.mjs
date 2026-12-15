// Two-step field API regression. Hold the first preview response after the
// service has processed E, continue typing, then click away. Screenshots and
// request evidence are diagnostic; this is not a response-time benchmark.
// Exercise a session that did not negotiate direct field commits.
import assert from 'node:assert/strict';
import {usePreviewProtocol} from './field-protocol.mjs';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  await usePreviewProtocol(ctx.page);
  const {page,step,button,dir}=ctx;
  const {center,count,heading,panel}=readingMap(ctx);
  const root='冬季观测',a='行程安排',a1='集合地点',a2='返程路线',b='观测准备',b1='检查器材',b2='整理资料';
  const value='Equipment',retryValue='Northern lights';
  const report={mode:'hold first preview response; continue typing and click away',requests:[],states:[]};
  const save=()=>writeFile(join(dir,'preview-race.json'),JSON.stringify(report,null,2));
  const bounded=async(promise,label)=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label+' 超时')),20000);})]);}finally{clearTimeout(timer);}};
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  const select=async name=>{await page.mouse.click(...await center(name));await heading(name).waitFor();};
  const add=async(anchor,action,name)=>{await select(anchor);await button(action).click();
    const input=page.getByLabel('主题名称',{exact:true});await input.fill(name);await input.press('Enter');await heading(name).waitFor();
    await button('适配视图').click();await settle(page);};
  const copy=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const state=async stage=>{report.states.push(await page.evaluate(stage=>{
    const field=document.querySelector('#field-name');
    const selected=[...document.querySelectorAll('.spatial-label[data-selected="true"] .spatial-label-text')].map(e=>e.textContent);
    const download=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='下载副本');
    const notices=[...document.querySelectorAll('[role="status"],[role="alert"]')].filter(e=>e.getClientRects().length&&e.checkVisibility())
      .map(e=>e.textContent.trim()).filter(Boolean);
    return {stage,value:field?.value,focused:document.activeElement===field,selected,downloadDisabled:download?.disabled??null,notices};
  },stage));};
  await step('从首页建立三代分支和独立副本',async()=>{
    await button('新建项目').click();await button('新建节点').click();const input=page.getByLabel('名称',{exact:true});
    await input.fill(root);await input.press('Enter');await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();await settle(page);
    for(const args of [[root,'添加子主题',a],[a,'添加子主题',a1],[a1,'添加同级主题',a2],
      [a,'添加同级主题',b],[b,'添加子主题',b1],[b1,'添加同级主题',b2]])await add(...args);
    await select(a);await button('复制副本').click();await select(b);await page.keyboard.press('Control+v');
    await page.getByRole('status').filter({hasText:'已粘贴独立副本'}).waitFor();await ready();
    await button('适配视图').click();await count(10);await settle(page);
  });
  let original;const field=page.locator('#field-name');
  await step('下载编辑前副本，选中名称输入',async()=>{
    original=await copy('修改前');await select(b);await button('编辑记录',panel).click();
    assert.equal(await field.inputValue(),b);await field.click();await page.keyboard.press('Control+a');await state('before input');
  });
  const reached=Promise.withResolvers(),release=Promise.withResolvers(),requests=new WeakMap();
  const onRequest=request=>{
    const url=new URL(request.url()),segments=url.pathname.split('/'),operation=segments.at(-1);
    if(!['preview-field-intent','commit-field-intent'].includes(operation))return;
    const data=request.postDataJSON(),entry={operation,sessionId:segments[3],clientId:request.headers()['x-mailuo-client'],
      revision:data.expectedRevision,requestId:data.requestId,group:data.intent?.groupId,value:data.intent?.edits?.[0]?.value};
    report.requests.push(entry);requests.set(request,entry);
  };
  const onResponse=response=>{const entry=requests.get(response.request());if(entry)entry.status=response.status();};
  page.on('request',onRequest);page.on('response',onResponse);
  await page.route('**/preview-field-intent',async route=>{
    try{
      const response=await route.fetch(),body=await response.text();
      report.held={status:response.status(),body};reached.resolve(response.status());
      await release.promise;await route.fulfill({response});
    }catch(error){reached.reject(error);await route.abort();}
  },{times:1});
  // Replay the first actual commit with the same request and compare receipts.
  // The browser receives only the first response. This checks server-side
  // request idempotence without manufacturing a second UI action.
  await page.route('**/commit-field-intent',async route=>{
    let first;
    try{
      first=await route.fetch();const firstValue=await first.json();
      const second=await route.fetch(),secondValue=await second.json();
      report.replay={firstStatus:first.status(),secondStatus:second.status(),first:firstValue.receipt,second:secondValue.receipt,
        firstRevision:firstValue.revision,secondRevision:secondValue.revision};
    }catch(error){report.replayError=String(error);}
    if(first)await route.fulfill({response:first});else await route.abort();
  },{times:1});
  try{
    await step('暂扣 E 的预览回执，继续键入并点击失焦',async()=>{
      await page.keyboard.press('E');assert.equal(await bounded(reached.promise,'首个预览'),200);await state('preview held');
      await page.keyboard.type('quipment',{delay:20});assert.equal(await field.inputValue(),value);await state('typed');
      await page.getByText('当前视图中的位置',{exact:true}).click();
      assert.equal(await field.evaluate(el=>document.activeElement===el),false);await state('blurred');
      assert.equal(report.requests.filter(r=>r.operation==='commit-field-intent').length,0);await save();
    });
    await step('放行预览，检查最终名称自动写入',async()=>{
      release.resolve();
      try{
        await page.waitForFunction(name=>[...document.querySelectorAll('.spatial-label .spatial-label-text')].some(e=>e.textContent===name),value,{timeout:20000});
        await ready();assert.equal(await field.inputValue(),value);
      }finally{await state('after preview');await save();}
      assert.ok(!report.states.at(-1).notices.some(text=>/输入尚未生效|较早的输入/.test(text)));
      await button('关闭编辑面板').click();await heading(value).waitFor();await settle(page);
    });
    let changed;
    await step('下载、撤销与重做，核对完整名称和其余内容',async()=>{
      changed=await copy('修改后');const before=original.records.find(r=>r.fields.name===b),after=changed.records.find(r=>r.id===before.id);
      assert.equal(after.fields.name,value);const expected=structuredClone(original),edit=expected.records.find(r=>r.id===before.id);
      edit.fields.name=value;edit.revision=after.revision;assert.deepEqual(changed,expected);assert.equal(config(changed).nodeDisplays.length,10);
      const commits=report.requests.filter(r=>r.operation==='commit-field-intent');
      assert.equal(commits.filter(r=>r.value===value).length,1);assert.equal(new Set(commits.map(r=>r.requestId)).size,commits.length);
      assert.ok(commits.every(r=>r.status===200));assert.equal(new Set(commits.map(r=>r.group)).size,1);
      assert.equal(report.replayError,undefined);assert.equal(report.replay.firstStatus,200);assert.equal(report.replay.secondStatus,200);
      assert.equal(report.replay.first.requestId,report.replay.second.requestId);
      assert.equal(report.replay.first.committedRevision,report.replay.second.committedRevision);
      assert.equal(report.replay.firstRevision,report.replay.secondRevision);assert.equal(report.replay.second.replayed,true);
      await button('撤销').click();await heading(b).waitFor();await ready();
      const undone=await copy('撤销名称');assert.equal(undone.records.find(r=>r.id===before.id).fields.name,b);
      await button('重做').click();await heading(value).waitFor();await ready();assert.deepEqual(await copy('重做名称'),changed);
    });
    await step('模拟拒绝下一次预览，保留输入并按回车重试',async()=>{
      await button('编辑记录',panel).click();
      await page.route('**/preview-field-intent',route=>route.fulfill({status:409,json:{error:'模拟拒绝本次预览'}}),{times:1});
      await field.click();await page.keyboard.press('Control+a');await page.keyboard.insertText(retryValue);
      await button('重试此输入').waitFor();assert.equal(await field.inputValue(),retryValue);
      await field.press('Enter');await button('重试此输入').waitFor({state:'hidden'});await ready();
      await button('关闭编辑面板').click();await heading(retryValue).waitFor();await settle(page);
      const recovered=await copy('预览拒绝后重试'),before=changed.records.find(r=>r.fields.name===value);
      const after=recovered.records.find(r=>r.id===before.id),expected=structuredClone(changed),edit=expected.records.find(r=>r.id===before.id);
      edit.fields.name=retryValue;edit.revision=after.revision;assert.deepEqual(recovered,expected);
      const requestsForValue=report.requests.filter(r=>r.value===retryValue);
      assert.equal(requestsForValue.filter(r=>r.operation==='preview-field-intent'&&r.status===409).length,1);
      assert.equal(requestsForValue.filter(r=>r.operation==='commit-field-intent'&&r.status===200).length,1);
    });
  }finally{
    release.resolve();await page.unrouteAll({behavior:'wait'});page.off('request',onRequest);page.off('response',onResponse);await save();
  }
}
