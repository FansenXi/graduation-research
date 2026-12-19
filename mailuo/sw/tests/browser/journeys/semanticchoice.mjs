import assert from 'node:assert/strict';
import {join} from 'node:path';
import {openDiagram} from './readingdensity.mjs';

// These ordinary relationships use different types. The last two share both
// endpoints, so selecting an existing connection must not choose a type for
// the additional semantic assertion.
export async function run(ctx){
  const {page,button,step,dir}=ctx;
  await openDiagram(ctx,'editorial',2);
  for(const name of ['核对里程','移交底图','补送清样']){
    await step(`为「${name}」再加一种关系，检查尚未选择类型`,async()=>{
      await page.locator('[data-relation-caption]').filter({hasText:name}).click();
      const panel=page.getByRole('region',{name:'关系详情'});await panel.waitFor();
      await button('再加一种关系',panel).click();
      const dialog=page.getByRole('dialog',{name:'再加一种关系'});await dialog.waitFor();
      const type=dialog.getByLabel('语义类型');
      assert.equal(await type.inputValue(),'');
      assert.equal(await type.locator('option:checked').innerText(),'选择已有名称');
      assert.ok(await button('确认添加',dialog).isDisabled());
      assert.equal(await dialog.getByLabel('类型名称').count(),0);
      await page.screenshot({path:join(dir,`${name}-选择类型.png`)});
      await button('取消',dialog).click();await dialog.waitFor({state:'hidden'});
      await button('关闭关系详情').click();
    });
  }
}
