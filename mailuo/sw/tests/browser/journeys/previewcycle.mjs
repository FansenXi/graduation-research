// Exercise real authored view changes after both sets of materials have been
// drawn. No hidden draws to compile programs and no simulated page navigation.
import assert from 'node:assert/strict';
import {observeSceneResources} from './scene-resources.mjs';

export async function run(ctx){
  const {button,step,openProject}=ctx;
  const {snapshot,verify}=await observeSceneResources(ctx);
  await openProject('newton');
  const edit=await snapshot('编辑');
  let preview;
  for(let i=0;i<3;i++){
    await step('第'+(i+1)+'次预览，核对图层和记录',async()=>{
      await button('预览').click();await button('返回编辑').waitFor();
      await button('俯视').waitFor();
      const next=await snapshot('预览');
      if(preview)assert.deepEqual(next.records,preview.records);
      else preview=next;
    });
    await step('第'+(i+1)+'次返回编辑，核对原有工作范围',async()=>{
      await button('返回编辑').click();await button('预览').waitFor();
      const next=await snapshot('返回编辑');
      assert.deepEqual(next.records,edit.records);
    });
  }
  verify();
}
