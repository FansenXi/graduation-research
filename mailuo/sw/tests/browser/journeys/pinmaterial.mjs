import {chooseCommand} from '../authoring/menus.mjs';
// Replay a first-time author's route from two drafts to an original source
// and back. Check the quote against the input page rather than the UI badge.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx;
  const {center,count,heading,panel}=readingMap(ctx);
  const topics=['观鸟路线','湿地公园','近郊树林','鸟类资料','白鹭','珠颈斑鸠'];
  const bird='白鹭',site='湿地公园';
  const plan='周日清晨在湿地公园的浅滩寻找，优先去桥西。',path='桥西看鸟，先走西门。';
  const text='上午六点，桥西有白鹭三只，树林有斑鸠。',phrase='桥西有白鹭三只';
  const title='周末观鸟手记',version='周末观察';
  const locked=name=>page.getByRole('region',{name:'锁定编辑 · '+name,exact:true});
  const birdWindow=locked(bird),siteWindow=locked(site);
  const label=(name,host=page)=>host.getByLabel(name,{exact:true});
  const note=host=>label('主题笔记',host);
  async function select(name){
    await settle(page);await page.mouse.click(...await center(name));await heading(name).waitFor();
  }
  async function save(name){
    const w=await download(ctx,name);return w;
  }
  let stored;
  await step('从两组大纲创建观鸟路线和鸟类资料',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await label('大纲内容',dialog).fill(topics.map((name,i)=>(i%3?'  - ':'- ')+name).join('\n'));
    await button('添加',dialog).click();await count(6);
  });
  await step('先写白鹭再浮出，点选湿地公园并锁定，核对所有标题能否直接点到',async()=>{
    await select(bird);await button('写笔记',panel).click();
    const dialog=page.getByRole('dialog',{name:'主题写作'});
    await note(dialog).fill(plan);await button('浮窗写作',dialog).click();
    await select(site);await button('固定窗口',panel).click();await note(siteWindow).fill(path);
    assert.equal(await note(birdWindow).inputValue(),plan);
    await settle(page);
    const covered=[];
    for(const name of topics){
      const point=await center(name);
      if(!await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.tagName==='CANVAS',point))covered.push(name);
    }
    if(page.viewportSize().width===1440)assert.deepEqual(covered,[]);
  });
  await step('缩小窗口后，两份笔记和画布工具仍可直接操作',async()=>{
    await page.setViewportSize({width:1024,height:660});await settle(page);
    const first=await birdWindow.boundingBox(),second=await siteWindow.boundingBox();
    assert.ok(first&&second&&first.y+first.height<=second.y,'新浮窗盖住了第一份草稿');
    for(const control of [button('选择'),button('移动'),button('连线'),button('保存笔记',birdWindow),button('保存笔记',siteWindow)]){
      assert.ok(await control.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return [r.top+2,r.top+r.height/2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.x+r.width/2,y)));
      }),'工具和保存按钮应能直接点击');
    }
    assert.equal(await note(birdWindow).inputValue(),plan);
    assert.equal(await note(siteWindow).inputValue(),path);
  });
  await step('恢复窗口，停靠两份草稿，再录入一页新的观察手记',async()=>{
    await page.setViewportSize({width:ctx.width,height:ctx.height});await settle(page);
    await button('停靠右侧',siteWindow).click();await button('停靠右侧',birdWindow).click();
    await chooseCommand(button,'资料','管理来源');await label('来源标题').fill(title);await button('创建来源').click();
    const entry=page.locator('.source-entry').filter({has:page.locator('summary').filter({hasText:title})});
    await entry.locator('summary').first().click();await button('添加正文版本',entry).click();
    await label('版本名称',entry).fill(version);
    await button('添加页面',entry).click();
    await label('页面名称',entry).fill('十二页');await label('正文',entry).fill(text);
    await button('保存正文版本',entry).click();
    await entry.getByText(version+' · 十二页').click();
  });
  await step('从窗口菜单直接返回湿地公园，收下原句，核对待保存状态',async()=>{
    await button('窗口').click();
    await page.getByRole('group',{name:'窗口布局'}).getByRole('button',{name:/湿地公园/}).click();
    assert.equal(await note(siteWindow).inputValue(),path);
    await button('资料',siteWindow).click();
    await siteWindow.getByText('「'+site+'」还没有关联资料。',{exact:true}).waitFor();
    await button('查看全项目',siteWindow).click();
    await siteWindow.getByText('原文 · 全项目',{exact:true}).waitFor();
    assert.equal(await label('资料一来源',siteWindow).inputValue(),'');
    assert.equal(await siteWindow.getByLabel('资料一正文',{exact:true}).count(),0);
    await label('资料一来源',siteWindow).selectOption({label:title});
    assert.equal(await label('资料一正文',siteWindow).inputValue(),text);
    await label('资料一查找原句',siteWindow).fill(phrase);
    await button('收下选文',siteWindow).click();
    await button('待保存引文 · 1',siteWindow).waitFor();
  });
  await step('一边读手记，一边写白鹭笔记，再分别保存两份草稿',async()=>{
    await button('浮动窗口',siteWindow).click();
    await button('显示锁定窗口 · '+bird).click();
    assert.equal(await note(birdWindow).inputValue(),plan);
    await note(birdWindow).fill(plan+' 既往观察到3只。');
    await button('保存笔记',birdWindow).click();await birdWindow.getByText('已存本机',{exact:true}).waitFor();
    await button('待保存引文 · 1',siteWindow).click();
    await button('保存笔记和引文',siteWindow).click();
    await siteWindow.getByText('已存本机',{exact:true}).waitFor();
    stored=await save('观鸟路线');
    const location=stored.records.find(r=>r.fields.name===site);
    assert.equal(location.mailuoNote,path);
    assert.equal(stored.records.find(r=>r.fields.name===bird).mailuoNote,plan+' 既往观察到3只。');
    assert.equal(stored.citations.length,1);
    const citation=stored.citations[0];
    assert.equal(citation.target.id,location.id);assert.equal(citation.locator.excerpt,phrase);
    const {start,end}=citation.locator.range;
    assert.equal([...text].slice(start,end).join(''),phrase);
  });
  await step('收起来源，保持白鹭笔记锁定，单击引用过手记的湿地公园',async()=>{
    await page.getByRole('button',{name:/^当前选择/}).click();
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await button('收起窗口',siteWindow).click();
    await select(bird);
    await button('显示锁定窗口 · '+bird).click();
    await note(birdWindow).waitFor();
    await settle(page);await page.mouse.click(...await center(site));
    const current=page.getByRole('button',{name:/^当前选择.*湿地公园/});
    assert.equal(await current.getAttribute('aria-pressed'),'false');
    assert.equal(await button('显示锁定窗口 · '+bird).getAttribute('aria-pressed'),'true');
    assert.equal(await note(birdWindow).inputValue(),plan+' 既往观察到3只。');
    await button('资料',birdWindow).click();
    await birdWindow.getByText('「'+bird+'」还没有关联资料。',{exact:true}).waitFor();
    await Promise.all([current,button('显示锁定窗口 · '+bird),button('显示锁定窗口 · '+site)].map(async control=>{
      assert.ok(await control.evaluate(el=>{
        const parent=el.parentElement.getBoundingClientRect(),tab=el.getBoundingClientRect();
        return tab.x>=parent.x&&tab.right<=parent.right&&el.querySelector('span:last-child').clientWidth>0;
      }));
    }));
  });
  await step('按主题名称切回当前选择，查看引文并核对存档不变',async()=>{
    await page.getByRole('button',{name:/^当前选择.*湿地公园/}).click();
    await heading(site).waitFor();await panel.getByText('记录引文 · 1',{exact:true}).first().click();
    assert.ok((await panel.innerText()).includes(phrase));
    assert.deepEqual(await save('停靠后返回主题'),stored);
  });
  await step('返回首页',async()=>{
    await button('返回工作区首页').click();
    const prompt=page.getByRole('dialog',{name:'未保存的修改'});
    await prompt.or(button('新建项目')).first().waitFor();
    if(await prompt.isVisible())await button('返回首页',prompt).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'观鸟路线.mlproj'));
  await step('重开下载副本，核对整个项目和窗口边界',async()=>{
    assert.equal(await page.getByRole('region',{name:/锁定编辑 ·/}).count(),0);
    await select(bird);
    const mentions=page.getByRole('region',{name:'其他主题中的提及'});
    assert.match(await mentions.innerText(),/引文归属：湿地公园 · 周末观鸟手记/);
    assert.match(await mentions.innerText(),/桥西有白鹭三只/);
    await mentions.getByText('记录引文 · 1').click();
    assert.match(await mentions.innerText(),/上午六点，桥西有白鹭三只/);
    assert.deepEqual(await save('重开观鸟路线'),stored);
  });
  await step('鼠标查阅引文后回车直接建同级，原有主题保持方位',async()=>{
    await select(site);
    const disclosure=panel.getByText('记录引文 · 1',{exact:true}).first();
    await disclosure.click();
    await page.keyboard.press('Enter');
    const field=page.getByRole('textbox',{name:'主题名称'});
    await field.waitFor();
    const side=async()=>Math.sign((await center('近郊树林'))[0]-(await center('观鸟路线'))[0]);
    const original=await side();assert.notEqual(original,0);
    await field.fill('南湖浅滩');await field.press('Enter');await field.waitFor({state:'hidden'});
    await heading('南湖浅滩').waitFor();await settle(page);
    assert.equal(await side(),original);
    const added=await save('增补地点');
    assert.equal(added.records.length,7);
    assert.deepEqual(added.citations,stored.citations);
    await button('撤销').click();
    await count(6);await settle(page);
    assert.deepEqual(await save('撤销增补地点'),stored);
    assert.equal(await side(),original);
  });
}
