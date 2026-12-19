import {chooseCommand} from '../authoring/menus.mjs';
// Start with research material, before there is a single object on the map.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {download,config} from '../authoring/files.mjs';
import {dragText} from './recordquote.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx;
  const label=(name,host=page)=>host.getByLabel(name,{exact:true});
  const source='屋顶观测札记（模拟）',version='观测初稿',root='月面边缘为何变暗';
  const phrase='月面边缘变暗',text='🌒 21:00 月面边缘变暗，镜片有雾。\n22:00 擦净镜片后，月面边缘变暗的现象减弱。';
  const note='两次观测条件不同。\n先排除镜片起雾的影响。';
  const entry=page.locator('.source-entry').filter({has:page.locator('summary').filter({hasText:source})});
  const writing=page.getByRole('dialog',{name:'主题写作'});
  const reader=page.getByRole('region',{name:'记录内容'});
  const body=label('主题笔记',writing);
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  await step('从空项目登记两页观察资料',async()=>{
    await button('新建项目').click();await chooseCommand(button,'资料','管理来源');
    await label('来源标题').fill(source);await button('创建来源').click();
    await entry.locator('summary').first().click();await button('添加正文版本',entry).click();
    await label('版本名称',entry).fill(version);
    for(const [name,value] of [['仪器','折射望远镜'],['观测记录',text]]){
      await button('添加页面',entry).click();
      await label('页面名称',entry).last().fill(name);await label('正文',entry).last().fill(value);
    }
    await button('保存正文版本',entry).click();
    await entry.getByText(version+' · 共 2 页').waitFor();
  });
  const before=await save('观测资料');
  assert.equal(before.records.length,0);
  await step('翻到第二页，鼠标选中重复原句的第二处',async()=>{
    await entry.getByText(version+' · 共 2 页').click();
    await label(version+'的页面').selectOption({label:'观测记录'});
    await dragText(page,entry.locator('.citation-page'),phrase,2);
  });
  await step('从选文提炼主题，第一页和同文第一处都不能替代选区',async()=>{
    await button('从原文提炼主题',entry).click();
    assert.equal(await label('主题名称',writing).inputValue(),phrase);
    assert.equal(await label('资料一正文',writing).inputValue(),text);
    const selection=writing.getByRole('list',{name:'待保存引文'});
    await selection.getByText(phrase,{exact:true}).waitFor();
    await label('主题名称',writing).fill(root);
    await body.fill(note);
    await button('移除第 1 条选文',writing).click();
    assert.ok(await button('创建主题',writing).isDisabled());
    await button('收下选文',writing).click();
    await label('资料一页面',writing).selectOption({label:'仪器'});
    await selection.getByRole('button').first().click();
    await writing.locator('mark').filter({hasText:phrase}).waitFor();
    assert.equal(await label('资料一正文',writing).inputValue(),text);
    assert.ok(await button('收下选文',writing).isDisabled());
  });
  let first,second;
  await step('创建首个主题，下载项目并检查原文的码点位置、页面和来源',async()=>{
    await button('创建主题',writing).click();
    await page.getByRole('status').filter({hasText:/^已创建主题，已保存 1 条引文$/}).waitFor();
    await reader.getByRole('heading',{name:root,exact:true}).waitFor();
    await reader.getByText(note).waitFor();
    first=await save('首个主题');
    assert.equal(first.records.length,1);
    const record=first.records[0],citation=first.citations[0],locator=citation.locator;
    assert.equal(first.citations.length,1);
    assert.equal(record.fields.name,root);assert.equal(record.mailuoNote,note);
    assert.deepEqual(citation.target,{kind:'record',id:record.id});
    const start=Array.from(text.slice(0,text.lastIndexOf(phrase))).length;
    assert.deepEqual(locator,{sourceId:first.sources[0].id,versionId:first.sourceVersions[0].versionId,
      pageId:first.sourceVersions[0].pages[1].pageId,excerpt:phrase,range:{start,end:start+Array.from(phrase).length}});
    assert.equal(citation.status,'unverified');assert.deepEqual(citation.originalLocator,locator);
    assert.deepEqual(first.sourceVersions,before.sourceVersions);
    assert.deepEqual(first.sources,before.sources);
    assert.deepEqual(first.relations,[]);
    assert.equal(config(first).nodeDisplays[0].entityId,record.id);
    assert.equal(config(first).nodeDisplays[0].mailuoParentDisplayId,undefined);
  });
  const next=note+'\n\n对照仪器登记页，下一次固定镜片清洁时间。';
  await step('继续写作，点击引文回原页，追加另一页的引文和两段笔记',async()=>{
    await button('继续写作',reader).click();
    assert.equal(await body.inputValue(),note);
    await writing.getByRole('list',{name:'已存引文'}).getByRole('button').first().click();
    await writing.locator('mark').filter({hasText:phrase}).waitFor();
    await label('资料一页面',writing).selectOption({label:'仪器'});
    await label('资料一查找原句',writing).fill('折射望远镜');await button('收下选文',writing).click();
    await body.press('Control+End');await body.press('Enter');await body.press('Enter');
    await page.keyboard.insertText(next.slice(note.length+2));
    await page.keyboard.press('Escape');
    await button('返回写作',writing).click();assert.equal(await body.inputValue(),next);
    await body.press('Control+s');
    await writing.getByText('已存本机',{exact:true}).waitFor();
    assert.equal(await label('资料一正文',writing).inputValue(),'折射望远镜');
    assert.equal(await body.inputValue(),next);
  });
  await step('保存后原位续写，明确放弃最后一段草稿',async()=>{
    await body.press('End');await page.keyboard.insertText('这段不保存');
    await button('关闭',writing).click();await button('放弃修改',writing).click();
    second=await save('完成的观测笔记');
    assert.equal(second.records[0].mailuoNote,next);assert.equal(second.citations.length,2);
    assert.deepEqual(second.citations[0],first.citations[0]);
    assert.equal(second.citations[1].locator.excerpt,'折射望远镜');
    assert.deepEqual(second.views,first.views);
  });
  for(const [action,expected] of [['撤销',first],['重做',second]]){
    await step(action+'一次，同时核对笔记与引文',async()=>{
      await button(action).click();await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
      assert.deepEqual(await save(action+'笔记'),expected);
    });
  }
  await step('回到首页',async()=>{
    await button('返回工作区首页').click();
    const prompt=page.getByRole('dialog',{name:'未保存的修改'});
    await prompt.or(button('新建项目')).first().waitFor();
    if(await prompt.isVisible())await button('返回首页',prompt).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'完成的观测笔记.mlproj'));
  await step('重开项目核对完整内容',async()=>assert.deepEqual(await save('重开'),second));
}
