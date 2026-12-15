// Toggle between two angles of the same reading view. The foreground records
// and lower deck previews must remain stable without accumulating GL objects.
import assert from 'node:assert/strict';
import {observeSceneResources} from './scene-resources.mjs';

export async function run(ctx){
  const {page,button,step,openProject}=ctx;
  const {snapshot,verify}=await observeSceneResources(ctx);
  await openProject('newton',{read:true});
  const base=await snapshot('逐层展开');
  assert.equal(base.records.length,52);
  let overhead;
  for(let i=0;i<3;i++){
    await step('第'+(i+1)+'次从上方查看各层',async()=>{
      await button('俯视').click();
      await page.getByRole('button',{name:'俯视',pressed:true,exact:true}).waitFor();
      const next=await snapshot('俯视');
      assert.equal(next.records.length,3);
      if(overhead)assert.deepEqual(next.records,overhead.records);
      else overhead=next;
    });
    await step('第'+(i+1)+'次回到逐层展开',async()=>{
      await button('逐层展开').click();
      await page.getByRole('button',{name:'逐层展开',pressed:true,exact:true}).waitFor();
      const next=await snapshot('逐层展开');
      assert.deepEqual(next.records,base.records);
    });
  }
  verify();
}
