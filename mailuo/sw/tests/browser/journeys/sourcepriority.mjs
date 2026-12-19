// Verify the selected record's sources before choosing a different source explicitly.
import assert from 'node:assert/strict';
import {download,load} from '../authoring/files.mjs';
import {dragText} from './recordquote.mjs';

export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const original=await load(file);
  const record=original.records.find(item=>item.id==='local:event-comet-prediction');
  const other=original.sources.find(item=>item.id==='src:humphrey');
  const version=original.sourceVersions.find(item=>item.sourceId===other.id);
  const reader=page.getByRole('region',{name:'记录内容'});
  const dialog=page.getByRole('dialog',{name:'摘引原文'});
  await openProject('newton');
  await step('打开彗星预言的摘引窗口',async()=>{
    await button('展开「小事件」的内容').click();
    await page.getByRole('region',{name:'「小事件」的节点和关系'}).getByRole('button',{name:/^1705 年预言彗星回归/}).first().click();
    await button('摘引原文',reader).click();
  });
  await step('关联出处优先，尚无正文时不展示其他文献',async()=>{
    assert.ok(record.fields.source_ids.includes(await dialog.getByLabel('引文来源').inputValue()));
    assert.equal(await dialog.locator('.citation-page').count(),0);
    await dialog.getByText('这个来源暂无正文版本。').waitFor();
  });
  const body=dialog.locator('.citation-page');let before,whileSelected;
  await step('主动选择其他文献，记下正文的位置',async()=>{
    await dialog.getByLabel('引文来源').selectOption(other.id);
    assert.equal(await dialog.locator('.citation-page').textContent(),version.pages[0].text);
    before=await body.boundingBox();
  });
  await step('拖选原文，正文和摘录栏应留在原位',async()=>{
    await dragText(page,body,version.pages[0].text);
    whileSelected=await body.boundingBox();
  });
  await step('引用后正文仍在原位，原先的来源不受影响',async()=>{
    await button('引用选文',dialog).click();
    await dialog.getByRole('status').filter({hasText:'已引用 1 处'}).waitFor();
    const after=await body.boundingBox();
    console.log('page',{before,whileSelected,after});
    assert.deepEqual(whileSelected,before);assert.deepEqual(after,before);
    await button('完成',dialog).click();
    const saved=await download(ctx,'主动选择其他来源');
    const citation=saved.citations.at(-1);
    assert.deepEqual(citation.target,{kind:'record',id:record.id});
    assert.equal(citation.locator.sourceId,other.id);
    assert.equal(citation.locator.excerpt,version.pages[0].text);
    assert.deepEqual({...saved,citations:saved.citations.slice(0,-1)},original);
  });
}
