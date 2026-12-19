import assert from 'node:assert/strict';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';

/** Use only the visible canvas, its rendered text and the named desktop controls. */
export async function run({page,step,button,dir,width}) {
  const canvas=page.getByRole('main').locator('canvas:visible').first();
  const nameField=page.getByRole('textbox',{name:'节点名称'});
  const label=name=>page.getByRole('main').getByText(name,{exact:true}).first();
  const start='牛顿',end='莱布尼茨';
  const issues=[];

  await step('首页选择新建项目',async()=>{
    await button('新建项目').click();
    await button('新建节点').waitFor();
  });
  await step('在空工作区选择新建节点',async()=>{
    await button('新建节点').click();
  });
  await step('输入第一个节点的名称',async()=>{
    await page.getByLabel('名称',{exact:true}).fill(start);
  });
  await step('创建首个节点和图层',async()=>{
    await button('创建节点').click();
    await canvas.waitFor();
    await label(start).waitFor();
  });
  await step('关闭编辑面板',async()=>{
    await button('关闭编辑面板').click();
  });
  await step('选择画布建点',async()=>{
    await button('画布建点').click();
  });
  const toolbar=button('下载副本');
  const beforeTyping=await toolbar.boundingBox();
  await step('在画布空白处点击以添加莱布尼茨',async()=>{
    const box=await canvas.boundingBox();
    await page.mouse.click(box.x+box.width*.74,box.y+box.height*.60);
    await nameField.waitFor();
  });
  await step('输入节点名称莱布尼茨',async()=>{
    await nameField.click();
    await nameField.fill(end);
  });
  const afterTyping=await toolbar.boundingBox();
  if(Math.abs(afterTyping.y-beforeTyping.y)>1)issues.push('输入节点名称导致整个顶栏跳动');
  await step('点击创建并查看莱布尼茨节点',async()=>{
    await button('创建',page.getByRole('form',{name:'新建节点'})).click();
    await label(end).waitFor();
  });
  await step('选择连线',async()=>{
    await button('连线').click();
    await page.getByText('起点：'+end,{exact:true}).waitFor();
    await button('取消起点（继续连线）').click();
    await page.getByText('请选择起点。',{exact:true}).waitFor();
    // Check the actual rendered targets, independently of label collision
    // avoidance. A warmed empty canvas must not keep its placeholder camera.
    const points=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes
      .filter(n=>n.kind==='record'&&n.frame.visible&&n.screen.inFront)
      .map(n=>({x:n.screen.x,y:n.screen.y})));
    assert.equal(points.length,2);
    const [a,b]=points;
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>=32,'首批节点在初始视野中应能分开点选');
  });
  // Text may sit beside the point, not above it. Click its visible marker.
  async function point(name){
    await settle(page);
    const title=page.locator('.spatial-label:visible').filter({hasText:name}).first();
    await title.waitFor();
    return title.evaluate(el=>{
      const p=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===el.dataset.renderId&&n.frame.visible&&n.screen.inFront);
      const box=document.querySelector('main .spatial-canvas-host canvas').getBoundingClientRect();
      if(!p)throw Error('画布中找不到可见的节点 '+el.textContent);
      return {x:box.x+p.screen.x,y:box.y+p.screen.y};
    });
  }
  await step('点选牛顿作为起点',async()=>{
    const {x,y}=await point(start);
    await page.mouse.click(x,y);
    await page.getByText('起点：'+start,{exact:true}).waitFor();
  });
  await step('点选莱布尼茨作为终点',async()=>{
    const {x,y}=await point(end);
    await page.mouse.click(x,y);
    const dialog=page.getByRole('dialog',{name:'命名连线'});
    await dialog.waitFor();await button('暂不命名',dialog).click();
    await dialog.waitFor({state:'hidden'});
    await page.getByText('请选择起点。',{exact:true}).waitFor();
  });
  await step('退出连线',async()=>button('退出连线').click());
  await step('选择移动工具',async()=>button('移动').click());
  const original=await point(start);
  const delta={x:width===1024?28:48,y:84};
  await step('拖动牛顿节点',async()=>{
    await page.mouse.move(original.x,original.y);
    await page.mouse.down();
    await page.mouse.move(original.x+delta.x,original.y+delta.y,{steps:18});
    await page.mouse.up();
    await button('移动并转为手动排布').waitFor();
  });
  await step('确认移动并转为手动排布',async()=>{
    await button('移动并转为手动排布').click();
    await page.getByText(/已移动/).first().waitFor();
  });
  const moved=await point(start);
  if(Math.hypot(moved.x-original.x,moved.y-original.y)<10)issues.push('确认移动后节点仍停在原位');
  await step('撤销移动并查看节点复位',async()=>{
    await button('撤销').click();
    await page.getByText('已撤销',{exact:true}).first().waitFor();
  });
  await step('切回选择工具',async()=>button('选择').click());
  const undone=await point(start);
  if(Math.hypot(undone.x-original.x,undone.y-original.y)>5)issues.push('撤销后节点没有回到原位');
  const details=page.getByRole('region',{name:'关系详情'});
  const choice=page.getByText('选择关系线',{exact:true});
  await step('点击连线中点',async()=>{
    const a=await point(start),b=await point(end);
    await page.mouse.click((a.x+b.x)/2,(a.y+b.y)/2);
    await details.or(choice).first().waitFor();
  });
  if(await choice.isVisible())await step('出现意外的分支选择，点选起点继续',async()=>{
    issues.push('单条二元关系中点要求额外选择分支');
    await page.getByRole('button',{name:/待分类关系.*起点/}).click();
    await details.waitFor();
  });
  await step('下载项目副本',async()=>{
    const download=page.waitForEvent('download');
    await button('下载副本').click();
    const file=await download;
    assert.match(file.suggestedFilename(),/\.mlproj$/);
    await file.saveAs(join(dir,'新建项目.mlproj'));
  });
  await step('核对输入、连线和移动的结果',async()=>assert.deepEqual(issues,[]));
}
