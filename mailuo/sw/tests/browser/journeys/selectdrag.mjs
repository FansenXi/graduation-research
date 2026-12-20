// A first drag in a new automatic layer must move the chosen topic in place.
// Read marker coordinates from the rendered frame, and titles from their DOM boxes.
import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {center,heading,count}=readingMap(ctx);
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const prompt=page.getByRole('dialog',{name:'切换为手动排布'});
  const status=text=>page.getByRole('status').filter({hasText:text}).first().waitFor();
  const topic='联系场地';
  let original,moved;
  async function save(name){
    const w=await download(ctx,name);
    return w;
  }
  const scene=()=>inspectLayer(page,original,config(original).layers[0].name);
  const marker=frame=>frame.nodes.find(n=>n.name===topic);
  function checkOffset(before,after,dx,dy){
    assert.deepEqual(after.camera.target,before.camera.target,'拖动节点不应平移画布');
    for(const node of before.nodes){
      const next=after.nodes.find(n=>n.renderId===node.renderId);
      const [x,y]=node.name===topic?[dx,dy]:[0,0];
      assert.ok(Math.hypot(next.x-node.x-x,next.y-node.y-y)<6,node.name+' 的位置偏离预期');
    }
  }
  async function drag(title){
    const before=await scene(),node=marker(before);
    assert.ok(node.inside);
    const [x,y]=title?await center(topic):[node.x,node.y];
    await page.mouse.move(x,y);
    assert.equal(await canvas.evaluate(el=>getComputedStyle(el).cursor),'pointer');
    await page.mouse.down();
    await page.mouse.move(x+42,y+32,{steps:12});
    await settle(page);
    assert.equal(await canvas.evaluate(el=>getComputedStyle(el).cursor),'grabbing');
    assert.equal(await prompt.isVisible(),false,'松手前仅预览');
    checkOffset(before,await scene(),42,32);
    await page.mouse.up();
    await prompt.waitFor();
    return before;
  }
  await step('从大纲新建三个主题，保留默认选择工具与自动排布',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill('周末读书会\n  选书\n  '+topic);
    await button('添加',dialog).click();
    await count(3);await button('适配视图').click();await settle(page);
    assert.equal(await button('选择').getAttribute('aria-pressed'),'true');
    original=await save('原图');
    assert.ok(config(original).nodeDisplays.every(n=>!n.position));
  });
  await step('拖动未选中的节点图形，取消后恢复原图',async()=>{
    const before=await drag(false);
    await button('取消',prompt).click();await status('已取消移动');await settle(page);
    checkOffset(before,await scene(),0,0);
    assert.deepEqual(await save('取消移动'),original);
  });
  await step('单击别的主题后拖动标题，确认转手动排布并核对落点',async()=>{
    await page.mouse.click(...await center('选书'));await heading('选书').waitFor();
    await settle(page);
    const before=await drag(true);
    await button('移动并转为手动排布',prompt).click();await status('已移动 1 个节点显示');
    await settle(page);
    checkOffset(before,await scene(),42,32);
    moved=await save('标题移动');
    assert.equal(config(moved).layers[0].mailuoLayoutMode,'manual');
    assert.deepEqual(moved.records,original.records);
    const tree=w=>config(w).nodeDisplays.map(n=>[n.id,n.entityId,n.mailuoParentDisplayId]);
    assert.deepEqual(tree(moved),tree(original));
  });
  await step('一次撤销恢复自动排布，一次重做恢复手动位置',async()=>{
    await button('撤销').click();await status('已撤销');assert.deepEqual(await save('撤销'),original);
    await button('重做').click();await status('已重做');assert.deepEqual(await save('重做'),moved);
  });
}
