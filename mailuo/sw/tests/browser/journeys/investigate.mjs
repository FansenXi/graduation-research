import assert from 'node:assert/strict';
import {readingMap,gravity,printing,halley,letter} from './linked.mjs';

export async function run(context){
  const {page,step,button,openProject}=context;
  const {main,panel,heading,destination,count,center,fullTitle,selected,click,focus}=readingMap(context);
  const hooke='罗伯特·胡克';
  const mode=name=>page.getByRole('button',{name,exact:true,pressed:true}).waitFor();
  const choice=page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^罗伯特·胡克/}).first();
  const back=button('返回上一视点'),undo=button('撤销');
  const description=page.locator('textarea#field-description');
  const name=page.locator('#field-name');
  const distance=([x1,y1],[x2,y2])=>Math.hypot(x1-x2,y1-y2);
  let eventPosition,personPosition,original;
  await openProject('newton');
  await count(3);
  const initialUndo=await undo.isEnabled();
  await step('从编辑画布进入聚焦预览',async()=>{
    await button('预览').click();
    await button('聚焦').click();
    await mode('聚焦');await count(3);await page.waitForTimeout(1100);
  });
  await step('双击引力，展开第一圈去向',()=>focus(gravity,10));
  await step('双击印刷决定，核对哈雷也在画布上',async()=>{
    await focus(printing,6);await center(halley);
  });
  await step('拖动画布，记下印刷决定和哈雷的位置',async()=>{
    const before=await center(printing);
    const box=await main.locator('canvas:visible').first().boundingBox();
    const x=box.x+box.width*.18,y=box.y+box.height*.2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+18,y+22,{steps:8});await page.mouse.up();
    await selected(printing,6);
    eventPosition=await center(printing);personPosition=await center(halley);
    console.log('平移前后',before,eventPosition,'哈雷',personPosition);
    assert.ok(distance(before,eventPosition)>8,'拖动后视角未改变');
  });
  await step('搜索当前画布外的胡克',async()=>{
    const search=page.getByLabel('搜索知识对象');
    await search.click();await search.fill(hooke);await choice.waitFor();
  });
  await step('点选胡克并核对聚焦主体',async()=>{
    await choice.click();await heading(hooke).waitFor();await mode('聚焦');
    await page.waitForTimeout(1150);await fullTitle(hooke,'selected');
  });
  await step('切换到全图，保留胡克',async()=>{
    await button('全图').click();await mode('全图');await selected(hooke,52);
  });
  await step('返回上一视点，核对聚焦范围和拖动过的画布位置',async()=>{
    await back.click();await mode('聚焦');await selected(printing,6);
    for(const [subject,previous] of [[printing,eventPosition],[halley,personPosition]]){
      const current=await center(subject);
      console.log('返回后',subject,previous,current);
      assert.ok(distance(current,previous)<4,subject+' 未回到之前的画布位置');
    }
  });
  await step('再返回一站，核对搜索前的引力视点',async()=>{
    await back.click();await mode('聚焦');await selected(gravity,10);
  });
  await step('点返回编辑，核对最初的三个发现、选择和撤销状态',async()=>{
    await button('返回编辑').click();
    await button('预览').waitFor();await count(3);await page.waitForTimeout(1100);
    for(const subject of ['白光由不同色光组成',gravity,'预言彗星再次回归'])await center(subject);
    assert.equal(await panel.isVisible(),false);
    assert.equal(await back.isVisible(),false);
    assert.equal(await undo.isEnabled(),initialUndo);
  });
  await step('从编辑画布进入全图',async()=>{
    await button('全图').click();await mode('全图');await count(52);
    await page.waitForTimeout(1150);
  });
  await step('在全图点引力',()=>click(gravity,52));
  await step('进入印刷决定',()=>click(printing,52));
  await step('沿右栏去向打开哈雷报告印刷决定的信',async()=>{
    await destination(letter).click();await selected(letter,52);
    await button('返回编辑').waitFor();await button('转到编辑').waitFor();
  });
  await step('点转到编辑，直接核对这封信的名称和原文',async()=>{
    await button('转到编辑').click();await name.waitFor();
    assert.equal(await name.inputValue(),letter);
    original=await description.inputValue();
    assert.match(original,/1686 年 5 月 22 日/);
    assert.equal(await undo.isEnabled(),initialUndo,'转到编辑产生了多余的撤销记录');
  });
  const revised='哈雷在这封信中报告了《原理》第一卷的呈交经过和印刷决定。';
  await step('修改隔离副本中的信件说明，移出输入框保存',async()=>{
    await description.click();await description.fill(revised);await page.keyboard.press('Tab');
    await page.getByRole('button',{name:'撤销',exact:true,disabled:false}).waitFor({timeout:25000});
  });
  await step('关闭编辑面板，在信件正文中确认改动',async()=>{
    await button('关闭编辑面板').click();await heading(letter).waitFor();
    await panel.getByText(revised,{exact:true}).waitFor({timeout:25000});
  });
  await step('撤销并核对信件原文、选择和撤销状态',async()=>{
    await undo.click();
    await panel.getByText(original,{exact:true}).waitFor({timeout:25000});
    await heading(letter).waitFor();
    assert.equal(await undo.isEnabled(),initialUndo);
  });
}
