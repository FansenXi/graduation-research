import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {startEmptyLayer} from './layerreuse.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {editor,nodes,relations,status}=await startEmptyLayer(ctx);
  const panel=page.getByRole('region',{name:'关系详情'});
  const caption=page.locator('[data-relation-caption]:visible').filter({hasText:'互不信任'});
  const title='调查线';
  const enter=async()=>{
    await button('预览').click();await button('查看「'+title+'」图层').click();await settle(page);
    await caption.click();await panel.waitFor();await settle(page);
    assert.match(await panel.innerText(),/互不信任/);
  };
  let original;
  await step('把同一条关系放在两个图层，隐藏调查线，选回原图',async()=>{
    for(const [i,name] of ['林舟','顾寒'].entries()){
      await nodes.selectOption({label:name});await button('添加节点显示',editor).click();
      await status.getByText(new RegExp((i+1)+' 个节点')).waitFor();
    }
    const option=relations.locator('option').filter({hasText:'互不信任'}).first();
    await relations.selectOption(await option.getAttribute('value'));
    await button('添加关系显示',editor).click();await status.getByText(/2 个节点 · 1 条关系/).waitFor();
    await button('关闭编辑面板').click();await button('隐藏「调查线」').click();
    await button('显示「调查线」').waitFor();await button('选择「图层0」').click();await settle(page);
    original=await download(ctx,'编辑前');
    assert.equal(config(original).relationDisplays.length,2);
    assert.equal(config(original).layers.find(l=>l.name===title).visible,false);
  });
  await step('预览调查线，点击关系名，再从工具栏返回原编辑位置',async()=>{
    await enter();await button('返回编辑').click();await settle(page);
    await button('预览').waitFor();assert.equal(await panel.count(),0);
    await page.getByText('当前图层 图层0',{exact:true}).waitFor({timeout:2800});
  });
  await step('重读调查线上的同一条关系，可直接转去编辑它',async()=>{
    await enter();assert.equal(await button('转到编辑',panel).count(),1);
  });
  await step('从关系详情转到编辑，确认保留调查线上的关系和编辑操作',async()=>{
    await button('转到编辑',panel).click();await button('预览').waitFor({timeout:4500});
    await settle(page);await panel.waitFor({timeout:3400});assert.match(await panel.innerText(),/互不信任/);
    await page.getByText('当前图层 调查线',{exact:true}).waitFor({timeout:2800});
    await button('退出临时显示「调查线」').waitFor({timeout:2400});
    assert.ok(await button('保留显示「调查线」').isEnabled());
    assert.equal(await button('转到编辑',panel).count(),0);
    assert.deepEqual(await download(ctx,'进入后'),original);
  });
  await step('在该处核对共享范围并改名，退出临时显示，回原层复核',async()=>{
    await panel.getByRole('button',{name:/^改名/}).click();
    const modal=page.getByRole('dialog',{name:'改名'});
    await modal.getByLabel('判断名称').fill('仍有隔阂');
    assert.match(await modal.innerText(),/显示此判断的连线 · 2 \/ 2/);
    await button('保存更改',modal).click();await modal.waitFor({state:'hidden'});await settle(page);
    await button('退出临时显示「调查线」').click();await panel.waitFor({state:'hidden'});
    await button('选择「图层0」').click();await settle(page);
    const active=page.locator('[data-relation-caption]:visible').filter({hasText:'仍有隔阂'});
    await active.waitFor({timeout:3600});assert.equal(await active.count(),1);
    const after=await download(ctx,'返回后');
    assert.deepEqual(config(after).layers,config(original).layers);
    assert.deepEqual(after.records,original.records);
    assert.deepEqual(after.relations.map(r=>r.id),original.relations.map(r=>r.id));
    assert.deepEqual(config(after).relationDisplays,config(original).relationDisplays);
  });
}
