// Run after build from sw: node tests/browser/depth-reversal.mjs /tmp/newton-reversal
import assert from 'node:assert/strict';
import {runReader,newtonCase,comparePositions} from './reader-journey.mjs';

await runReader(async({page,button,frames,step,point,press,zoom})=>{
  await press('top','俯视','从塔顶进入');
  await point('gravity',newtonCase.gravity);
  const {x,y}=frames.gravity.points.find(p=>p.selected);
  await zoom('approach','向下两格，停在第一层与第二层之间',x,y);
  for(const key of ['reverse','restored']){
    await step(key,['wheel','反向一格',x,y,110,1],async()=>{
      await page.mouse.move(x,y);await page.mouse.wheel(0,110);
    });
    assert.equal(frames[key].selection,newtonCase.gravity);
  }
  const depth=k=>frames[k].camera.readingDepth;
  assert.ok(depth('approach')<depth('reverse')&&depth('reverse')<depth('gravity'));
  assert.ok(depth('gravity')===depth('restored'),'the top has the same optical depth at +0 and -0');
  comparePositions(frames.gravity,frames.restored);

  // Interrupt a committed move via an actual right-button drag, without
  // touching the selection. Only poll the lens to identify the moment.
  const action=['click-drag','进入事件层的途中右键拖动'];
  await step('interrupt',action,async()=>{
    await button('向下读').click();
    const sample=await page.waitForFunction(origin=>{
      const z=window.__spatialDebug.snapshot().camera.readingDepth;
      return z<origin?z:false;
    },depth('gravity'));
    action.push(await sample.jsonValue());
    await page.mouse.move(180,310);
    await page.mouse.down({button:'right'});
    await page.mouse.move(215,318,{steps:4});
    await page.mouse.up({button:'right'});
  });
  assert.equal(frames.interrupt.selection,newtonCase.printing);
  assert.ok(action[2]>depth('interrupt'),'未在运动中捕获相机');
  assert.equal(depth('interrupt'),-2.5);
  assert.equal(frames.interrupt.points.filter(p=>p.layer===frames.interrupt.current).length,11);
  assert.ok(frames.interrupt.points.some(p=>p.name===newtonCase.halley&&p.title));
});
