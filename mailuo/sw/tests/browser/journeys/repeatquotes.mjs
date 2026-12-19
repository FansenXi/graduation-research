import assert from 'node:assert/strict';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';
import {chooseCommand} from '../authoring/menus.mjs';
import {readingMap} from './linked.mjs';
import {dragText} from './recordquote.mjs';

// Synthetic material for an author who already has a topic and then finds
// conflicting sources. No prebuilt session or direct application commands.
export async function run(ctx){
  const {page,step,button,openProject,dir}=ctx;
  const {center,count,heading}=readingMap(ctx);
  const pairs=[
    ['值班交接','🌊 22时10分照明中断。\n22时40分接通备用电源。清晨补记。'],
    ['检修记录','22时08分触发报警。22时32分接通备用电源。22时40分恢复照明。'],
  ];
  const topic='备用电源何时接通';
  const dialog=page.getByRole('dialog',{name:'摘引原文'});
  const selector=dialog.getByLabel('引文来源',{exact:true});
  const text=dialog.locator('.citation-page');
  const labels=page.getByRole('region',{name:'记录内容'});
  const status=dialog.getByRole('status');
  const save=async name=>{
    const result=await download(ctx,name);await button('关闭项目文件').click();return result;
  };
  const add=async (phrase,n)=>{
    await dragText(page,text,phrase);
    await button('引用选文',dialog).click();
    await status.filter({hasText:'已引用 '+n+' 处'}).waitFor();
    assert.equal(await dialog.getByLabel('引文摘录').inputValue(),'');
  };
  const chooseTopic=async()=>{
    await settle(page);await page.mouse.click(...await center(topic));await heading(topic).waitFor();
  };
  await step('在空项目先建有多个疑点的图，再登记两份不同记录',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await outline.getByLabel('大纲内容').fill('灯塔停电\n  '+topic+'\n  故障报警时间\n  恢复照明时间');
    await button('添加',outline).click();await count(4);
    await chooseCommand(button,'资料','管理来源');
    for(const [name,content] of pairs){
      await page.getByLabel('来源标题',{exact:true}).fill(name);
      await page.getByLabel('正文',{exact:true}).fill(content);
      await button('创建来源').click();
      await page.locator('.source-entry').filter({hasText:name}).waitFor();
    }
    await button('关闭编辑面板').click();await button('适配视图').click();
    await chooseTopic();
  });
  let baseline,sourceIds,added,target;
  const selections=['22时40分接通备用电源','清晨补记','22时32分接通备用电源','22时40分恢复照明'];
  await step('只开一次摘引窗口，在第一份资料连续摘取两处，禁止重复',async()=>{
    baseline=await save('原稿');
    target=baseline.records.find(r=>r.fields.name===topic).id;
    sourceIds=pairs.map(([name])=>baseline.sources.find(s=>s.title===name).id);
    await button('摘引原文',labels).click();await selector.selectOption(sourceIds[0]);
    await add(selections[0],1);
    assert.equal(await selector.inputValue(),sourceIds[0]);
    await dragText(page,text,selections[0]);
    assert.ok(await button('已引用此处',dialog).isDisabled());
    await add(selections[1],2);
  });
  await step('切换资料后没有沿用旧选区，摘录另外两处',async()=>{
    await dragText(page,text,'照明中断');
    await selector.selectOption(sourceIds[1]);
    assert.equal(await dialog.getByLabel('引文摘录').inputValue(),'');
    assert.equal(await text.textContent(),pairs[1][1]);
    await add(selections[2],3);await add(selections[3],4);
  });
  await step('结束摘引，逐项复核来源、题目、原句和字符偏移',async()=>{
    await button('完成',dialog).click();await dialog.waitFor({state:'hidden'});
    added=await save('连续摘引');
    assert.equal(added.citations.length,4);
    for(const [i,citation] of added.citations.entries()){
      const n=i<2?0:1,src=pairs[n][1],excerpt=selections[i];
      const from=Array.from(src.slice(0,src.indexOf(excerpt))).length;
      assert.deepEqual(citation.target,{kind:'record',id:target});
      assert.equal(citation.locator.sourceId,sourceIds[n]);
      assert.equal(citation.locator.excerpt,excerpt);
      assert.deepEqual(citation.locator.range,{start:from,end:from+Array.from(excerpt).length});
      assert.deepEqual(citation.originalLocator,citation.locator);
      assert.equal(citation.status,'unverified');
    }
    assert.deepEqual(added.records,baseline.records);
    assert.deepEqual(added.views,baseline.views);
    assert.deepEqual(added.sourceVersions,baseline.sourceVersions);
  });
  await step('撤销只删除最后一段引文，重做逐字还原',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const undo=await save('撤销一次');
    assert.deepEqual(undo.citations,added.citations.slice(0,3));
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual(await save('重做一次'),added);
  });
  await step('离开原会话后打开下载文件',async()=>{
    await button('返回工作区首页').click();
    const confirm=button('返回首页');await confirm.or(button('新建项目')).first().waitFor();
    if(await confirm.isVisible())await confirm.click();
    await button('打开项目').waitFor();
  });
  await openProject(join(dir,'连续摘引.mlproj'));
  await step('重开后旧引文仍防重，关闭摘引窗口不会多写一条',async()=>{
    await button('适配视图').click();await chooseTopic();
    await button('摘引原文',labels).click();
    await selector.selectOption(sourceIds[1]);await dragText(page,text,selections[3]);
    assert.ok(await button('已引用此处',dialog).isDisabled());
    await button('关闭',dialog).click();assert.deepEqual(await save('重开后'),added);
  });
}
