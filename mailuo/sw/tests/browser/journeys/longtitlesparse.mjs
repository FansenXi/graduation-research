import assert from 'node:assert/strict';
import {titles} from './readingdensity.mjs';
import {settle} from '../authoring/files.mjs';

// Create a small tree through the same editor gestures an author uses.
// The longer leaves start near the right edge; no project coordinates are fixed.
export async function run({page,step,button,width}){
  const root='项目观察与写作计划',parent='内容与读者';
  const leaves=['核心议题：夜间工作如何影响城市生活','目标读者：关注公共议题的普通读者','内容形式：人物访谈和现场记录相互补充'];
  const canvas=page.locator('.spatial-canvas-host canvas').first();
  const heading=name=>page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name,exact:true});
  const add=async(key,name)=>{
    await page.keyboard.press(key);
    const field=page.getByLabel('主题名称',{exact:true});await field.waitFor();
    await field.fill(name);await field.press('Enter');await field.waitFor({state:'hidden'});
    await heading(name).waitFor();await settle(page);
  };
  await step('从首页创建主主题',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});await input.fill(root);await input.press('Enter');
    await canvas.waitFor();if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();
    await settle(page);const box=await canvas.boundingBox();
    const point=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.find(n=>n.kind==='record'&&n.frame?.visible).screen);
    await page.mouse.click(box.x+point.x,box.y+point.y);
  });
  await step('创建三个同级长标题',async()=>{
    await add('Tab',parent);await add('Tab',leaves[0]);await add('Enter',leaves[1]);await add('Enter',leaves[2]);
    await page.mouse.move(5,95);await settle(page);
  });
  if(width===1024)await step('在小窗口由用户适配视图',async()=>{await button('适配视图').click();await settle(page);});
  const camera=()=>page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
  const baseline=await titles(page),cameraBefore=await camera();
  await step('完整显示并为长标题留出空间',async()=>{
    assert.equal(baseline.length,5);
    for(const name of leaves){
      const title=baseline.find(item=>item.title===name);
      assert.ok(title?.complete,`${name} 必须完整`);
      if(width===1440)assert.ok(title.lines<=2,`${name} 应使用至多两行`);
    }
    const hits=(a,b)=>a.x<b.x+b.width-1&&a.x+a.width-1>b.x&&a.y<b.y+b.height-1&&a.y+a.height-1>b.y;
    for(const [index,a] of baseline.entries())for(const b of baseline.slice(index+1))assert.ok(!hits(a,b),`${a.title} 与 ${b.title} 重叠`);
    const bounds=await canvas.boundingBox();const nodes=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes);
    for(const title of baseline)for(const node of nodes){
      if(!node.frame?.visible||!node.screen?.inFront)continue;
      const body={x:bounds.x+node.screen.x-15,y:bounds.y+node.screen.y-15,width:30,height:30};
      assert.ok(!hits(title,body),`${title.title} 遮挡主题标记`);
    }
  });
  for(const name of leaves)await step('单击保留标题与相机 · '+name,async()=>{
    const before=(await titles(page)).find(item=>item.title===name);assert.ok(before?.complete);
    await page.mouse.move(before.x+before.width/2,before.y+before.height/2);await settle(page);
    assert.deepEqual((await titles(page)).find(item=>item.id===before.id),before);
    await page.mouse.click(before.x+before.width/2,before.y+before.height/2);
    await heading(name).waitFor();await page.mouse.move(5,95);await settle(page);
    assert.deepEqual((await titles(page)).find(item=>item.id===before.id),before);
    assert.deepEqual(await camera(),cameraBefore);
    assert.deepEqual(await titles(page),baseline);
  });
  await step('让浏览器确认速度较慢的双击，仍然居中到目标主题',async()=>{
    const id=baseline.find(item=>item.title===leaves[0]).id;
    const marker=()=>page.evaluate(key=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===key).screen,id);
    const point=await marker(),box=await canvas.boundingBox();
    await page.mouse.dblclick(box.x+point.x,box.y+point.y,{delay:185});
    await heading(leaves[0]).waitFor();
    await page.waitForFunction(before=>window.__spatialDebug.snapshot().camera.target.some((v,i)=>Math.abs(v-before[i])>.01),cameraBefore);
    await settle(page);
    const after=await marker();
    // Centre within the usable viewport, excluding the space reserved for controls.
    const bounds=await page.evaluate(()=>window.__spatialDebug.snapshot().viewOffset);
    const error=Math.hypot(after.x-bounds.x-bounds.width/2,after.y-bounds.y-bounds.height/2);
    assert.ok(error<1,JSON.stringify({after,bounds,error}));
  });
}
