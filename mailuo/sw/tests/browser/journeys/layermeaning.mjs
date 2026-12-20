import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {startEmptyLayer} from './layerreuse.mjs';
import {readingMap} from './linked.mjs';

// A writer adds another meaning by drawing on the new layer. Its endpoints
// belong to that layer, even when the original pair has the opposite order.
export async function startLayerMeaning(ctx){
  const {page,step,button}=ctx;
  const {editor,nodes,status}=await startEmptyLayer(ctx);
  const {center,heading,count}=readingMap(ctx);
  const choice=page.getByRole('dialog',{name:'选择关系'});
  const meaning=page.getByRole('dialog',{name:'再加一种关系'});
  const display=meaning.getByRole('radiogroup',{name:'「调查线」的新连线'});
  const captions=page.locator('[data-relation-caption]:visible');
  let baseline;
  await step('在调查线引用两个人物，暂时隐藏原图',async()=>{
    for(const [i,name] of ['林舟','顾寒'].entries()){
      await nodes.selectOption({label:name});await button('添加节点',editor).click();
      await status.getByText(new RegExp((i+1)+' 个节点')).waitFor();
    }
    await button('隐藏「图层0」').click();await button('显示「图层0」').waitFor();
    await button('关闭编辑面板').click();await button('选择「调查线」').click();
    await button('适配视图').click();await count(2);await settle(page);
    baseline=await download(ctx,'只有原图连线');
    assert.equal(config(baseline).relationDisplays.length,1);
    assert.equal(await captions.count(),0);
  });
  async function draw(){
    await settle(page);await page.mouse.click(...await center('顾寒'));
    await heading('顾寒').waitFor();await button('连线').click();
    await page.getByText('起点：顾寒',{exact:true}).waitFor();
    await page.mouse.click(...await center('林舟'));await choice.waitFor();
    assert.match(await choice.innerText(),/互不信任/);
    await button('再加一种关系',choice).click();await meaning.waitFor();
    await button('自定义名称',meaning).click();await meaning.getByLabel('类型名称').fill('联手破案');
  }
  return {baseline,display,meaning,draw,captions};
}

export async function run(ctx){
  const {page,step,button}=ctx;
  const {baseline,display,meaning,draw,captions}=await startLayerMeaning(ctx);
  let combined;
  await step('从顾寒向林舟再画线，补充合作关系',draw);
  await step('一次确认，当前两人之间出现合并连线',async()=>{
    await button('确认添加',meaning).click();await meaning.waitFor({state:'hidden'});await settle(page);
    combined=await download(ctx,'调查线补充关系');
    assert.equal(combined.relations.length,1);
    assert.equal(combined.relations[0].mailuoSemantics.items.length,2);
    const c=config(combined),pair=c.relationDisplays;
    assert.equal(pair.length,2,'语义已添加，但作图所在的调查线没有连线');
    assert.equal(pair[0].id,config(baseline).relationDisplays[0].id);
    assert.equal(pair[1].layerId,c.layers.find(layer=>layer.name==='调查线').id);
    for(const d of pair){
      assert.equal(d.relationId,baseline.relations[0].id);
      assert.equal(d.branches.length,4);
      for(const branch of d.branches){
        const node=c.nodeDisplays.find(n=>n.id===branch.nodeDisplayId);
        assert.equal(node.layerId,d.layerId);assert.equal(node.entityId,branch.participantId);
      }
    }
    const reverse=combined.relations[0].mailuoSemantics.items[1];
    assert.equal(reverse.roles.source[0],combined.records.find(r=>r.fields.name==='顾寒').id);
    assert.deepEqual(await captions.allTextContents(),['互不信任 · 联手破案']);
  });
  await step('一次撤销同时移除新语义和新层的引用，保留原有语义和原图',async()=>{
    await page.keyboard.press('Control+z');await settle(page);
    const reverted=await download(ctx,'撤销添加');
    assert.deepEqual(config(reverted),config(baseline));
    assert.deepEqual(reverted.relations,baseline.relations);
    assert.deepEqual(reverted.schema,baseline.schema);
    assert.equal(await captions.count(),0);
  });
  await step('重做时两处显示的标识、角色和引用均不变',async()=>{
    await button('重做').click();await settle(page);
    const replay=await download(ctx,'重做添加');
    assert.deepEqual(config(replay),config(combined));assert.deepEqual(replay.relations,combined.relations);
    assert.equal(await captions.count(),1);
  });
  await step('撤销后重画，这次明确取消当前层引用',async()=>{
    await button('撤销').click();await settle(page);await draw();
    const all=display.getByRole('radio',{name:'全部判断'}),none=display.getByRole('radio',{name:'不添加'});
    assert.ok(await all.isChecked());await none.check();
    assert.ok(await none.isChecked());assert.ok(!await all.isChecked());
  });
  await step('仅修改共享语义时，原图更新，调查线仍无连线',async()=>{
    await button('确认添加',meaning).click();await meaning.waitFor({state:'hidden'});await settle(page);
    const saved=await download(ctx,'仅补充原关系');
    assert.equal(saved.relations[0].mailuoSemantics.items.length,2);
    const [d]=config(saved).relationDisplays;
    assert.equal(config(saved).relationDisplays.length,1);assert.equal(d.id,config(baseline).relationDisplays[0].id);
    assert.equal(d.branches.length,4);assert.equal(await captions.count(),0);
  });
}
