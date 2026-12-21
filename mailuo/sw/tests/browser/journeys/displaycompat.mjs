// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs displaycompat /absolute/evidence 1440
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject,dir,width,height}=ctx;
  await openProject('demo',{read:true});
  const before=await download(ctx,'缩放前');
  const session=await page.context().newCDPSession(page);
  const samples=[];
  for(const ratio of [1,1.25,1.5,2,1]){
    await step(`桌面缩放 ${ratio*100}%：画布与操作`,async()=>{
      // CDP changes devicePixelRatio without firing Chromium's resolution or
      // resize events. Resize the emulated window as well to exercise the
      // desktop resize path rather than silently changing the property.
      await session.send('Emulation.setDeviceMetricsOverride',{width:width+1,height,deviceScaleFactor:ratio,mobile:false});
      await session.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:ratio,mobile:false});
      await page.waitForFunction(r=>window.devicePixelRatio===r,ratio);
      await page.waitForTimeout(400);
      const sample=await page.evaluate(()=>{
        const canvas=document.querySelector('.spatial-canvas-host canvas');
        const bounds=canvas.getBoundingClientRect();
        return {devicePixelRatio,canvasWidth:canvas.width,canvasHeight:canvas.height,width:bounds.width,height:bounds.height,
          visibleRecords:window.__spatialDebug?.diagnose()?.nodes.filter(n=>n.kind==='record'&&n.frame?.visible).length};
      });
      samples.push(sample);await writeFile(join(dir,'scale.json'),JSON.stringify(samples,null,2));
      assert.equal(sample.visibleRecords,4);
      assert.ok(Math.abs(sample.canvasWidth-Math.floor(sample.width*ratio))<=1,JSON.stringify(sample));
      assert.ok(Math.abs(sample.canvasHeight-Math.floor(sample.height*ratio))<=1,JSON.stringify(sample));
      assert.ok(await button('下载副本').isVisible());
      const node=await page.evaluate(()=>{
        const rect=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
        const n=window.__spatialDebug.diagnose().nodes.find(n=>n.kind==='record'&&n.frame?.visible&&n.screen.inFront&&n.screen.x>0&&n.screen.x<rect.width&&n.screen.y>0&&n.screen.y<rect.height);
        return n&&{x:rect.left+n.screen.x,y:rect.top+n.screen.y};
      });
      assert.ok(node);await page.mouse.click(node.x,node.y);await settle(page);
      assert.ok(await page.getByRole('region',{name:'选中节点操作'}).isVisible());
    });
  }
  await step('键盘导航与滚轮调整视图',async()=>{
    await button('下载副本').focus();
    await page.keyboard.press('Tab');
    assert.notEqual(await page.evaluate(()=>document.activeElement?.tagName),'BODY');
    const host=await page.locator('.spatial-canvas-host').boundingBox();
    const zoom=await page.evaluate(()=>window.__spatialDebug.snapshot().camera.zoom);
    await page.mouse.move(host.x+host.width*.5,host.y+host.height*.8);
    await page.mouse.wheel(0,-50);
    await page.waitForFunction(before=>window.__spatialDebug.snapshot().camera.zoom!==before,zoom);
    await settle(page);
  });
  await step('缩放后下载项目，核对数据完整',async()=>assert.deepEqual(await download(ctx,'缩放后'),before));
  await session.detach();
}
