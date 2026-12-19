import assert from 'node:assert/strict';
import {openDiagram} from './readingdensity.mjs';
import {inspectPairs} from './linkpairs.mjs';
import {settle} from '../authoring/files.mjs';

// Fourteen differently named relations share one endpoint, including two
// relations with the same pair of endpoints. Move different shared nodes and
// check that each caption and both endpoints retain the same number.
export async function run(ctx){
  const {page,step,button}=ctx;
  const scenarios=[{source:2,dx:35,dy:20},{source:6,dx:35,dy:20},{source:26,dx:35,dy:20},{source:2,dx:-180,dy:260}];
  for(const [index,{source,dx,dy}] of scenarios.entries()){
    const w=await openDiagram(ctx,'editorial',source);
    const name=w.records[source].fields.name;
    const renderId=JSON.stringify(['node-display',w.views[0].id,`editorial:node:${source}`]);
    const canvas=page.locator('.spatial-canvas-host canvas').first();
    const point=async()=>{
      const box=await canvas.boundingBox();
      const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id),renderId);
      assert.ok(box&&node?.frame?.visible&&node.screen.inFront);
      return {x:box.x+node.screen.x,y:box.y+node.screen.y};
    };
    const mapping=frame=>new Map(frame.captions.map(caption=>[caption.id,caption.number]));
    let before;
    await step(`${name} · 检查移动前的 14 组编号`,async()=>{
      before=mapping(await inspectPairs(page,w));
      await button('移动').click();
    });
    await step(`${name} · 拖动并检查 14 组编号`,async()=>{
      const start=await point();
      await page.mouse.move(start.x,start.y);await page.mouse.down();
      await page.mouse.move(start.x+dx,start.y+dy,{steps:12});await page.mouse.up();
      const dialog=page.getByRole('dialog',{name:'切换为手动排布'});
      await dialog.waitFor({timeout:30000});await button('移动并转为手动排布',dialog).click();
      await page.getByRole('status').filter({hasText:'已移动'}).first().waitFor({timeout:30000});
      await page.mouse.move(5,95);await settle(page);
      const end=await point();assert.ok(Math.hypot(end.x-start.x,end.y-start.y)>10,'共用节点应发生位移');
      assert.deepEqual(mapping(await inspectPairs(page,w)),before);
    });
    if(index<scenarios.length-1)await step('回到首页选择另一个共用节点',async()=>{
      await page.getByText('脉络首页',{exact:true}).click();
      if(await button('返回首页').isVisible())await button('返回首页').click();
      await button('打开项目').waitFor();
    });
  }
}
