// Project resources should remain accessible without resizing the 3D scene.
// Compare the actual DOM and WebGL dimensions, including transient changes,
// and verify that looking up existing resources does not edit the project.
import assert from 'node:assert/strict';
import {download,settle} from '../authoring/files.mjs';
import {watchCanvas} from '../authoring/stable-canvas.mjs';

export async function run(ctx){
  const {page,step,openProject,button}=ctx;
  await openProject('newton');
  const shelf=page.getByRole('region',{name:'项目资源',exact:true});
  const tools=page.getByRole('navigation',{name:'工作模式'});
  const category=label=>button(label==='语义关系'?'关系':'资料',tools);
  const entries=label=>shelf.getByRole('region',{name:label,exact:true});
  let viewport;
  const verify=async()=>{
    await settle(page);
    await viewport.verify();
  };
  let initial;
  await step('核对资料、关系和专题的数量，记下画布范围',async()=>{
    initial=await download(ctx,'查看前');await button('关闭项目文件').click();
    await settle(page);
    viewport=await watchCanvas(page);
    for(const [name,rows] of [['语义关系',initial.relations],['来源',initial.sources],['专题',initial.contexts]]){
      const toggle=category(name);
      if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
      const option=entries(name).locator('.resource-total');
      assert.equal((await option.innerText()).replace(/\s/g,''),name+rows.length);
      await option.scrollIntoViewIfNeeded();
      assert.ok(await option.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }));
    }
  });
  await step('打开关系列表，滚到末尾，核对列表与画布分别滚动',async()=>{
    await category('语义关系').click();
    const rows=entries('语义关系').getByRole('button');
    assert.equal(await rows.count(),initial.relations.length);
    const labels=await rows.allTextContents();
    assert.equal(new Set(labels).size,initial.relations.length,'identically named relations need distinct participants or context');
    const content=shelf.locator('.resource-groups');
    await content.hover();
    await page.mouse.wheel(0,6000);
    await page.waitForFunction(()=>document.querySelector('.resource-groups').scrollTop>0);
    assert.equal(await content.evaluate(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-1),true);
    await verify();
  });
  await step('查看末条关系并自动收起列表',async()=>{
    await entries('语义关系').getByRole('button').last().click();
    await button('关闭关系详情').waitFor();
    await entries('语义关系').waitFor({state:'hidden'});
    await verify();
    if(await button('关闭关系详情').isVisible())await button('关闭关系详情').click();
  });
  await step('按关系名称或参与者筛选，清空筛选并按 Escape 收起列表',async()=>{
    await category('语义关系').click();
    const input=shelf.getByRole('searchbox');
    const all=await entries('语义关系').getByRole('button').allTextContents();
    const expected=all.filter(row=>row.includes('哈雷'));
    assert.ok(expected.length>0&&expected.length<all.length);
    await input.fill('哈雷');
    assert.deepEqual(await entries('语义关系').getByRole('button').allTextContents(),expected);
    await input.fill('');assert.equal(await entries('语义关系').getByRole('button').count(),all.length);
    await input.press('Escape');await shelf.waitFor({state:'hidden'});
    await verify();
  });
  await step('从资料中打开已有来源，核对标题',async()=>{
    await category('资料').click();
    const rows=entries('来源').getByRole('button');
    assert.equal(await rows.count(),initial.sources.length);
    await rows.first().click();
    const title=page.getByLabel('来源标题',{exact:true});
    await title.waitFor();assert.equal(await title.inputValue(),initial.sources[0].title);
    await verify();
  });
  await step('从专题打开已有专题，核对名称',async()=>{
    await button('关闭编辑面板').click();
    await category('专题').click();
    const items=entries('专题').getByRole('button');
    assert.equal(await items.count(),initial.contexts.length);
    await items.first().click();
    const title=page.getByLabel('专题名称',{exact:true});
    await title.waitFor();assert.equal(await title.inputValue(),initial.contexts[0].context.label);
    await verify();
  });
  await step('切换预览，保留原有画布并隐藏编辑资源',async()=>{
    await button('关闭编辑面板').click();
    await button('预览').click();await button('返回编辑').waitFor();
    await shelf.waitFor({state:'hidden'});await category('资料').waitFor({state:'hidden'});await verify();
  });
  await step('返回编辑并核对原始项目',async()=>{
    await button('返回编辑').click();await category('资料').waitFor();
    await verify();
    assert.deepEqual(await download(ctx,'查看后'),initial);
    await viewport.finish();
  });
}
