import assert from 'node:assert/strict';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx;
  const {center,heading,panel,count}=readingMap(ctx);
  const root='河岸',one='旧址',two='新桥';
  const note='码头停用的时间还需翻阅口述记录。\n'.repeat(11).trim();
  const actions=['添加子主题','添加同级主题','重命名','添加大纲','更改上级 · '+root];
  const positions=()=>Promise.all(actions.map(name=>button(name,panel).evaluate(el=>{
    const {x,y,width,height}=el.getBoundingClientRect();
    return {x,y,hit:el.contains(document.elementFromPoint(x+width/2,y+height/2))};
  })));
  async function select(title){
    await settle(page);
    await page.mouse.click(...await center(title));
    await heading(title).waitFor();
    await button('重命名',panel).waitFor();
  }
  let initial;
  await step('新建河岸两处地点，选中旧址',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const d=page.getByRole('dialog',{name:'添加大纲',exact:true});
    await d.getByLabel('大纲内容',{exact:true}).fill([root,'  '+one,'  '+two].join('\n'));
    await button('添加',d).click();await heading(root).waitFor();
    await button('适配视图').click();await count(3);await select(one);
    initial=await positions();
    assert.ok(initial.every(r=>r.hit),JSON.stringify(initial));
  });
  await step('为旧址添加长笔记，结构操作保持原位',async()=>{
    await button('写笔记',panel).click();
    const d=page.getByRole('dialog',{name:'主题写作'});
    await d.getByLabel('主题笔记').fill(note);
    await button('保存笔记',d).click();await d.getByText('已存本机',{exact:true}).waitFor();
    await button('关闭',d).click();await d.waitFor({state:'hidden'});
    await panel.getByText('主题笔记',{exact:true}).waitFor();
    assert.deepEqual(await positions(),initial);
  });
  await step('单击没有笔记的新桥，用同样位置的重命名操作',async()=>{
    await select(two);assert.deepEqual(await positions(),initial);
    const action=button('重命名',panel);
    assert.equal(await action.getAttribute('aria-keyshortcuts'),'F2');
    await action.click();
    const d=page.getByRole('dialog',{name:'重命名节点'});
    const input=d.getByRole('textbox',{name:'节点名称'});
    assert.equal(await input.inputValue(),two);
    await input.fill('石桥');await button('保存',d).click();await heading('石桥').waitFor();
  });
  await step('重新选中长笔记，点击原来的更改上级位置',async()=>{
    await select(one);
    const last=await button(actions.at(-1),panel).boundingBox();
    await page.mouse.click(initial.at(-1).x+last.width/2,initial.at(-1).y+last.height/2);
    const d=page.getByRole('dialog');
    await d.waitFor();assert.ok(!await d.getByLabel('大纲内容').count());
    assert.ok(await d.getByRole('combobox').count());await button('取消',d).click();
    const w=await download(ctx,'河岸');
    assert.equal(w.records.length,3);
    assert.equal(w.records.find(r=>r.fields.name===one).mailuoNote,note);
    assert.ok(w.records.some(r=>r.fields.name==='石桥'));
  });
  await button('关闭项目文件').click();
  const long='旧码头搬迁之后，沿江居民在新桥附近搭建了保存渡口记忆的社区图书馆';
  await step('改成长标题，保留完整名称入口和原来的操作位置',async()=>{
    await button('重命名',panel).click();
    const d=page.getByRole('dialog',{name:'重命名节点'});
    await d.getByRole('textbox',{name:'节点名称'}).fill(long);
    await button('保存',d).click();
    await heading(long).waitFor();
    const more=button('展开名称',panel);
    await more.waitFor();
    await more.click();
    const head=heading(long);
    assert.ok(await head.evaluate(e=>e.getBoundingClientRect().height>2*parseFloat(getComputedStyle(e).lineHeight)));
    await button('收起名称',panel).click();
    assert.deepEqual(await positions(),initial);
  });
  await step('换选短标题仍在同一位置更改上级，不能误触复制',async()=>{
    const box=await button(actions.at(-1),panel).boundingBox();
    await select('石桥');
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    const d=page.getByRole('dialog',{name:'更改上级主题'});
    await d.waitFor();
    await button('取消',d).click();
    assert.equal(await panel.getByRole('button',{name:/粘贴副本/}).count(),0);
  });
}
