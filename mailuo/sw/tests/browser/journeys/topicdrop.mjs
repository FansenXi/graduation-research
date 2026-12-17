import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button}=ctx,{center,count}=readingMap(ctx);
  const source='预约电梯',parent='新家准备';
  const status=text=>page.getByRole('status').filter({hasText:text}).first().waitFor();
  const byName=(w,name)=>config(w).nodeDisplays.find(n=>w.records.find(r=>r.id===n.entityId)?.fields.name===name);
  async function save(name){const w=await download(ctx,name);await button('关闭项目文件').click();return w;}
  let original,changed;
  await step('创建搬家主题',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill('搬家\n  新家准备\n  搬家当天\n    预约电梯');
    await button('添加',dialog).click();await count(4);await button('适配视图').click();await settle(page);
    original=await save('原图');
  });
  await step('快速拖到目标文字并松手',async()=>{
    const [x,y]=await center(source),[tx,ty]=await center(parent);
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(tx,ty,{steps:12});
    const marker=page.locator('.spatial-drag-target');
    assert.equal(await marker.getAttribute('data-message'),'松开移到「新家准备」下');
    await page.mouse.up();await status('已更改上级主题');await settle(page);
    changed=await save('更改上级');
    const expected=structuredClone(original);byName(expected,source).mailuoParentDisplayId=byName(expected,parent).id;
    assert.deepEqual(changed,expected);
  });
  await step('撤销和重做保留主题关系',async()=>{
    await button('撤销').click();await status('已撤销');assert.deepEqual(await save('撤销'),original);
    await button('重做').click();await status('已重做');assert.deepEqual(await save('重做'),changed);
  });
  await step('按 Escape 取消目标预览',async()=>{
    await button('适配视图').click();await count(4);await settle(page);
    const [x,y]=await center(source),[tx,ty]=await center('搬家当天');
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(tx,ty,{steps:12});
    assert.equal(await page.locator('.spatial-drag-target').getAttribute('data-message'),'松开移到「搬家当天」下');
    await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await save('取消归属'),changed);
  });
  await step('拖到节点标记并撤销',async()=>{
    await settle(page);
    const scene=await inspectLayer(page,changed,config(changed).layers[0].name);
    const target=scene.nodes.find(n=>n.name==='搬家当天');assert.ok(target?.inside);
    const [x,y]=await center(source);
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(target.x,target.y,{steps:12});
    assert.equal(await page.locator('.spatial-drag-target').getAttribute('data-message'),'松开移到「搬家当天」下');
    await page.mouse.up();await status('已更改上级主题');assert.deepEqual(await save('标记改上级'),original);
    await button('撤销').click();await status('已撤销');assert.deepEqual(await save('撤销标记改上级'),changed);
  });
  await step('拖到自身下级不改变结构',async()=>{
    await button('适配视图').click();await count(4);await settle(page);
    const [x,y]=await center(parent),[tx,ty]=await center(source);
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(tx,ty,{steps:12});
    assert.equal(await page.locator('.spatial-drag-target').getAttribute('data-message'),'不能移到「预约电梯」下');
    await page.mouse.up();await status('已取消更改上级');assert.deepEqual(await save('非法目标'),changed);
  });
  await step('拖到空白处仍要求转换手动排布，取消后恢复',async()=>{
    await settle(page);const [x,y]=await center(source);
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+55,y+45,{steps:12});await page.mouse.up();
    const prompt=page.getByRole('dialog',{name:'切换为手动排布'});await prompt.waitFor();await button('取消',prompt).click();
    await status('已取消移动');assert.deepEqual(await save('取消移动'),changed);
  });
}
