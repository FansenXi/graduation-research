import assert from 'node:assert/strict';
import {chooseCommand} from '../authoring/menus.mjs';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx,{center,heading,panel,count}=readingMap(ctx);
  const title='码头值班日志',text='十点钟，拖车从东门驶出。',person='船主的妹妹';
  const note='她当天在学校上课，尚不知道港口起火。';
  const writing=page.getByRole('dialog',{name:'主题写作'});
  const input=writing.getByLabel('主题笔记',{exact:true});
  const field=(name,host=page)=>host.getByLabel(name,{exact:true});
  const material=writing.getByRole('region',{name:'主题资料'});
  let initial;
  await step('创建人物和地点，为地点录入一份没有关联人物的材料',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await field('大纲内容',outline).fill('雾港\n  '+person+'\n  东门码头');
    await button('添加',outline).click();await count(3);
    await chooseCommand(button,'资料','管理来源');
    await field('来源标题').fill(title);await button('创建来源').click();
    const entry=page.locator('.source-entry').filter({has:page.locator('summary').filter({hasText:title})});
    await entry.locator('summary').first().click();await button('添加正文版本',entry).click();
    await field('版本名称',entry).fill('夜班');await button('添加页面',entry).click();
    await field('页面名称',entry).fill('第一页');await field('正文',entry).fill(text);
    await button('保存正文版本',entry).click();await entry.getByText('夜班 · 第一页').waitFor();
    await button('关闭编辑面板').click();
    initial=await download(ctx,'写作前');await button('关闭项目文件').click();
  });
  await step('给没有关联资料的人物写笔记，输入区占满可用宽度',async()=>{
    await button('适配视图').click();await settle(page);
    await page.mouse.click(...await center(person));await heading(person).waitFor();
    await button('写笔记',panel).click();await input.fill(note);
    assert.equal(await material.isVisible(),false,'不保留空白资料栏');
    const form=await input.boundingBox(),box=await writing.boundingBox();
    assert.ok(form.width>box.width*.85);
    assert.equal(await writing.getByLabel('资料一正文').count(),0);
  });
  await step('主动查阅项目资料，收起后核对笔记内容，再展开保留阅读位置',async()=>{
    const show=button('查看全项目资料',writing);
    const body=field('资料一正文',writing);
    await show.click();await body.waitFor();assert.equal(await body.inputValue(),text);
    await body.click();await body.press('Control+a');
    await button('收起资料',writing).click();assert.equal(await input.inputValue(),note);
    assert.equal(await body.isVisible(),false);assert.equal(await material.isVisible(),false);
    await show.click();assert.equal(await body.inputValue(),text);
    assert.equal(await body.evaluate(el=>el.selectionEnd-el.selectionStart),text.length);
    await button('收起资料',writing).click();
  });
  await step('保存并重新查看人物笔记，未选作引文的项目资料不自动关联',async()=>{
    await button('保存笔记',writing).click();await writing.getByText('已存本机',{exact:true}).waitFor();
    await button('关闭',writing).click();await button('继续写作',panel).click();
    assert.equal(await input.inputValue(),note);assert.equal(await material.isVisible(),false);
    await button('关闭',writing).click();
    const saved=await download(ctx,'写作后');
    assert.equal(saved.records.find(r=>r.fields.name===person).mailuoNote,note);
    for(const key of ['sources','citations','relations','views'])assert.deepEqual(saved[key],initial[key]);
  });
}
