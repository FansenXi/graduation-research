// The tester reads glyph coordinates only. All selections are native mouse
// drags, and every edit, undo and reopen goes through a visible control.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {download,load} from '../authoring/files.mjs';

export async function dragText(page,element,phrase,occurrence=1){
  await element.scrollIntoViewIfNeeded();
  const points=await element.evaluate((p,{phrase,occurrence})=>{
    const text=p.firstChild;
    let at=-1;
    for(let i=0;i<occurrence;i++){
      at=text.data.indexOf(phrase,at+1);
      if(at===-1)throw Error('在本页找不到第 '+occurrence+' 处「'+phrase+'」');
    }
    const range=document.createRange();
    range.setStart(text,at);range.setEnd(text,at+phrase.length);
    const rects=[...range.getClientRects()],a=rects[0],b=rects.at(-1);
    return [a.left+0.6,a.y+a.height/2,b.right-0.6,b.y+b.height/2];
  },{phrase,occurrence});
  await page.mouse.move(points[0],points[1]);
  await page.mouse.down();
  await page.mouse.move(points[2],points[3],{steps:14});
  await page.mouse.up();
}

export async function run(ctx){
  const {page,step,openProject,button,dir}=ctx;
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),original=await load(file);
  const title='汉弗莱的回忆信',source=original.sources.find(s=>s.title.startsWith('汉弗莱·牛顿致'));
  const record=original.records.find(r=>r.fields.name===title);
  const version=original.sourceVersions.find(v=>v.sourceId===source.id);
  const quote=version.pages[0].text;
  const reader=page.getByRole('region',{name:'记录内容'});
  const recordQuotes=reader.locator('summary').filter({hasText:'记录引文'});
  const dialog=page.getByRole('dialog',{name:'摘引原文'});
  const article=reader.getByRole('article',{name:'引文 · '+source.title});
  async function selectLetter(layer){
    const group=page.getByRole('region',{name:'「'+layer+'」的节点和关系'});
    if(!await group.isVisible())await button('展开「'+layer+'」的内容').click();
    await group.getByRole('button',{name:/^汉弗莱的回忆信/}).first().click();
    await reader.getByRole('heading',{name:/^汉弗莱的回忆信/}).waitFor();
    assert.equal(await reader.locator('h2').count(),1);
  }
  async function save(name){
    const w=await download(ctx,name);
    await button('关闭项目文件').click();
    return w;
  }
  async function history(action){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
  }
  await openProject('newton');
  await step('从著作、书信与手稿点开汉弗莱的回忆信，原有引文仍只属于关系',async()=>{
    await selectLetter('著作、书信与手稿');
    await button('摘引原文',reader).waitFor();
    assert.equal(await recordQuotes.count(),0);
  });
  await step('就地查看第一封信，选取送印前誊写的原句',async()=>{
    await button('摘引原文',reader).click();
    assert.equal(await dialog.getByLabel('引文来源').inputValue(),source.id);
    await dragText(page,dialog.locator('.citation-page'),quote);
    assert.equal(await dialog.getByLabel('引文摘录').inputValue(),quote);
  });
  let draft;
  await step('登记到回忆信，保留原誊写关系、字段依据、审核状态和视图',async()=>{
    await button('引用选文',dialog).click();
    await dialog.getByRole('status').filter({hasText:'已引用 1 处'}).waitFor();
    await button('完成',dialog).click();
    await recordQuotes.click();
    await article.getByText('待人工确认').waitFor();
    assert.equal(await article.locator('mark').textContent(),quote);
    draft=await save('回忆信待核对');
    assert.equal(draft.citations.length,original.citations.length+1);
    const added=draft.citations.at(-1);
    assert.deepEqual(added.target,{kind:'record',id:record.id});
    assert.equal(added.status,'unverified');
    assert.deepEqual(added.locator,{sourceId:source.id,versionId:version.versionId,pageId:version.pages[0].pageId,
      range:{start:0,end:Array.from(quote).length},excerpt:quote});
    assert.deepEqual(added.originalLocator,added.locator);
    assert.deepEqual({...draft,citations:draft.citations.slice(0,-1)},original);
  });
  await step('同一段落不可重复登记，关闭不增加历史，撤销一次还原整个原件',async()=>{
    await button('摘引原文',reader).click();
    await dragText(page,dialog.locator('.citation-page'),quote);
    assert.ok(await button('已引用此处',dialog).isDisabled());
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    await history('撤销');
    assert.deepEqual(await save('撤销摘引'),original);
  });
  await step('重做后切到从观测到出版，另一张图中的回忆信也能读到同一引文',async()=>{
    await history('重做');
    assert.deepEqual(await save('重做摘引'),draft);
    await page.getByRole('combobox',{name:'当前视图',exact:true}).selectOption({label:'从观测到出版'});
    await selectLetter('《原理》：写作与付印');
    if(!await article.isVisible())await recordQuotes.click();
    await article.getByText('待人工确认').waitFor();
  });
  await step('明确确认定位，保存牛顿项目试作副本',async()=>{
    await button('核对定位',article).click();
    await button('确认当前定位',article).click();
    await article.getByText('已确认绑定位置').waitFor();
    const after=await save('牛顿项目·回忆信摘引');
    const expected=structuredClone(draft);
    expected.citations.at(-1).status='verified';
    assert.deepEqual(after,expected);
    assert.deepEqual(await readFile(file),bytes);
  });
  await step('返回首页并保留原会话',async()=>{
    await button('返回工作区首页').click();
    await button('返回首页',page.getByRole('dialog',{name:'未保存的修改'})).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'牛顿项目·回忆信摘引.mlproj'));
  await step('重新打开副本，在分类阅读核对已确认的第一封信',async()=>{
    await selectLetter('著作、书信与手稿');
    await recordQuotes.click();
    await article.getByText('已确认绑定位置').waitFor();
    assert.equal(await article.locator('mark').textContent(),quote);
    assert.deepEqual(await readFile(file),bytes);
  });
}
