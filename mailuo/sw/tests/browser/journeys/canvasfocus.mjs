import assert from 'node:assert/strict';
import {checkCanvasCount} from './canvas-count.mjs';

export async function run({openProject,page,step,button}){
  const books='button.spatial-content-badge',relations='[data-authored-edge-labels] button';
  const press=key=>page.keyboard.press(key);
  const active=selector=>page.locator(selector+':focus-visible').isVisible();
  async function explore(selector){
    const items=page.locator(selector+':visible');
    const size=await items.count();
    assert.ok(size>1);
    assert.equal(await items.evaluateAll(nodes=>nodes.filter(n=>n.tabIndex===0).length),1);
    assert.ok(await active(selector));
    const index=()=>items.evaluateAll(nodes=>nodes.indexOf(document.activeElement));
    await press('Home');
    for(let i=0;i<size;i++){
      assert.equal(await index(),i);
      await press('ArrowRight');
    }
    assert.equal(await index(),0);
    await press('ArrowUp');assert.equal(await index(),size-1);
    await press('ArrowDown');assert.equal(await index(),0);
    await press('End');assert.equal(await index(),size-1);
    await press('ArrowLeft');assert.equal(await index(),size-2);
    console.log(selector,size);
  }
  await openProject('newton',{read:true});
  await step('在阅读画布展开全图',async()=>{
    await button('全图').click();
    await checkCanvasCount(page,52);
    await page.mouse.move(8,100);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
  });
  await step('从工具栏用 Tab 到达书页，用方向键遍历每个可见入口',async()=>{
    for(let i=0;i<12&&!await active(books);i++)await press('Tab');
    await explore(books);
  });
  await step('按一次 Tab 进入关系，逐项浏览名称',async()=>{
    await press('Tab');
    await explore(relations);
  });
  await step('离开及返回时保留同一关系，再返回书页用回车读对应记录',async()=>{
    const focused=await page.locator(relations+':focus').elementHandle();
    await press('Tab');
    assert.equal(await active(relations),false);
    await press('Shift+Tab');
    assert.ok(await focused.evaluate(node=>node===document.activeElement));
    await focused.dispose();
    await press('Shift+Tab');
    assert.ok(await active(books));
    const label=await page.locator(books+':focus').getAttribute('aria-label');
    const name=label.match(/^读取 (.+) 的正文、笔记或引文$/)[1];
    await press('Enter');
    await page.getByRole('region',{name:'记录内容'}).getByRole('heading',{name,exact:true}).waitFor();
  });
}
