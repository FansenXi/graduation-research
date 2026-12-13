import assert from 'node:assert/strict';
import {paths} from '../authoring/plan.mjs';
import {config,openInput,download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button}=ctx,original=await openInput(ctx);
  const combo=name=>page.getByRole('combobox',{name,exact:true});
  const choose=async(name,label)=>{
    const target=combo(name);
    await target.selectOption({label},{timeout:5000});
    assert.equal(await target.locator('option:checked').textContent(),label);
  };
  async function fill([from,a,to,b]){
    await choose('上层',from);await choose('上层起点',a);
    await choose('下层',to);await choose('下层目标',b);
  }
  async function save(action='添加对应'){
    await button(action).click();
    await page.waitForFunction(()=>document.querySelector('select[aria-label="上层"]')?.value==='');
  }
  await step('编辑图层，查看已有的跨层对应',async()=>{
    await button('编辑图层').click();
    await combo('现有层间对应').scrollIntoViewIfNeeded();
  });
  // A temporary entry exercises both mutating paths before the final fan-out.
  const [from,a,to,b]=paths[0];
  await step('先从总览连接到试选节点',async()=>{
    await fill([from,a,to,'序言初校']);await save();
  });
  const selectFirst=async()=>{
    const current=combo('现有层间对应');
    const label=await current.locator('option').nth(1).textContent();
    await choose('现有层间对应',label);
  };
  await step('调整下层落点到序言复校',async()=>{
    await selectFirst();await choose('下层目标','序言复校');await save('更新对应');
    assert.match(await combo('现有层间对应').locator('option').nth(1).textContent(),/序言复校/);
  });
  await step('移除试选对应，确认两层端点仍可选择',async()=>{
    await selectFirst();await save('移除此对应');
    assert.equal(await combo('现有层间对应').locator('option').count(),1);
    await fill([from,a,to,b]);
  });
  for(const [i,route] of paths.entries()){
    await step('关联 · '+route[1]+' → '+route[3],async()=>{
      if(i)await fill(route);
      await save();
      assert.equal(await combo('现有层间对应').locator('option').count(),i+2);
    });
    if(!i)await step('重复选择同一对端点，核对禁用状态',async()=>{
      await fill(route);await page.getByText('已存在这组层间对应。',{exact:true}).waitFor();
      assert.ok(await button('添加对应').isDisabled());
    });
  }
  await step('下载三层校勘项目，逐条比对 18 组导航的端点',async()=>{
    await button('关闭编辑面板').click();
    const w=await download(ctx,'模拟校勘');
    assert.deepEqual(w.records,original.records);assert.deepEqual(w.relations,original.relations);
    const c=config(w);
    for(const k of ['layers','nodeDisplays','relationDisplays'])assert.deepEqual(c[k],config(original)[k]);
    const resolve=id=>{
      const d=c.nodeDisplays.find(n=>n.id===id);
      return [c.layers.find(l=>l.id===d.layerId).name,w.records.find(r=>r.id===d.entityId).fields.name];
    };
    assert.deepEqual(c.transitions.map(t=>[...resolve(t.upperNodeDisplayId),...resolve(t.lowerNodeDisplayId)]),paths);
  });
}
