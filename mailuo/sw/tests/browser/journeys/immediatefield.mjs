// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs immediatefield <new-directory> 1440
// MAILUO_REQUIRE_COALESCED=1 checks the optimized request budget as well.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,load} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,dir,openProject,step}=ctx;
  page.setDefaultTimeout(120000);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(source),copy=join(dir,'改名练习.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  const original=await load(copy);
  const {panel,heading,click}=readingMap(ctx);
  const title='白光由不同色光组成',text='Opticks 1704';
  const record=original.records.find(r=>r.fields.name===title);
  const field=page.locator('#field-name');
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  await openProject(copy);
  await step('点选白光发现，在编辑记录中选中原名',async()=>{
    await click(title,3);
    await button('编辑记录',panel).click();
    assert.equal(await field.inputValue(),title);
    await field.click();await page.keyboard.press('Control+a');
  });

  const previews=[],commits=[],historyPreviews=[],report={text,previews,commits,historyPreviews};
  page.on('request',request=>{
    if(request.method()==='POST'&&request.url().endsWith('/preview')){
      const {expectedRevision,action}=request.postDataJSON();
      historyPreviews.push({revision:expectedRevision,group:action?.groupId,cancel:action?.cancelGroup===true});
    }
  });
  const save=()=>writeFile(join(dir,'field.json'),JSON.stringify(report,null,2));
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route('**/*-field-intent',async route=>{
    const request=route.request(),body=request.postDataJSON();
    const items=request.url().endsWith('/commit-field-intent')?commits:previews;
    items.push({revision:body.expectedRevision,id:body.requestId,group:body.intent.groupId,
      value:body.intent.edits[0].value,direct:body.direct===true,previewId:body.previewId});
    if(items===commits&&commits.length===1)await gate;
    await route.continue();
  });
  try{
    await step('暂扣首次写入，连续键入完整的英文名称和年份',async()=>{
      await field.evaluate(el=>{
        const events=[];
        el.addEventListener('input',event=>{
          const at=performance.now(),entry={value:el.value};
          entry.eventMarker=window.__journeyTiming?.mark(event);
          events.push(entry);
          requestAnimationFrame(()=>{
            entry.frameMs=performance.now()-at;
            entry.displayed=el.value;
          });
        },{capture:true});
        window.__fieldEvents=events;
      });
      await Promise.all([page.waitForRequest('**/commit-field-intent'),page.keyboard.type(text[0])]);
      await page.keyboard.type(text.slice(1),{delay:25});
      await page.waitForFunction(()=>window.__fieldEvents.at(-1)?.frameMs!==undefined);
      report.inputs=await page.evaluate(()=>window.__fieldEvents);
      await save();
      assert.deepEqual(report.inputs.map(e=>e.value),Array.from(text,(_,i)=>text.slice(0,i+1)));
      assert.equal(report.inputs.at(-1).displayed,text);
      assert.equal(await field.inputValue(),text);
      assert.equal(commits.length,1);
      assert.equal(commits[0].value,text[0]);
    });
    await step('按 Tab 离开名称，放行写入并检查请求',async()=>{
      await page.keyboard.press('Tab');
      assert.ok(!await field.evaluate(el=>document.activeElement===el));
      const start=performance.now();
      release();
      await ready();
      report.releaseToReadyMs=performance.now()-start;
      await save();
      console.log('字段预览',previews.length,'历史预览',historyPreviews.length,'提交',commits.length,'放行至可下载',report.releaseToReadyMs);
      assert.equal(await field.inputValue(),text);
      assert.equal(commits.at(-1).value,text);
      const direct=commits[0].direct;
      if(process.env.MAILUO_REQUIRE_DIRECT_FIELDS==='1')assert.ok(direct,'必须使用协商后的单请求字段提交');
      assert.equal(previews.length,direct?0:commits.length);
      if(process.env.MAILUO_REQUIRE_CONFIRMED_GROUP==='1')assert.deepEqual(historyPreviews,[]);
      assert.ok(commits.every(item=>item.direct===direct&&(direct?item.previewId===undefined:!!item.previewId)));
      assert.equal(new Set(commits.map(item=>item.group)).size,1);
      assert.equal(new Set(commits.map(item=>item.id)).size,commits.length);
      await button('关闭编辑面板').click();await heading(text).waitFor();
    });
    await step('撤销一次，恢复完整的原名',async()=>{
      await button('撤销').click();await heading(title).waitFor();await ready();
    });
    await step('重做一次，恢复完整的英文名称和年份',async()=>{
      await button('重做').click();await heading(text).waitFor();await ready();
    });
    await step('下载副本，核对只修改了一条记录的名称',async()=>{
      const changed=await download(ctx,'改名后');
      const edited=changed.records.find(r=>r.id===record.id);
      assert.ok(edited.revision>(record.revision??0));
      record.revision=edited.revision;
      record.fields.name=text;
      assert.deepEqual(changed,original);
      assert.deepEqual(await readFile(source),bytes);
      assert.deepEqual(await readFile(copy),bytes);
      if(process.env.MAILUO_REQUIRE_COALESCED==='1')
        assert.deepEqual(commits.map(item=>item.value),[text[0],text]);
    });
  }finally{
    release();
    await page.unrouteAll({behavior:'wait'});
    await save();
  }
}
