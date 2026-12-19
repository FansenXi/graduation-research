import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,openProject,button}=ctx;
  await openProject('demo');
  const search=page.getByRole('textbox',{name:'搜索知识对象'});
  const results=page.getByRole('region',{name:'搜索结果',exact:true});
  const target=button('陈冬',results);
  const preview=page.getByRole('dialog',{name:'选区删除预览'});
  const shelf=page.getByRole('region',{name:'项目资源',exact:true});
  async function capture(name){
    const saved=await download(ctx,name);
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
    return saved;
  }
  async function checkTotal(count){
    await button('关系').click();
    const links=shelf.getByRole('region',{name:'语义关系'});
    assert.equal(await links.getByRole('button').count(),count);
    assert.equal((await links.locator('.resource-total').innerText()).replace(/\s/g,''),'语义关系'+count);
    await page.keyboard.press('Escape');await shelf.waitFor({state:'hidden'});
  }
  async function remove(result){
    await result.click();
    await button('移除选中显示').click();
    await button('确认移除显示',preview).click();
    await preview.waitFor({state:'hidden'});
    await settle(page);
  }
  const initial=await capture('移除前');
  const record=initial.records.find(item=>item.fields.name==='陈冬');
  const displays=w=>config(w).nodeDisplays.filter(item=>item.entityId===record.id);
  assert.equal(displays(initial).length,2);
  let remaining,removed;
  await step('移除陈冬在通信层的显示，保留人物层的定位入口',async()=>{
    await checkTotal(initial.relations.length);
    await search.fill('陈冬');
    await remove(results.getByRole('button',{name:/^陈冬 · 通信/}));
    remaining=await capture('保留一处显示');
    assert.equal(displays(remaining).length,1);
    await search.fill('陈冬');
    await target.waitFor();
    assert.equal(await target.isEnabled(),true);
  });
  await step('移除最后一处显示，核对记录、关系和项目总计',async()=>{
    await remove(target);
    removed=await capture('移除全部显示');
    assert.deepEqual(displays(removed),[]);
    assert.deepEqual(removed.records,initial.records);
    assert.deepEqual(removed.relations,initial.relations);
    await checkTotal(initial.relations.length);
  });
  await step('搜索仍在项目中的陈冬，核对无法定位的原因和可用操作',async()=>{
    await search.fill('陈冬');
    await results.getByText(/当前视图没有此对象的显示/).waitFor();
    assert.equal(await target.isDisabled(),true);
    await button('在图层中引用',results).waitFor();
  });
  await step('打开图层编辑器，核对已预选陈冬',async()=>{
    await button('在图层中引用',results).click();
    const reference=page.getByRole('combobox',{name:'引用已有对象',exact:true});
    await reference.waitFor();
    assert.equal(await reference.inputValue(),record.id);
    assert.equal(await button('添加节点显示').isEnabled(),true);
    const pending=page.locator('.project-unsaved-state').filter({hasText:/^修改待确认$/});
    assert.equal(await pending.count(),0);
    await reference.selectOption(initial.records.find(item=>item.id!==record.id).id);
    await pending.waitFor();
  });
  await step('关闭编辑器，核对仅预选记录未写入项目',async()=>{
    await button('关闭编辑面板').click();
    assert.deepEqual(await capture('关闭引用'),removed);
  });
  await step('撤销最后一次移除，再次搜索并定位陈冬',async()=>{
    await button('撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    await search.fill('陈冬');
    await target.click();
    await page.waitForFunction(id=>window.__spatialDebug?.snapshot()?.selectedId===id,record.id);
    assert.deepEqual(await capture('撤销移除'),remaining);
  });
}
