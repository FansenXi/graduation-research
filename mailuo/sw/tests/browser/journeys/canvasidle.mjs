// A scene can be quiet either because it is settled or because it is
// stranded mid-gesture. Check the visible result before counting idle frames.
import assert from 'node:assert/strict';
import {gravity,readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,openProject}=ctx;
  const {count,center,fullTitle}=readingMap(ctx);
  let last=0;
  const serial=()=>page.evaluate(()=>window.__spatialDebug.diagnose()?.currentFrameSerial);
  async function waitUntilIdle(){
    await page.mouse.move(5,90);
    await page.waitForFunction(previous=>{
      const debug=window.__spatialDebug,scene=debug?.diagnose();
      return scene?.currentFrameSerial>previous&&!debug.snapshot().animating&&
        scene.nodes.some(n=>n.kind==='record'&&n.frame?.visible&&n.labelVisible)&&
        scene.nodes.every(n=>n.frame?.weight===1);
    },last,{timeout:30000,polling:150});
    // Allow the slower layer fades and the trailing HUD readout to finish.
    const deadline=Date.now()+15000;
    do{
      last=await serial();
      await page.waitForTimeout(1000);
      if(last&&(await serial())===last)return;
    }while(Date.now()<deadline);
    assert.fail('静止后画布仍持续绘制');
  }
  await openProject('newton',{read:true});
  await step('逐层展开视图显示 52 个节点后画布停稳',async()=>{
    await count(52);await waitUntilIdle();
  });
  await step('鼠标进入标题，移开后恢复静止',async()=>{
    await page.mouse.move(...await center(gravity));await fullTitle(gravity,'hovered');
    await waitUntilIdle();
    assert.equal(await page.locator('.spatial-label[data-hovered="true"]:visible').count(),0);
  });
  await step('切换到俯视，等待镜头和图层停稳',async()=>{
    await button('俯视').click();await waitUntilIdle();
  });
  await step('切换到聚焦，选中引力后标题完整显示',async()=>{
    await button('聚焦').click();await count(3);await waitUntilIdle();
    await page.mouse.click(...await center(gravity));
    await fullTitle(gravity,'selected');await waitUntilIdle();
  });
  await step('进入编辑并显示小事件，确认十四个可见节点',async()=>{
    await button('进入编辑').click();await button('显示「小事件」').click();
    await count(14);await waitUntilIdle();
  });
  await step('撤销后恢复最初三个节点和静止状态',async()=>{
    await button('撤销').click();await count(3);await waitUntilIdle();
  });
}
