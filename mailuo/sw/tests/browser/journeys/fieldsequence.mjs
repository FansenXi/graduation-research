// Each key is a separate, fully acknowledged write in the same focus.
// Contrast with immediatefield, which holds the first write during a burst.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,load} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,button,dir,openProject,step}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),copy=join(dir,'连续改名.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  const original=await load(copy),title='白光由不同色光组成',text='Opticks';
  const record=original.records.find(r=>r.fields.name===title);
  const {panel,heading,click}=readingMap(ctx);
  const field=page.locator('#field-name');
  const ready={kind:'button',label:'下载副本',enabled:true};
  const waitReady=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  await openProject(copy);
  await step('在画布上选中白光发现，打开名称字段',async()=>{
    await click(title,3);await button('编辑记录',panel).click();
    assert.equal(await field.inputValue(),title);
    await field.click();await page.keyboard.press('Control+a');
  });
  const writes=[],polls=[];
  page.on('request',request=>{
    if(new URL(request.url()).pathname.endsWith('/revision'))polls.push(performance.now());
    if(request.method()!=='POST')return;
    const op=new URL(request.url()).pathname.split('/').at(-1);
    if(!['preview','commit','preview-field-intent','commit-field-intent'].includes(op))return;
    const body=request.postDataJSON();
    writes.push({op,revision:body.expectedRevision,id:body.requestId,group:body.intent?.groupId??body.action?.groupId,
      cancel:body.action?.cancelGroup===true,direct:body.direct===true});
  });
  await step('保持焦点，每次写入完成后再键入下一个字母',async()=>{
    const start=performance.now();
    let value='';
    for(const key of text){
      value+=key;
      const shown={kind:'triggerValue',value};
      await measure(field,{name:'连续改名 · '+value,event:'keydown',key,feedback:shown,feedbackName:'input-value',
        complete:{all:[shown,ready,{kind:'request',operations:['commit-field-intent']}]}},()=>page.keyboard.press(key));
      assert.equal(await field.inputValue(),value);
      assert.ok(await field.evaluate(el=>document.activeElement===el));
    }
    const ms=performance.now()-start,checks=polls.filter(t=>t>=start).map(t=>t-start);
    await writeFile(join(dir,'revision-requests.json'),JSON.stringify({ms,checks},null,2));
    // Allow a poll on the boundary and one delayed notification. Each
    // completed input must not restart the session's three-second timer.
    assert.ok(checks.length<=1+Math.ceil(ms/3000),checks.length+' revision requests in '+Math.round(ms)+' ms');
    await writeFile(join(dir,'field-requests.json'),JSON.stringify(writes,null,2));
    const commits=writes.filter(w=>w.op==='commit-field-intent');
    assert.equal(commits.length,text.length);
    assert.equal(new Set(commits.map(w=>w.id)).size,text.length);
    assert.ok(commits[0].group&&commits.every((w,i)=>w.group===commits[0].group&&w.revision===commits[0].revision+i));
    await button('关闭编辑面板').click();await heading(text).waitFor();
  });
  await step('一次撤销恢复原名，一次重做恢复完整的新名称',async()=>{
    await button('撤销').click();await heading(title).waitFor();await waitReady();
    await button('重做').click();await heading(text).waitFor();await waitReady();
  });
  await step('下载并核对所有记录和未改动的原文件',async()=>{
    const changed=await download(ctx,'连续改名后');
    const edited=changed.records.find(r=>r.id===record.id);
    assert.ok(edited.revision>(record.revision??0));
    record.revision=edited.revision;record.fields.name=text;
    assert.deepEqual(changed,original);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
    if(process.env.MAILUO_REQUIRE_CONFIRMED_GROUP==='1'){
      const requests=JSON.parse(await readFile(join(dir,'field-requests.json'),'utf8'));
      assert.deepEqual(requests.map(w=>w.op),Array(text.length).fill('commit-field-intent'));
      assert.ok(requests.every(w=>w.direct));
    }
  });
}
