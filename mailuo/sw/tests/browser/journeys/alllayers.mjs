import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  const main=page.getByRole('main');
  const canvas=main.locator('canvas:visible').first();
  const layers=page.getByRole('group',{name:'当前视图图层'});
  const inspector=page.getByRole('region',{name:'选中节点操作'});
  const halley='埃德蒙·哈雷',book='《原理》1687 初版';
  const events='小事件',people='人物',books='著作、书信与手稿';
  const show=name=>button('显示「'+name+'」',layers);
  const hide=name=>button('隐藏「'+name+'」',layers);
  const heading=name=>inspector.getByRole('heading',{name,exact:true});
  const undo=button('撤销');

  async function check(count,selected){
    const pattern=new RegExp('^'+count+'\\s*个(?:可见)?节点');
    const total=main.getByText(pattern).filter({visible:true}).first();
    await total.waitFor({timeout:25000});
    await page.waitForTimeout(selected?1250:700);
    assert.ok(await button('预览').isVisible(),'应始终留在编辑模式');
    assert.ok(await total.isVisible(),'画布稳定后应有 '+count+' 个节点');
    if(!selected){
      assert.equal(await inspector.isVisible(),false,'不应有选中节点');
      assert.equal(await layers.getByText(/^已选 [1-9]/).count(),0);
      return;
    }
    await heading(selected).waitFor();
    const view=await canvas.boundingBox(),status=await total.boundingBox(),tools=await button('适配视图').boundingBox();
    const titles=main.getByText(selected,{exact:true}).filter({visible:true});
    const boxes=await Promise.all((await titles.all()).map(label=>label.boundingBox()));
    assert.ok(boxes.some(box=>box&&box.width>0&&box.height>0&&box.x>=view.x&&box.x+box.width<=view.x+view.width&&
      box.y>=tools.y+tools.height&&box.y+box.height<=Math.min(view.y+view.height,status.y)),
      '画布中看不到完整的选中标题「'+selected+'」');
  }

  await openProject('newton');
  const initialUndo=await undo.isEnabled();
  await step('编辑模式核对三个科学发现',async()=>{
    await hide('科学发现').waitFor();
    await check(3);
  });
  for(const [name,count] of [[events,14],[people,32],[books,52]]){
    await step('用眼睛按钮显示「'+name+'」',async()=>{
      await show(name).click();
      await hide(name).waitFor({timeout:25000});
      await check(count);
    });
  }
  await step('四层全显示时搜索哈雷',async()=>{
    const search=page.getByLabel('搜索知识对象');
    await search.click();await search.fill('哈雷');
    await page.getByRole('region',{name:'搜索结果'}).waitFor();
    await check(52);
  });
  await step('点选埃德蒙·哈雷，在 52 个节点中核对人物标题',async()=>{
    const results=page.getByRole('region',{name:'搜索结果'});
    await results.getByRole('button',{name:/^埃德蒙·哈雷/}).first().click();
    await heading(halley).waitFor();
    await check(52,halley);
  });
  await step('切回图层，确认四层持续显示且已选一人',async()=>{
    await page.getByRole('tab',{name:'图层',exact:true}).click();
    for(const name of ['科学发现',events,people,books])await hide(name).waitFor();
    await button('选择「人物」',layers).getByText('已选 1',{exact:true}).waitFor();
    await check(52,halley);
  });
  await step('从右侧进入《原理》1687 初版',async()=>{
    await inspector.getByRole('button',{name:/^前往 .*《原理》1687 初版$/}).click();
    await heading(book).waitFor();
    await button('选择「'+books+'」',layers).getByText('已选 1',{exact:true}).waitFor();
    await check(52,book);
  });
  await step('返回上一视点，核对哈雷仍是选中人物',async()=>{
    await button('返回上一视点').click();
    await heading(halley).waitFor();
    await check(52,halley);
  });
  await step('点击画布右下方空白处，取消选择并保留四层',async()=>{
    const box=await canvas.boundingBox();
    await page.mouse.click(box.x+box.width*.93,box.y+box.height*.83);
    await heading(halley).waitFor({state:'hidden'});
    await check(52);
  });
  for(const [name,count] of [[books,32],[people,14],[events,3]]){
    await step('撤销显示「'+name+'」，核对剩余 '+count+' 个节点',async()=>{
      await undo.click();
      await show(name).waitFor({timeout:25000});
      await check(count);
    });
  }
  await step('核对初始显隐状态和撤销记录',async()=>{
    await hide('科学发现').waitFor();
    for(const name of [events,people,books])await show(name).waitFor();
    assert.equal(await undo.isEnabled(),initialUndo);
    await check(3);
  });
}
