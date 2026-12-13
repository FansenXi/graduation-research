import assert from 'node:assert/strict';
import {archive,workshop,names,papers,strands,cross,checks} from '../authoring/plan.mjs';
import {download,openInput,measure,settle} from '../authoring/files.mjs';

// Hit tests identify a candidate pixel, but only the actual pointer and the
// visible inspector can establish that the user reaches the expected object.
export async function run(ctx){
  const {page,step,button}=ctx;
  const w=await openInput(ctx);
  const panel=page.getByRole('region',{name:'关系详情'});
  const record=page.getByRole('region',{name:'选中节点操作'});
  const name=id=>w.records.find(r=>r.id===id).fields.name;
  for(const [layer,labels,links] of [[archive,papers,checks],[workshop,names,[...strands,...cross]]]){
    let scene;
    await step('适配图层，检查全部坐标 · '+layer,async()=>{
      if(layer===workshop){
        await button('显示「'+workshop+'」').click();
        await button('隐藏「'+workshop+'」').waitFor();
        await button('隐藏「'+archive+'」').click();
        const exit=button('退出临时显示「'+archive+'」');
        await button('显示「'+archive+'」').or(exit).waitFor();
        if(await exit.isVisible())await exit.click();
      }
      await button('选择「'+layer+'」').click();
      await button('适配视图').click();await page.waitForTimeout(750);await settle(page);
      await page.getByText(labels.length+' 个可见节点',{exact:true}).waitFor();
      scene=await measure(ctx,w,layer,layer===workshop?'flow':'papers');
      assert.equal(scene.relations.length,links.length);
      assert.equal(scene.nodes.length,labels.length);
      assert.ok(scene.nodes.every(n=>n.inside));
    });
    for(const label of labels){
      await step('点选 · '+label,async()=>{
        const {x,y}=scene.nodes.find(n=>n.name===label);
        await page.mouse.click(x,y);
        await page.mouse.move(8,100);
        await record.getByRole('heading',{name:label,exact:true}).waitFor({timeout:5000});
      });
    }
    for(const [a,b] of links){
      await step('点选连线 · '+a+' → '+b,async()=>{
        const relation=w.relations.find(r=>name(r.roles.source[0])===a&&name(r.roles.target[0])===b);
        const hit=scene.relations.find(r=>r.relationId===relation.id);
        assert.ok(hit.click,'没有独立可点位置');
        await page.mouse.click(hit.click.x,hit.click.y);await page.mouse.move(8,100);
        await panel.getByText(a,{exact:true}).first().waitFor({timeout:5000});
        await panel.getByText(b,{exact:true}).first().waitFor({timeout:5000});
        const selected=await page.locator('.relation-line-scope').locator('dd').allTextContents();
        assert.ok(selected.includes(relation.id),'画布点中其他关系');
      });
    }
  }
  await step('撤销两次显隐修改，当前连线仍在临时显示层',async()=>{
    for(const target of [button('隐藏「'+archive+'」'),button('退出临时显示「'+workshop+'」')]){
      await button('撤销').click();
      await target.waitFor();
    }
  });
  await step('退出临时显示，核对点选和返回没有改写项目',async()=>{
    await button('退出临时显示「'+workshop+'」').click();
    await button('显示「'+workshop+'」').waitFor();
    await button('适配视图').click();
    await page.getByText('12 个可见节点',{exact:true}).waitFor();
    assert.deepEqual(await download(ctx,'点选后'),w);
  });
}
