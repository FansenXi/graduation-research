import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button}=ctx,{heading,panel,center}=readingMap(ctx);
  const parent='晚自习交通',child='最后一班车',source='居民访谈（虚构）';
  const excerpt='从阅览室走到车站至少要十分钟。',second='过了九点就没有车了。';
  const idea='对照闭馆时刻和末班车时间。',note='准备补访附近的读者。\n'+idea;
  const writing=page.getByRole('dialog',{name:'主题写作'}),name=writing.getByRole('textbox',{name:'主题名称',exact:true});
  const main=writing.getByLabel('主题笔记',{exact:true});
  const collect=async text=>{
    await writing.getByLabel('资料一查找原句',{exact:true}).fill(text);
    await button('收下选文',writing).click();
  };
  const saved=async title=>{const w=await download(ctx,title);await button('关闭项目文件').click();return w;};
  let original,written;
  await step('从首页建项目，用粘贴的两句话创建访谈来源',async()=>{
    await button('新建项目').click();await button('添加资料').click();
    await page.getByLabel('来源标题',{exact:true}).fill(source);
    await page.getByLabel('正文',{exact:true}).fill(excerpt+'\n'+second);await button('创建来源').click();
    await button('提炼主题').waitFor();
  });
  await step('收下第一句，在有候选名称的情况下仍能看到名称栏的用途',async()=>{
    await button('提炼主题').click();await collect(excerpt);
    await writing.getByText('主题名称',{exact:true}).waitFor();assert.equal(await name.inputValue(),excerpt);
    await name.fill(parent);await button('创建主题',writing).click();
    await writing.waitFor({state:'hidden'});await settle(page);
  });
  await step('写两段笔记，收下第二句原文并选中亲笔写的末段',async()=>{
    await page.mouse.click(...await center(parent));await heading(parent).waitFor();
    original=await saved('第一次摘引');
    assert.equal(original.citations.length,1);
    await button('写笔记',panel).click();
    await collect(second);await main.fill(note);await main.press('Control+End');await main.press('Shift+Home');
    await button('保存笔记和引文并提炼子主题',writing).waitFor();
  });
  await step('按一次保存并提炼，子主题保留所选段落，没有带走上级引文',async()=>{
    await button('保存笔记和引文并提炼子主题',writing).click();await name.waitFor();
    assert.equal(await name.inputValue(),idea);assert.equal(await main.inputValue(),idea);
    assert.equal(await writing.getByRole('list',{name:'待保存引文'}).count(),0);
    await name.fill(child);await button('创建子主题',writing).click();await heading(child).waitFor();
  });
  await step('解包核对原句、笔记、上下级和唯一新主题',async()=>{
    written=await saved('保存并提炼');
    const root=written.records.find(r=>r.fields.name===parent),leaf=written.records.find(r=>r.fields.name===child);
    assert.equal(written.records.length,2);assert.equal(written.relations.length,0);
    assert.equal(root.mailuoNote,note);assert.equal(leaf.mailuoNote,idea);
    const display=record=>config(written).nodeDisplays.find(d=>d.entityId===record.id);
    assert.equal(display(leaf).mailuoParentDisplayId,display(root).id);
    assert.deepEqual(written.citations.map(q=>q.locator.excerpt).sort(),[excerpt,second].sort());
    assert.ok(written.citations.every(q=>q.target.id===root.id));
  });
  await step('撤销创建，保留父题两条引文和完整笔记，再撤销保存回到初始存档',async()=>{
    await button('撤销').click();await settle(page);
    const w=await saved('撤销创建');
    assert.equal(w.records.length,1);assert.equal(w.records[0].mailuoNote,note);
    assert.deepEqual(w.citations,written.citations);
    await button('撤销').click();await settle(page);
    assert.deepEqual(await saved('撤销保存'),original);
  });
  await step('保存父题时模拟丢失回执，在核实结果前保留笔记和写入位置',async()=>{
    await page.mouse.click(...await center(parent));await heading(parent).waitFor();
    await button('写笔记',panel).click();await main.fill(note);
    await page.route('**/commit',async route=>{await route.fetch();await route.abort('failed');},{times:1});
    await button('保存笔记并提炼子主题',writing).click();
    await button('重试并核对保存',writing).waitFor();
    assert.equal(await name.count(),0);assert.equal(await main.inputValue(),note);
    assert.equal(await main.isEditable(),false);
  });
  await step('核实保存后仍可继续写作，未确认的子主题没有生成',async()=>{
    await button('重试并核对保存',writing).click();await writing.getByText('已存本机',{exact:true}).waitFor();
    assert.equal(await name.count(),0);assert.equal(await main.inputValue(),note);
    await button('关闭',writing).click();const w=await saved('核实后');
    assert.equal(w.records.length,1);assert.equal(w.records[0].mailuoNote,note);
    assert.deepEqual(w.citations,original.citations);
  });
}
