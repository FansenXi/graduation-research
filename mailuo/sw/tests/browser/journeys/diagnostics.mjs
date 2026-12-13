import assert from 'node:assert/strict';

export async function run({page,step,button,openProject}){
  await openProject('newton');
  const trigger=page.getByRole('button',{name:/^诊断/});
  const panel=page.getByRole('region',{name:'画布诊断',exact:true});
  const distance=page.getByLabel('相机距离',{exact:true});
  await step('确认图层和可见节点数仅显示一次，样式问题以数量提示',async()=>{
    const bar=page.getByLabel('画布状态',{exact:true});
    await bar.waitFor();
    assert.match(await bar.innerText(),/\d+ 个可见节点/);
    assert.equal(await page.getByText(/\d+ 个可见节点/).filter({visible:true}).count(),1);
    assert.equal(await distance.isVisible(),false);
    assert.equal(await panel.isVisible(),false);
    assert.match(await trigger.getAttribute('title'),/20 处样式未生效/);
    assert.ok(Number(await distance.inputValue())>0);
    await button('适配视图').waitFor();
  });
  await step('按 Enter 查看诊断和图例',async()=>{
    await trigger.focus();await page.keyboard.press('Enter');
    await panel.waitFor();
    assert.match(await panel.innerText(),/20 处样式未生效/);
    assert.match(await panel.innerText(),/精简渲染/);
    assert.match(await panel.innerText(),/关系线可点选/);
    await distance.waitFor();
  });
  await step('按 Esc 收起诊断并返回入口焦点',async()=>{
    await distance.focus();await page.keyboard.press('Escape');
    await panel.waitFor({state:'hidden'});
    assert.ok(await trigger.evaluate(node=>node===document.activeElement));
  });
  await step('进入预览，检查适配视图与编辑工具',async()=>{
    await button('预览').click();await button('返回编辑').waitFor();
    await button('适配视图').click();
    for(const title of ['画布建点','移动','连线'])assert.equal(await button(title).isVisible(),false);
  });
  await step('从诊断进入调试并关闭',async()=>{
    await trigger.click();await button('调试',panel).click();
    const debug=page.getByRole('complementary',{name:'三维调试面板'});
    await debug.waitFor();await button('关闭',debug).click();await debug.waitFor({state:'hidden'});
  });
}
