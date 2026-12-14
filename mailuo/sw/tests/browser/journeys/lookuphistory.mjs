import assert from 'node:assert/strict';
import {readingMap,gravity,printing,halley} from './linked.mjs';

export async function run(context){
  const {page,step,button,openProject}=context;
  const {main,panel,heading,count,center,fullTitle,selected,click}=readingMap(context);
  const hooke='罗伯特·胡克',newton='艾萨克·牛顿';
  const input=page.getByLabel('搜索知识对象');
  const back=button('返回上一视点');
  const previousLabels=main.locator('[data-reading-previous=true]:visible');
  const distance=async()=>Number(await page.getByLabel('相机距离',{exact:true}).inputValue());
  const assertNoLine=async()=>assert.equal(await previousLabels.count(),0,'自由浏览时出现了虚假的来路标记');
  async function search(name){
    await input.click();await input.fill(name);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+name)}).first().click();
    await heading(name).waitFor();await page.waitForTimeout(1150);
    await fullTitle(name,'selected');await assertNoLine();
  }
  // A single canvas pick keeps the current focus layout. Following the
  // explicit route changes the subject and records the authored trail.
  async function followPrintingRoute(){
    await button('前往 小事件 · '+printing,panel).click();
    await page.mouse.move(7,105);
    await selected(printing,6);
  }
  async function previous(name,query){
    assert.ok((await back.innerText()).includes(name),'返回前应能直接读到目标记录 '+name);
    await back.click();await heading(name).waitFor();await page.waitForTimeout(1150);
    await fullTitle(name,'selected');assert.equal(await input.inputValue(),query);
  }
  await openProject('newton');
  await step('编辑画布选中引力，再进入聚焦预览',async()=>{
    await count(3);await click(gravity,3);await button('预览').click();
    await button('聚焦').click();await selected(gravity,10);
  });
  let position,zoom;
  await step('沿作者路线点印刷决定，记录视角和来路',async()=>{
    await followPrintingRoute();await back.waitFor();await previousLabels.filter({hasText:gravity}).waitFor();
    position=await center(printing);zoom=await distance();
  });
  await step('通过搜索查看路线上的哈雷，核对未标注来路',()=>search(halley));
  await step('返回印刷决定，核对引力的来路标记已恢复',async()=>{
    await previous(printing,'');await previousLabels.filter({hasText:gravity}).waitFor();
  });
  await step('跨层搜索胡克',()=>search(hooke));
  await step('同层搜索牛顿',()=>search(newton));
  await step('返回胡克，核对检索词',async()=>{await previous(hooke,hooke);await assertNoLine();});
  await step('展开全图',async()=>{await button('全图').click();await selected(hooke,52);});
  await step('点全图中与胡克没有直接路线的引力节点',async()=>{
    await click(gravity,52);await assertNoLine();
  });
  await step('返回胡克，仍在全图',async()=>{
    await previous(hooke,hooke);await count(52);await assertNoLine();
  });
  await step('再返回印刷决定，核对聚焦范围、画布位置、距离、检索词和来路',async()=>{
    await previous(printing,'');await count(6);
    const [x,y]=await center(printing);
    assert.ok(Math.hypot(x-position[0],y-position[1])<4);
    assert.ok(Math.abs(await distance()-zoom)<.02);
    await previousLabels.filter({hasText:gravity}).waitFor();
  });
  await step('返回作者路线起点，核对没有额外的历史记录',async()=>{
    await previous(gravity,'');await count(10);assert.ok(!await back.isVisible());
  });
  await step('再沿作者路线进入印刷决定',()=>followPrintingRoute());
  await step('点画布空白取消选择',async()=>{
    const box=await main.locator('canvas:visible').first().boundingBox();
    await page.mouse.click(box.x+22,box.y+box.height-95);
    await heading(printing).waitFor({state:'hidden'});
    await page.waitForTimeout(900);
  });
  await step('取消选择后搜索胡克',()=>search(hooke));
  await step('返回取消选择前的印刷决定',async()=>{
    await previous(printing,'');await count(6);
    await previousLabels.filter({hasText:gravity}).waitFor();
  });
  await step('返回引力，不重复记录空白点击',async()=>{
    await previous(gravity,'');await count(10);assert.ok(!await back.isVisible());
  });
  await step('在全图中重新搜索胡克',async()=>{
    await button('全图').click();await selected(gravity,52);await search(hooke);
  });
  await step('返回编辑，核对预览前的选择与检索词',async()=>{
    await button('返回编辑').click();await selected(gravity,3);assert.equal(await input.inputValue(),'');
  });
}
