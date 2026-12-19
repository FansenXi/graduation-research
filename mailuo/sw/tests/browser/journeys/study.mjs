import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';

// This material is a synthetic cataloguing exercise, separate from the supplied historical sources.
export async function run({page,button,step,dir,openProject}){
  page.setDefaultTimeout(60000);
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),{workspace:base}=await decodeProject(bytes);
  const practice=join(dir,'来源练习.mlproj'),copy=join(dir,'来源与引文.mlproj');
  await writeFile(practice,bytes,{flag:'wx'});
  const original='模拟材料 · 阅读笔记',title='模拟材料 · 彗星阅读笔记',location='练习册第 3 页';
  const excerpt='比较历次观测记录',initial='练习：'+excerpt+'。',revised='练习：先列日期，再'+excerpt+'。';
  const label=(name,host=page)=>host.getByLabel(name,{exact:true});
  const sourceEntry=page.locator('details').filter({has:page.locator('summary').filter({hasText:title})});
  const article=page.getByRole('article',{name:'引文 · '+title,exact:true});
  async function openRelation(){
    const layer=page.getByRole('region',{name:'「科学发现」的节点和关系'});
    if(!await layer.isVisible())await button('展开「科学发现」的内容').click();
    await layer.getByRole('button',{name:/阅读编排/}).click();
    await page.getByRole('region',{name:'引用与版本证据'}).waitFor();
  }
  await openProject(practice);
  await step('在来源目录新建模拟笔记并填写档案定位',async()=>{
    await chooseCommand(button,'资料','管理来源');
    await label('来源标题').fill(original);
    await label('链接或档案定位').fill(location);
    await button('创建来源').click();
    await page.locator('summary').filter({hasText:original}).waitFor();
  });
  await step('修改标题，在来源目录核对新名称和定位',async()=>{
    const entry=page.locator('details').filter({has:page.locator('summary').filter({hasText:original})});
    await entry.locator('summary').first().click();
    await button('编辑此来源',entry).click();
    await label('来源标题').fill(title);
    await label('来源标题').blur();
    await sourceEntry.getByText(location,{exact:true}).waitFor();
    assert.equal(await page.locator('summary').filter({hasText:original}).count(),0);
  });
  await step('添加初稿，先核对空正文提示，再填写一页正文保存',async()=>{
    await button('添加正文版本',sourceEntry).click();
    await label('版本名称',sourceEntry).fill('初稿');
    await button('保存正文版本',sourceEntry).click();
    await sourceEntry.getByRole('alert').filter({hasText:'请至少添加一页正文'}).waitFor();
    await button('添加页面',sourceEntry).click();
    await label('页面名称',sourceEntry).fill('笔记页');
    await label('正文',sourceEntry).fill(initial);
    await button('保存正文版本',sourceEntry).click();
    await sourceEntry.getByText('初稿 · 笔记页',{exact:true}).waitFor();
  });
  await step('从初稿另建修订稿，保留页名并在摘录前插入文字',async()=>{
    await button('添加正文版本',sourceEntry).click();
    assert.equal(await label('正文',sourceEntry).inputValue(),initial);
    await label('版本名称',sourceEntry).fill('修订稿');
    await label('正文',sourceEntry).fill(revised);
    await button('保存正文版本',sourceEntry).click();
    await sourceEntry.getByText('修订稿 · 笔记页',{exact:true}).waitFor();
  });
  await step('打开科学发现中的阅读编排，为这条关系选择笔记初稿',async()=>{
    await button('关闭编辑面板').click();
    await openRelation();
    await page.locator('summary').filter({hasText:'登记引文'}).click();
    await label('引文来源').selectOption({label:title});
    await label('引文版本').selectOption({label:'初稿'});
    await page.locator('summary').filter({hasText:'查看本页正文'}).click();
    await page.getByText(initial,{exact:true}).waitFor();
  });
  await step('检查错误摘录无法引用，再用原文登记并核对待确认状态',async()=>{
    await label('引文摘录').fill('与初稿不相符的摘录');
    await page.getByText('本页没有与摘录完全一致的文字。',{exact:true}).waitFor();
    await label('引文摘录').fill(excerpt);
    await button('引用此处 · 候选 1').click();
    await article.getByText('待人工确认',{exact:true}).waitFor();
    await label('核对目标版本',article).selectOption({label:'初稿'});
    assert.equal(await article.locator('mark').innerText(),excerpt);
  });
  await step('切到修订稿，查看旧版依据，确认同页新位置',async()=>{
    await label('核对目标版本',article).selectOption({label:'修订稿'});
    await article.getByText('需重新定位',{exact:true}).waitFor();
    assert.equal(await article.locator('mark').count(),0);
    await button('查看旧版依据',article).click();
    assert.equal(await article.locator('mark').innerText(),excerpt);
    await button('确认新位置 · 候选 1',article).click();
    await article.getByText('已确认绑定位置',{exact:true}).waitFor();
    await article.getByText('修订稿 · 笔记页',{exact:true}).waitFor();
  });
  await step('下载副本，逐项核对来源、版本、引文位置和原有材料',async()=>{
    const [download]=await Promise.all([page.waitForEvent('download'),button('下载副本').click()]);
    await download.saveAs(copy);
    const {workspace:w}=await decodeProject(await readFile(copy));
    for(const key of ['sources','sourceVersions','citations']){
      assert.equal(w[key].length,base[key].length+(key==='sourceVersions'?2:1),key);
      assert.deepEqual(w[key].slice(0,base[key].length),base[key],key);
    }
    for(const key of ['records','relations','views','contexts'])assert.deepEqual(w[key],base[key],key);
    const source=w.sources.at(-1),citation=w.citations.at(-1);
    assert.equal(source.title,title);
    assert.equal(source.uri,location);
    assert.deepEqual(citation.target,{kind:'relation',id:base.relations.find(r=>r.fields.name==='牛顿的彗星轨道方法与哈雷预言').id});
    assert.equal(citation.status,'verified');
    for(const [locator,text,version] of [[citation.originalLocator,initial,'初稿'],[citation.locator,revised,'修订稿']]){
      const v=w.sourceVersions.find(row=>row.versionId===locator.versionId);
      assert.equal(v.label,version);
      assert.equal(v.sourceId,source.id);
      assert.equal(locator.sourceId,source.id);
      assert.equal(locator.excerpt,excerpt);
      assert.equal(v.pages.find(p=>p.pageId===locator.pageId).text,text);
      assert.deepEqual(locator.range,{start:text.indexOf(excerpt),end:text.indexOf(excerpt)+excerpt.length});
    }
    assert.deepEqual(await readFile(file),bytes);
    assert.deepEqual(await readFile(practice),bytes);
    await button('关闭项目文件').click();
  });
  await step('从工作区返回首页，保留原会话',async()=>{
    await button('返回工作区首页').click();
    await button('返回首页',page.getByRole('dialog',{name:'未保存的修改'})).click();
    await button('新建项目').waitFor();
  });
  await openProject(copy);
  await step('重开后复查引文，旧稿和修订稿保留各自的摘录位置',async()=>{
    await openRelation();
    await article.getByText('已确认绑定位置',{exact:true}).waitFor();
    await button('查看旧版依据',article).click();
    assert.ok((await article.innerText()).includes(initial));
    assert.ok((await article.innerText()).includes(revised));
    assert.deepEqual(await article.locator('mark').allTextContents(),[excerpt,excerpt]);
  });
}
