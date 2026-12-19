import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {download,config,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,dir,width}=ctx;
  const {heading,center}=readingMap(ctx),measures=[];
  const root='周末城市漫游',child='出发前准备',renamed='随身装备',sibling='雨天安排';
  const draft=page.getByLabel('主题名称',{exact:true});
  async function check(dialogName,name){
    const dialog=page.getByRole('dialog',{name:dialogName,exact:true});
    await dialog.waitFor();await dialog.locator('input:focus').first().waitFor();
    const sample=await dialog.evaluate((d,name)=>{
      const bounds=e=>e.getBoundingClientRect().toJSON();
      const label=[...document.querySelectorAll('.spatial-label[data-selected=true][data-visible=true]')]
        .find(e=>e.querySelector('.spatial-label-text')?.textContent===name);
      return {label:label&&bounds(label),box:bounds(d),input:bounds(d.querySelector('input')),host:bounds(document.querySelector('.spatial-canvas-host canvas')),
        clipped:d.scrollWidth>d.clientWidth+1||d.scrollHeight>d.clientHeight+1};
    },name);
    measures.push({dialogName,name,...sample});
    await writeFile(join(dir,'placement.json'),JSON.stringify(measures,null,2));
    const {label:a,box:b,input,host}=sample;
    assert.ok(a,'selected title remains visible');
    assert.ok(b.left>=host.left&&b.right<=host.right&&b.top>=host.top&&b.bottom<=host.bottom,'keep the inspector and tree available for reference');
    assert.ok(!sample.clipped&&input.width>130,'input and actions fit');
    const dx=Math.max(0,a.left-b.right,b.left-a.right),dy=Math.max(0,a.top-b.bottom,b.top-a.bottom);
    assert.ok(Math.max(dx,dy)>=4,'input must not cover selected topic');
    assert.ok(Math.hypot(dx,dy)<=65,'input should remain near the selected title');
    return dialog;
  }
  await step('从空白项目创建中心主题并单击选中',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(root);await button('创建节点').click();
    await page.locator('.spatial-label[data-selected=true]').getByText(root,{exact:true}).waitFor();await settle(page);await page.mouse.click(...await center(root));
  });
  await step('按 Tab 添加子主题，标题和屏幕两侧仍可见',async()=>{
    await page.keyboard.press('Tab');await check('添加子主题',root);await draft.fill(child);
  });
  await step('确认后直接按 F2 改名，输入框避开右侧边缘',async()=>{
    await draft.press('Enter');await heading(child).waitFor();await settle(page);await page.keyboard.press('F2');
    const dialog=await check('重命名节点',child);
    await dialog.getByLabel('节点名称').fill(renamed);
  });
  await step('保存后连续写同级主题，调整窗口大小仍不遮挡',async()=>{
    await page.getByRole('dialog',{name:'重命名节点'}).getByLabel('节点名称').press('Enter');
    await heading(renamed).waitFor();await settle(page);await page.keyboard.press('Enter');
    await check('添加同级主题',renamed);await draft.fill(sibling);
    await page.setViewportSize(width===1440?{width:1280,height:800}:{width:1240,height:800});await settle(page);
    await check('添加同级主题',renamed);assert.equal(await draft.inputValue(),sibling);
  });
  await step('点击添加，取消下一条草稿，下载核对同级归属',async()=>{
    await button('添加',page.getByRole('dialog',{name:'添加同级主题'})).click();
    await heading(sibling).waitFor();await settle(page);
    await page.keyboard.press('Tab');await draft.fill('未提交');await draft.press('Escape');await draft.waitFor({state:'detached'});
    await page.keyboard.press('Enter');await draft.fill('取消这项');
    await button('取消',page.getByRole('dialog',{name:'添加同级主题'})).click();
    await draft.waitFor({state:'detached'});
    const w=await download(ctx,'漫游图'),v=config(w);
    assert.equal(w.records.length,3);
    const node=name=>v.nodeDisplays.find(n=>n.entityId===w.records.find(r=>r.fields.name===name).id);
    assert.equal(node(renamed).mailuoParentDisplayId,node(root).id);
    assert.equal(node(sibling).mailuoParentDisplayId,node(root).id);
  });
}
