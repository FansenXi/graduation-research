import assert from 'node:assert/strict';
import {readingMap,viewportCount,gravity,printing,halley} from './linked.mjs';

export async function run(context){
  return checkWheel(context,'空间');
}

export async function checkWheel(context,mode){
  const {page,step,button,openProject}=context;
  const {main,heading,selected,count,center,click}=readingMap(context);
  const zoomedCount=n=>viewportCount(page,n);
  const edition='《原理》1687 初版',comets='《彗星概要》1705';
  const back=button(mode==='逐层展开'?'沿来路返回':'返回上一视点');
  const zoom=async()=>Number(await page.getByLabel('相机距离',{exact:true}).inputValue());
  async function wheel(from,to,delta){
    await page.mouse.move(...await center(from));
    for(let i=0;i<8&&!await heading(to).isVisible();i++){
      await page.mouse.wheel(0,delta);
      await page.waitForTimeout(240);
    }
    await page.mouse.move(7,105);
    await selected(to,52,zoomedCount);
    console.log('滚动',from,to,'相机距离',await zoom());
  }
  await openProject('newton');
  await step('预览'+mode+'，核对四层同时出现',async()=>{
    await button('预览').click();await count(52);
    if(mode==='空间')await button('空间').click();
    await page.getByRole('button',{name:mode,exact:true,pressed:true}).waitFor();
    await page.waitForTimeout(1200);
  });
  await step('点引力，轻滚一次留在本层',async()=>{
    await click(gravity,52);
    await page.mouse.move(...await center(gravity));
    const original=await zoom();
    await page.mouse.wheel(0,-65);
    await selected(gravity,52,zoomedCount);
    assert.ok(await zoom()<original,'轻滚应拉近镜头');
    assert.ok(mode==='逐层展开'?await back.isDisabled():!await back.isVisible());
  });
  await step('继续向里滚到相邻小事件',()=>wheel(gravity,printing,-110));
  await step('从印刷决定沿层序滚到哈雷',()=>wheel(printing,halley,-110));
  const previous=await zoom();
  if(mode==='逐层展开')await step('向初版滚动两次，停下看哈雷与书的连接',async()=>{
    await page.mouse.move(...await center(halley));
    await page.mouse.wheel(0,-110);
    await page.waitForTimeout(240);
    await page.mouse.wheel(0,-110);
    await selected(halley,52,zoomedCount);
    const mid=await zoom();
    console.log('出发、暂停时的距离',previous,mid);
    assert.ok(mid<previous);
  });
  await step('从哈雷滚入初版，书名仍完整',()=>wheel(halley,edition,-110));
  await step('按返回，恢复哈雷和进入著作层前的镜头',async()=>{
    await back.click();await selected(halley,52,zoomedCount);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const restored=await zoom();
    console.log('出发、返回时的距离',previous,restored);
    assert.ok(Math.abs(restored-previous)<.1,'返回后的距离改变');
  });
  await step('适配视图后直接点彗星概要',async()=>{
    await button('适配视图').click();await page.waitForTimeout(1100);
    await click(comets,52);
    await main.getByText(halley,{exact:true}).first().waitFor();
  });
  await step('从彗星概要向外滚，回到刚才选中的哈雷',()=>wheel(comets,halley,110));
}
