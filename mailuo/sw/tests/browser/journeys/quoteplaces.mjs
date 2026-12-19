import {chooseCommand} from '../authoring/menus.mjs';
// Synthetic exercise. The two occurrences are intentionally the same string,
// following a supplementary character and a line break in the second page.
import assert from 'node:assert/strict';
import {download} from '../authoring/files.mjs';
import {dragText} from './recordquote.mjs';

export async function run(ctx){
  const {page,button,step,openProject}=ctx;
  const title='摘引练习 · 模拟校稿单',excerpt='核对日期';
  const first='🌒 初稿\n一、核对日期\n二、核对日期，再核对人名。',revised='修订：'+first;
  const source=page.locator('.source-entry').filter({has:page.locator('summary').filter({hasText:title})});
  const dialog=page.getByRole('dialog',{name:'摘引原文'});
  const label=(name,host=page)=>host.getByLabel(name,{exact:true});
  const reader=page.getByRole('region',{name:'记录内容'});
  const quote=reader.getByRole('article',{name:'引文 · '+title});
  const rangeFor=text=>{
    const start=Array.from(text.slice(0,text.lastIndexOf(excerpt))).length;
    return {start,end:start+Array.from(excerpt).length};
  };
  async function save(name){
    const w=await download(ctx,name);
    await button('关闭项目文件').click();
    return w;
  }
  await openProject('newton');
  await step('登记两页模拟校稿单，第二页有表情符号、换行和两处相同原句',async()=>{
    await chooseCommand(button,'资料','管理来源');
    await label('来源标题').fill(title);
    await button('创建来源').click();
    await source.locator('summary').first().click();
    await button('添加正文版本',source).click();
    await label('版本名称',source).fill('初稿');
    for(const [name,text] of [['目录','校稿单'],['正文页',first]]){
      await button('添加页面',source).click();
      await label('页面名称',source).last().fill(name);
      await label('正文',source).last().fill(text);
    }
    await button('保存正文版本',source).click();
    await source.getByText('初稿 · 共 2 页').waitFor();
    await button('添加正文版本',source).click();
    await label('版本名称',source).fill('修订稿');
    await label('正文',source).last().fill(revised);
    await button('保存正文版本',source).click();
    await source.getByText('修订稿 · 共 2 页').waitFor();
    await button('关闭编辑面板').click();
  });
  const before=await save('模拟校稿单');
  const group=page.getByRole('region',{name:'「科学发现」的节点和关系'});
  await step('从现有主题选另一项来源，切换页面或版本不沿用旧选文',async()=>{
    await button('展开「科学发现」的内容').click();
    await group.getByRole('button',{name:/^用引力解释天体运动/}).first().click();
    await button('摘引原文',reader).click();
    await label('引文来源',dialog).selectOption({label:title});
    await label('引文页',dialog).selectOption({label:'正文页'});
    await dragText(page,dialog.locator('.citation-page'),excerpt,1);
    assert.equal(await label('引文摘录',dialog).inputValue(),excerpt);
    await label('引文页',dialog).selectOption({label:'目录'});
    assert.equal(await label('引文摘录',dialog).inputValue(),'');
    await dragText(page,dialog.locator('.citation-page'),'校稿单');
    await label('引文版本',dialog).selectOption({label:'初稿'});
    assert.equal(await label('引文摘录',dialog).inputValue(),'');
    assert.equal(await button('引用选文',dialog).count(),0);
    await label('引文页',dialog).selectOption({label:'正文页'});
    await dragText(page,dialog.locator('.citation-page'),excerpt,2);
    assert.equal(await label('引文摘录',dialog).inputValue(),excerpt);
  });
  await step('引用第二处，再打开修订稿，待核对的候选不自动高亮',async()=>{
    await button('引用选文',dialog).click();
    await dialog.getByRole('status').filter({hasText:'已引用 1 处'}).waitFor();
    await button('完成',dialog).click();
    await reader.locator('summary').filter({hasText:'记录引文'}).click();
    await quote.getByText('需重新定位').waitFor();
    assert.equal(await quote.locator('mark').count(),0);
    assert.equal(await quote.getByRole('list',{name:'同页候选'}).getByRole('listitem').count(),2);
    const w=await save('第二处原文');
    const added=w.citations.at(-1);
    assert.equal(added.status,'unverified');
    assert.deepEqual(added.locator.range,rangeFor(first));
    assert.equal(added.locator.excerpt,excerpt);
    assert.equal(added.locator.pageId,w.sourceVersions.at(-2).pages[1].pageId);
    assert.equal(added.locator.versionId,w.sourceVersions.at(-2).versionId);
    assert.deepEqual({...w,citations:w.citations.slice(0,-1)},before);
  });
  await step('人工选择修订稿第二处，保留初稿位置和记录审核状态',async()=>{
    await button('核对定位',quote).click();
    await button('确认新位置 · 候选 2',quote).click();
    await quote.getByText('已确认绑定位置').waitFor();
    assert.equal(await quote.locator('mark').innerText(),excerpt);
    await button('查看旧版依据',quote).click();
    const w=await save('确认新位置');
    const added=w.citations.at(-1);
    assert.deepEqual(added.locator.range,rangeFor(revised));
    assert.equal(added.locator.versionId,w.sourceVersions.at(-1).versionId);
    assert.deepEqual(added.originalLocator.range,rangeFor(first));
    assert.deepEqual(added.history,[added.originalLocator]);
    assert.equal(added.status,'verified');
    assert.deepEqual({...w,citations:w.citations.slice(0,-1)},before);
  });
  await step('再给一条关系引用同一版同一位置，与记录引文分开保存',async()=>{
    await group.getByRole('button',{name:/阅读编排/}).click();
    const form=page.getByRole('region',{name:'引用与版本证据'});
    await form.locator('summary').filter({hasText:'登记引文'}).click();
    await label('引文来源',form).selectOption({label:title});
    await label('引文页',form).selectOption({label:'正文页'});
    await form.locator('summary').filter({hasText:'查看本页正文'}).click();
    await dragText(page,form.locator('.citation-form .citation-page'),excerpt,2);
    await button('引用选文',form).click();
    await form.getByRole('article',{name:'引文 · '+title}).getByText('待人工确认').waitFor();
    const w=await save('记录与关系各自摘引');
    assert.deepEqual(w.citations.slice(-2).map(c=>c.target.kind),['record','relation']);
    assert.deepEqual(w.citations.at(-1).locator,w.citations.at(-2).locator);
    assert.equal(w.citations.at(-1).status,'unverified');
    assert.deepEqual({...w,citations:w.citations.slice(0,-2)},before);
  });
}
