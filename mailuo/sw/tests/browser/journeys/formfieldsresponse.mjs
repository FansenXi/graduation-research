// Edit an existing record and source in a populated project. Each timed text
// sample starts at one actual key; the preceding typing is outside the clock.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download} from '../authoring/files.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx,measure=edgeResponse(ctx);
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const copy=join(dir,'编辑记录副本.mlproj');await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy);
  const title='预言彗星再次回归',sourceTitle='Reading Notes',location='Shelf 3';
  const ready={kind:'button',label:'下载副本',enabled:true};
  const committed={kind:'request',operations:['commit','commit-field-intent']};
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const panel=page.getByRole('region',{name:'选中节点操作'});
  const entry=title=>page.locator('details.source-entry').filter({has:page.locator('summary',{hasText:title})});
  await openProject(copy);
  let before,recordAfter,created;
  await step('下载原项目并选择一条科学发现',async()=>{
    before=await save('记录编辑前');const search=page.getByLabel('搜索知识对象');await search.click();await page.keyboard.insertText(title);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+title)}).first().click();
    await panel.getByRole('heading',{name:title,exact:true}).waitFor();await button('编辑记录',panel).click();
  });
  const original=before.records.find(record=>record.fields.name===title);assert.ok(original);
  const values={description:original.fields.description+'A',date_hint:(original.fields.date_hint??'')+'1'};
  for(const [field,key,name] of [['description','A','说明'],['date_hint','1','时间']])await step('编辑记录'+name+'的末尾字符',async()=>{
    const input=page.locator('#field-'+field);assert.equal(await input.inputValue(),original.fields[field]??'');
    await input.click();await page.keyboard.press('Control+End');
    const shown={kind:'triggerValue',value:values[field]};
    await measure(input,{name:'记录字段 · '+name,event:'keydown',key,feedback:shown,feedbackName:'input-value',
      complete:{all:[shown,ready,committed]}},()=>page.keyboard.press(key));
    await input.press('Tab');assert.equal(await input.inputValue(),values[field]);
  });
  await step('为记录选择一条已有参考来源',async()=>{
    const search=page.getByRole('searchbox',{name:'搜索添加参考来源',exact:true});
    await search.click();await page.keyboard.type('NASA');
    const added={kind:'button',label:'移除参考来源第 3 个来源'};
    await measure(search,{name:'记录字段 · 添加参考来源',event:'keydown',key:'Enter',feedback:added,feedbackName:'reference-added',
      complete:{all:[added,ready,committed]}},()=>page.keyboard.press('Enter'));
  });
  await step('下载并逐项核对记录字段及其他内容',async()=>{
    await button('关闭编辑面板').click();recordAfter=await save('记录编辑后');
    const actual=recordAfter.records.find(record=>record.id===original.id),expected=structuredClone(before);
    const target=expected.records.find(record=>record.id===original.id);assert.ok(actual.revision>(target.revision??0));
    target.revision=actual.revision;target.fields.description=values.description;target.fields.date_hint=values.date_hint;
    target.fields.source_ids.push('src:nasa-comet-return-1758');assert.deepEqual(recordAfter,expected);
  });
  await step('打开来源表单并输入标题与定位',async()=>{
    await button('资料').click();const open=button('管理来源');await measure(open,{name:'来源 · 打开表单',event:'click',
      complete:{all:[{kind:'text',selector:'label.field',text:'来源标题'},
        {kind:'text',selector:'label.field',text:'链接或档案定位'}]}},()=>open.click());
    const titleInput=page.getByLabel('来源标题',{exact:true}),uri=page.getByLabel('链接或档案定位',{exact:true});
    await titleInput.click();await page.keyboard.type('Reading Note');
    await measure(titleInput,{name:'新来源 · 标题键入',event:'keydown',key:'s',
      complete:{kind:'triggerValue',value:sourceTitle}},()=>page.keyboard.press('s'));
    await uri.click();await page.keyboard.type('Shelf ');
    await measure(uri,{name:'新来源 · 定位键入',event:'keydown',key:'3',
      complete:{kind:'triggerValue',value:location}},()=>page.keyboard.press('3'));
  });
  await step('创建来源并下载核对',async()=>{
    const create=button('创建来源');await measure(create,{name:'来源 · 创建',event:'click',complete:{all:[
      {kind:'text',selector:'[role="status"]',text:'已更新工作区'},ready,{kind:'request',operations:['commit-source-authoring']}]}},()=>create.click());
    await entry(sourceTitle).locator('summary').first().scrollIntoViewIfNeeded();await entry(sourceTitle).locator('summary').first().waitFor();
    created=await save('来源创建后');const item=created.sources.find(s=>s.title===sourceTitle);
    assert.ok(item);assert.equal(item.uri,location);const expected=structuredClone(recordAfter);expected.sources.push(item);assert.deepEqual(created,expected);
  });
  await step('打开刚创建的来源，编辑已有标题与定位',async()=>{
    const item=entry(sourceTitle);await item.locator('summary').first().click();await button('编辑此来源',item).click();
    for(const [label,key,value] of [['来源标题','X',sourceTitle+'X'],['链接或档案定位','1',location+'1']]){
      const input=page.getByLabel(label,{exact:true});await input.click();await page.keyboard.press('End');
      const shown={kind:'triggerValue',value};
      await measure(input,{name:'已有来源 · '+label,event:'keydown',key,feedback:shown,feedbackName:'input-value',
        complete:{all:[shown,ready,committed]}},()=>page.keyboard.press(key));
      await input.press('Tab');assert.equal(await input.inputValue(),value);
    }
  });
  await step('下载并复核来源内容和所有未编辑数据',async()=>{
    const result=await save('来源编辑后'),old=created.sources.find(s=>s.title===sourceTitle),actual=result.sources.find(s=>s.id===old.id);
    const expected=structuredClone(created),item=expected.sources.find(s=>s.id===old.id);item.title=sourceTitle+'X';item.uri=location+'1';
    if(actual.revision!==undefined)item.revision=actual.revision;
    assert.deepEqual(result,expected);assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
