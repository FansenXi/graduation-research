// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs immediateburst <new-directory> 1440
import assert from 'node:assert/strict';
import {names} from '../authoring/plan.mjs';
import {queuedNodes} from '../authoring/queued-nodes.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {commits,release,create,pending,waitForCount,inspect,finish}=await queuedNodes(ctx);
  try{
    await step('暂扣首次提交，在画布上连续创建三个节点',async()=>{
      await Promise.all([page.waitForRequest('**/commit-canvas-node'),create(0)]);
      await create(1);
      await create(2);
      assert.equal(commits.length,1,'前一笔未确认，后续节点不能沿用同一修订并行写入');
      assert.equal(await pending.count(),3);
      for(const name of names.slice(0,3))assert.ok(await pending.filter({hasText:name}).isVisible());
    });
    let complete;
    await step('放行提交，下载核对三个节点和实际落点',async()=>{
      release('accept');await waitForCount(3);
      assert.equal(commits.length,3);
      assert.equal(new Set(commits.map(c=>c.id)).size,3);
      assert.deepEqual(commits.map(c=>c.revision),[0,1,2].map(i=>commits[0].revision+i));
      await page.keyboard.press('Escape');
      complete=await inspect(3,'提交后');
    });
    const versions=[];
    for(let n=2;n>=0;n--)await step('撤销 '+names[n]+'，核对其余记录和显示',async()=>{
      await button('撤销').click();
      versions[n]=await inspect(n,'撤销后余'+n);
    });
    for(let n=1;n<=3;n++)await step('重做 '+names[n-1]+'，核对原有 ID、落点和关系',async()=>{
      await button('重做').click();
      assert.deepEqual(await inspect(n,'重做后余'+n),n===3?complete:versions[n]);
    });
  }finally{await finish();}
}
