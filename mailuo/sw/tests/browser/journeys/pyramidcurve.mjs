import assert from 'node:assert/strict';
import {readingMap,gravity} from './linked.mjs';

export async function run(context){
  const {page,button,step,openProject,width}=context;
  const {click,count,heading}=readingMap(context);
  const edition='《原理》1687 初版';
  // Fixed positions measured on the dashed curve in the gravity screenshot.
  // The straight chord lies to its left. Faint publication and correspondence
  // branches cross the thread around the narrow-screen sample.
  const [x,y]=width===1024?[495,407]:[713,480];
  await openProject('newton');
  await step('在逐层预览中点引力，找到直达初版的弯线',async()=>{
    await button('预览').click();await count(52);await page.waitForTimeout(1200);
    await click(gravity,52);
  });
  await step('在人物层内沿弯线点击，打开通往初版的阅读路线',async()=>{
    await page.mouse.move(x,y);await page.waitForTimeout(300);
    await page.mouse.click(x,y);await page.mouse.move(7,105);
    await button('前往 著作、书信与手稿 · '+edition,page.getByRole('region',{name:'阅读路线'})).waitFor();
    assert.equal(await page.getByText('选择关系线',{exact:true}).isVisible(),false);
  });
  await step('从阅读路线前往初版，按返回恢复引力',async()=>{
    await button('前往 著作、书信与手稿 · '+edition,page.getByRole('region',{name:'阅读路线'})).click();
    await heading(edition).waitFor();await page.waitForTimeout(1050);
    await button('返回上一视点').click();await heading(gravity).waitFor();await page.waitForTimeout(1050);
  });
}
