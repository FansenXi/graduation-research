import assert from 'node:assert/strict';
import {settle,download,load} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,width,openProject}=ctx,{center}=readingMap(ctx);
  const ms='《原理》付印手稿',edition='《原理》1687 初版',letter='把 GK 改为 ½GK';
  const reader=page.getByRole('region',{name:'记录内容'}),compare=page.getByRole('region',{name:'关联比较'});
  const partner=compare.locator('.ob-partner');
  const location='皇家学会决定印刷';
  const label=text=>page.locator('.spatial-label[data-visible="true"]').filter({has:page.getByText(text,{exact:true})});
  await openProject('newton',{read:true});
  await step('从首页点入付印手稿和三种手迹，展开全图',async()=>{
    if(width===1024){
      await button('搜索').click();await page.getByLabel('搜索知识对象').fill(ms);
      await page.getByRole('region',{name:'搜索结果'}).getByRole('button').first().click();
    }else{await page.mouse.click(...await center(ms));await button('读正文').click();}
    await reader.getByRole('heading',{name:ms,exact:true}).waitFor();
    await button('在「《原理》从手稿到初版」中查看 · 手稿上的三种手迹',reader).click();
    await page.getByText('5 个可见节点',{exact:true}).waitFor();
    await settle(page);await button('全图').click();
    await page.getByText('32 个可见节点',{exact:true}).waitFor();await settle(page);
  });
  if(width===1440){
    await step('选中校改文字，点比较',async()=>{
      await page.mouse.click(...await center(letter));
      await reader.getByRole('heading',{name:letter,exact:true}).waitFor();await settle(page);
      await button('比较').click();await compare.getByRole('searchbox').waitFor();await settle(page);
    });
    await step('从画布点击初版后不动鼠标，检查宽栏展开后仍标出初版',async()=>{
      const point=await center(edition);await page.mouse.click(...point);
      await partner.filter({hasText:edition}).waitFor();await settle(page);
      console.log('pointer',point,'now over',await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.closest('button')?.innerText,point));
      console.log('highlight',await page.locator('.spatial-label[data-hovered=true]').allTextContents());
      assert.equal(await label(edition).getAttribute('data-hovered'),'true');
    });
    await step('移到共同关联预览，移出后恢复初版',async()=>{
      const target=button('定位 艾萨克·牛顿',compare);
      await target.hover();await settle(page);
      assert.equal(await label(edition).getAttribute('data-hovered'),'false');
      await page.mouse.move(1000,760);await settle(page);
      assert.equal(await label(edition).getAttribute('data-hovered'),'true');
      await button('返回记录',compare).click();
      await settle(page);
      await page.mouse.click(...await center(ms+' · 手稿上的三种手迹'));
      await reader.getByRole('heading',{name:ms,exact:true}).waitFor();
    });
  }
  await step('比较手稿与初版，找到直接关联在本图的实际位置',async()=>{
    await button('比较').click();await compare.getByRole('searchbox').waitFor();
    await compare.locator('.ob-choices button').filter({has:page.getByText(edition,{exact:true})}).click();
    await partner.filter({hasText:edition}).waitFor();await settle(page);
    assert.match(await compare.innerText(),/由此底稿排印初版/);
    assert.equal(await button('在「'+location+'」中查看',compare).count(),1);
  });
  const dialog=page.getByRole('dialog',{name:'主题写作'}),note='书信与校样互证，核对第 63 图。';
  await step('从手稿标题旁写笔记，两份正文仍在，不能修改对方',async()=>{
    const noteTarget=button('写笔记 · '+ms,compare);
    assert.ok((await noteTarget.innerText()).includes(ms),'写笔记的按钮应显示笔记归属');
    await noteTarget.click();await dialog.waitFor();
    const bodies=dialog.locator('.ob-record-body');
    assert.equal(await bodies.count(),2);
    assert.match(await bodies.nth(0).innerText(),/MS\/69/);
    assert.match(await bodies.nth(1).innerText(),/1687/);
    assert.equal(await dialog.getByRole('textbox').count(),1);
    const [a,b]=await bodies.evaluateAll(els=>els.map(el=>({x:el.getBoundingClientRect().x,w:el.clientWidth,over:el.scrollWidth-el.clientWidth})));
    assert.ok(a.x+a.w<=b.x&&a.w>=200&&b.w>=200&&a.over<=1&&b.over<=1,JSON.stringify([a,b]));
    const owner='主题笔记 · '+ms;
    assert.ok(await dialog.getByText(owner,{exact:true}).isVisible(),'书写时笔记归属应紧挨输入区域');
    await dialog.getByRole('textbox',{name:owner,exact:true}).fill(note);
  });
  await step('保存后仍在比较，核对笔记归属与未变动的关联',async()=>{
    await button('保存笔记',dialog).click();await dialog.getByText('已存本机',{exact:true}).waitFor();
    await button('关闭',dialog).click();await dialog.waitFor({state:'hidden'});
    await partner.filter({hasText:edition}).waitFor();await button('继续写作 · '+ms,compare).waitFor();
    const bodies=compare.locator('.ob-record-body');
    assert.ok((await bodies.first().innerText()).includes(note));
    assert.ok(!(await bodies.last().innerText()).includes(note));
    const before=await load(new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url));
    const after=await download(ctx,'比较笔记');
    assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.views,before.views);
    assert.deepEqual(after.records.filter(r=>r.fields.name!==ms),before.records.filter(r=>r.fields.name!==ms));
    assert.equal(after.records.find(r=>r.fields.name===ms).mailuoNote,note);
  });
  await step('点击图层名称，核对到达记录和关系',async()=>{
    await button('在「'+location+'」中查看',compare).click();
    await page.getByRole('region',{name:'关系详情'}).waitFor();await settle(page);
    assert.equal(await compare.isVisible(),false);
    const node=page.locator('.spatial-label[data-selected=true]');
    assert.ok((await node.innerText()).includes(ms));
    assert.match(await node.getAttribute('data-render-id'),/decision/);
    assert.equal(await page.locator('button[data-relation-caption][aria-pressed=true]').filter({hasText:'由此底稿排印初版'}).count(),1);
  });
}
