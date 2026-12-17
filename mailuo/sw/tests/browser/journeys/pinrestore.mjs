import assert from 'node:assert/strict';
import {readingMap} from './linked.mjs';
import {settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step,openProject}=ctx;
  const {center,panel,heading}=readingMap(ctx);
  const title='湿地公园',other='近郊树林';
  const pin=name=>page.getByRole('region',{name:'锁定编辑 · '+name,exact:true});
  const move=async(x,y,toX,toY)=>{await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(toX,toY,{steps:8});await page.mouse.up();};
  let expected;
  if(process.env.PIN_RESTORE_PROJECT)await openProject(process.env.PIN_RESTORE_PROJECT);
  else await step('新建测试项目',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByLabel('大纲内容').fill('观鸟路线\n  湿地公园\n  近郊树林');
    await button('添加',dialog).click();await heading('观鸟路线').waitFor();
  });
  await step('固定两个主题并调整浮窗',async()=>{
    await settle(page);await page.mouse.click(...await center(other));await heading(other).waitFor();await button('固定窗口',panel).click();
    await button('收起窗口',pin(other)).click();
    await page.mouse.click(...await center(title));await heading(title).waitFor();await button('固定窗口',panel).click();
    const first=pin(title);await first.waitFor();let box=await first.boundingBox();
    await move(box.x+40,box.y+16,box.x+105,box.y+60);box=await first.boundingBox();
    await move(box.x+box.width-8,box.y+box.height-8,box.x+box.width+35,box.y+box.height+24);
    expected=await first.boundingBox();
    await page.waitForFunction(()=>Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).some(k=>k?.startsWith('mailuo.pinned-windows.v1:')&&JSON.parse(localStorage.getItem(k)).length===2));
  });
  await step('刷新后恢复浮窗、手调几何和收起状态',async()=>{
    await page.reload();await pin(title).waitFor({timeout:30000});
    assert.deepEqual(await pin(title).boundingBox(),expected);
    await button('显示锁定窗口 · '+other).waitFor();assert.equal(await pin(other).isVisible(),false);
    const stored=await page.evaluate(()=>{const k=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).find(k=>k?.startsWith('mailuo.pinned-windows.v1:'));return JSON.parse(localStorage.getItem(k));});
    assert.equal(stored.length,2);assert.ok(stored.every(x=>Object.keys(x).every(k=>['viewId','displayId','placement','frame'].includes(k))));
    assert.ok(!JSON.stringify(stored).includes(title));
    await button('停靠右侧',pin(title)).click();await button('浮动窗口',pin(title)).waitFor();
  });
  await step('返回首页重开同一会话',async()=>{
    await button('返回工作区首页').click();await button('返回首页').click();await button('新建项目').waitFor();
    await page.getByRole('link',{name:/打开项目/}).first().click();await pin(title).waitFor({timeout:30000});
    await button('浮动窗口',pin(title)).waitFor();await button('显示锁定窗口 · '+other).waitFor();
    await button('浮动窗口',pin(title)).click();assert.deepEqual(await pin(title).boundingBox(),expected);
  });
  await step('关闭后刷新不再恢复',async()=>{
    await button('关闭',pin(title)).click();await page.waitForFunction(()=>{const k=Array.from({length:localStorage.length},(_,i)=>localStorage.key(i)).find(k=>k?.startsWith('mailuo.pinned-windows.v1:'));return JSON.parse(localStorage.getItem(k)).length===1;});
    await page.reload();await button('显示锁定窗口 · '+other).waitFor({timeout:30000});
    assert.equal(await pin(title).count(),0);
  });
  await step('新会话没有旧项目的固定窗口',async()=>{
    await button('返回工作区首页').click();await button('返回首页').click();await button('新建项目').click();
    await button('新建节点').waitFor();assert.equal(await pin(title).count(),0);assert.equal(await pin(other).count(),0);
  });
}
