// Controlled diagnostic, not a latency benchmark. Build the same sort of
// multi-generation branch as editactivity; hold the FIRST field commit's real
// response after the service has executed it, then keep typing in the field.
// A screenshot and an event/request trace distinguish this injected delay from
// an unmodified editing session. No workspace/DOM state is edited by the test.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button,dir}=ctx;
  const {center,count,heading,panel}=readingMap(ctx);
  const root='冬季观测',a='行程安排',a1='集合地点',a2='返程路线',b='观测准备',b1='检查器材',b2='整理资料';
  const text='Equipment',report={mode:'hold first committed field response',events:[],requests:[]};
  const save=()=>writeFile(join(dir,'field-hold.json'),JSON.stringify(report,null,2));
  const bounded=async promise=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('首笔提交超时')),20000);})]);}finally{clearTimeout(timer);}};
  async function select(name){await page.mouse.click(...await center(name));await heading(name).waitFor();}
  async function add(anchor,action,name){
    await select(anchor);await button(action).click();
    const input=page.getByLabel('主题名称',{exact:true});await input.fill(name);await input.press('Enter');
    await heading(name).waitFor();await button('适配视图').click();await settle(page);
  }
  async function saveCopy(name){const w=await download(ctx,name);await button('关闭项目文件').click();return w;}
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  await step('首页新建三代主题和独立分支副本',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});await input.fill(root);await input.press('Enter');await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();await settle(page);
    for(const args of [[root,'添加子主题',a],[a,'添加子主题',a1],[a1,'添加同级主题',a2],
      [a,'添加同级主题',b],[b,'添加子主题',b1],[b1,'添加同级主题',b2]])await add(...args);
    await select(a);await button('复制副本').click();await select(b);
    await page.keyboard.press('Control+v');await page.getByRole('status').filter({hasText:'已粘贴独立副本'}).waitFor();
    await ready();await button('适配视图').click();await count(10);await settle(page);
  });
  let original;
  await step('下载编辑前副本，选中准备分支并打开名称',async()=>{
    original=await saveCopy('修改前');
    await select(b);await button('编辑记录',panel).click();
    const field=page.locator('#field-name');assert.equal(await field.inputValue(),b);
    await field.click();await page.keyboard.press('Control+a');
    await field.evaluate(el=>{
      const trace=window.__heldFieldTrace={inputs:[],notices:[]};
      el.addEventListener('input',event=>trace.inputs.push({at:performance.now(),value:el.value,trusted:event.isTrusted}));
      let prior='';
      const observer=new MutationObserver(()=>{
        const notices=[...document.querySelectorAll('[role="status"],[role="alert"]')]
          .filter(node=>node.getClientRects().length&&node.checkVisibility())
          .map(node=>node.textContent.trim()).filter(Boolean);
        const value=JSON.stringify(notices);
        if(value!==prior){trace.notices.push({at:performance.now(),value:el.value,notices});prior=value;}
      });
      observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true});
      trace.stop=()=>observer.disconnect();
    });
  });
  const initial=Promise.withResolvers(),release=Promise.withResolvers();
  const requests=new WeakMap();
  const recordRequest=request=>{
    const operation=new URL(request.url()).pathname.split('/').at(-1);
    if(!['preview-field-intent','commit-field-intent'].includes(operation))return;
    const body=request.postDataJSON();
    const entry={operation,revision:body.expectedRevision,requestId:body.requestId,group:body.intent?.groupId,
      value:body.intent?.edits?.[0]?.value};
    report.requests.push(entry);requests.set(request,entry);
  };
  const recordResponse=response=>{const entry=requests.get(response.request());if(entry)entry.status=response.status();};
  const path='**/commit-field-intent';
  page.on('request',recordRequest);page.on('response',recordResponse);
  await page.route(path,async route=>{
    try{
      const response=await route.fetch();
      report.held={status:response.status(),body:await response.text()};
      initial.resolve(response.status());
      await release.promise;await route.fulfill({response});
    }catch(error){initial.reject(error);await route.abort();}
  },{times:1});
  try{
    await step('暂扣首笔字段提交的实际回执，继续逐键输入完整名称',async()=>{
      await page.keyboard.press(text[0]);
      assert.equal(await bounded(initial.promise),200);
      await page.keyboard.type(text.slice(1),{delay:25});
      const field=page.locator('#field-name');
      assert.equal(await field.inputValue(),text);
      report.whileHeld={value:await field.inputValue(),requests:structuredClone(report.requests),
        trace:await page.evaluate(()=>({inputs:window.__heldFieldTrace.inputs,notices:window.__heldFieldTrace.notices}))};
      await save();
      assert.deepEqual(report.whileHeld.trace.inputs.map(event=>event.value),Array.from(text,(_,i)=>text.slice(0,i+1)));
      assert.ok(report.whileHeld.trace.inputs.every(event=>event.trusted));
      assert.equal(report.requests.filter(request=>request.operation==='commit-field-intent').length,1);
    });
    await step('放行首笔回执，等待完整名称出现在画布',async()=>{
      release.resolve();
      await page.waitForFunction(name=>[...document.querySelectorAll('.spatial-label .spatial-label-text')]
        .some(el=>el.textContent===name),text,{timeout:20000});
      await ready();
      const field=page.locator('#field-name');assert.equal(await field.inputValue(),text);
      await field.press('Tab');await ready();
      await button('关闭编辑面板').click();await heading(text).waitFor();await settle(page);
      report.afterRelease=await page.evaluate(()=>({inputs:window.__heldFieldTrace.inputs,notices:window.__heldFieldTrace.notices}));
      await save();
      const failures=report.afterRelease.notices.flatMap(event=>event.notices).filter(notice=>/输入尚未生效|较早的输入|输入字段已被修改/.test(notice));
      assert.deepEqual(failures,[]);
    });
    let changed;
    await step('下载并核对完整名称及原分支、关系',async()=>{
      changed=await saveCopy('修改后');
      const before=original.records.find(r=>r.fields.name===b),after=changed.records.find(r=>r.id===before.id);
      assert.equal(after.fields.name,text);
      const expected=structuredClone(original),record=expected.records.find(r=>r.id===before.id);
      record.fields.name=text;record.revision=after.revision;
      assert.deepEqual(changed,expected);
      assert.equal(config(changed).nodeDisplays.length,10);
      const commits=report.requests.filter(r=>r.operation==='commit-field-intent');
      assert.equal(commits[0].value,text[0]);assert.equal(commits.at(-1).value,text);
      assert.ok(commits.every(r=>r.status===200));assert.equal(new Set(commits.map(r=>r.group)).size,1);
    });
    await step('一次撤销恢复原名称，再重做恢复完整名称',async()=>{
      await button('撤销').click();await heading(b).waitFor();await ready();
      const undone=await saveCopy('撤销名称');
      assert.equal(undone.records.find(r=>r.id===original.records.find(x=>x.fields.name===b).id).fields.name,b);
      await button('重做').click();await heading(text).waitFor();await ready();
      const redone=await saveCopy('重做名称');assert.deepEqual(redone,changed);
    });
  }finally{
    release.resolve();await page.unrouteAll({behavior:'wait'});
    report.finalTrace=await page.evaluate(()=>{const t=window.__heldFieldTrace;t.stop();return {inputs:t.inputs,notices:t.notices};}).catch(()=>null);
    page.off('request',recordRequest);page.off('response',recordResponse);await save();
  }
}
