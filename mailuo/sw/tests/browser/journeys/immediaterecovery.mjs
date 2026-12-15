// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs immediaterecovery <new-directory> 1440
import assert from 'node:assert/strict';
import {names} from '../authoring/plan.mjs';
import {queuedNodes} from '../authoring/queued-nodes.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {commits,release,create,input,submit,pending,waitForCount,inspect,finish}=await queuedNodes(ctx);
  try{
    await step('暂扣提交，核对当前名称已显示在画布中',async()=>{
      await Promise.all([page.waitForRequest('**/commit-canvas-node'),create(0)]);
      assert.equal(commits.length,1);
    });
    await step('在写入之前返回拒绝，核对输入恢复且没有重复显示',async()=>{
      release('refuse');
      await page.getByText(/本次操作已拒绝/).first().waitFor();
      await input.waitFor();
      assert.equal(await input.inputValue(),names[0]);
      assert.ok(await input.isEditable());
      assert.ok(await submit.isEnabled());
      assert.equal(await pending.count(),0);
      assert.equal(await page.locator('.spatial-label[data-visible="true"]').filter({hasText:names[0]}).count(),0);
      assert.equal(commits.length,1);
    });
    await step('直接重试，核对只创建一次且仍在原落点',async()=>{
      await submit.click();await input.waitFor({state:'hidden'});await waitForCount(1);
      assert.equal(commits.length,2);
      assert.equal(commits[1].revision,commits[0].revision);
      await page.keyboard.press('Escape');
      await inspect(1,'重试后');
    });
    await step('撤销一次即回到空图层',async()=>{
      await button('撤销').click();
      await inspect(0,'撤销后');
    });
  }finally{await finish();}
}
