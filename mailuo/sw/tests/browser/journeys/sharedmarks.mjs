import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openDiagram,assertHint} from './readingdensity.mjs';
import {inspectPairs,verifyPng} from './linkpairs.mjs';

export async function run(ctx){
  const {page,step,button,dir}=ctx;
  // Narrow top corners, the central title and other leaf rows have very
  // different free space. Force the same fourteen links through each one.
  for(const source of [2,6,26,0,10]){
    const w=await openDiagram(ctx,'editorial',source);
    const shared=w.records[source].fields.name;
    await step(shared+' · 核对 33 个标题和 14 组编号，并检查 PNG',async()=>{
      const frame=await inspectPairs(page,w);
      const nodeId=JSON.stringify(['node-display',w.views[0].id,'editorial:node:'+source]);
      assert.equal(frame.keys.filter(k=>k.node===nodeId).length,14);
      const [download]=await Promise.all([page.waitForEvent('download'),chooseCommand(button,'视图','导出图片')]);
      const file=join(dir,'shared-'+source+'.png');
      await download.saveAs(file);
      await verifyPng(page,await readFile(file),frame.keys);
    });
    await step(shared+' · 同一对参与者的两个名称仍能分别追踪',async()=>{
      for(const name of ['移交底图','补送清样']){
        const caption=page.locator('[data-relation-caption]').filter({hasText:name});
        await caption.hover();
        await assertHint(page,'[data-relation-endpoints]',[shared,'文保校样']);
        assert.equal(await page.locator('[data-relation-trace]').getAttribute('data-relation-trace'),
          await caption.getAttribute('data-relation-caption'));
      }
      await page.mouse.move(5,95);
      await page.locator('[data-relation-endpoints]').waitFor({state:'hidden'});
    });
    if(source!==10)await step('回到首页选择另一个共用主题',async()=>{
      await page.getByText('脉络首页',{exact:true}).click();
      if(await button('返回首页').isVisible())await button('返回首页').click();
      await button('打开项目').waitFor();
    });
  }
}
