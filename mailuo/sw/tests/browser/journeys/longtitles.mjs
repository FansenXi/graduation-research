import assert from 'node:assert/strict';
import {openDiagram,assertHint,titles} from './readingdensity.mjs';

export async function run(ctx){
  const {page,step}=ctx;
  const w=await openDiagram(ctx,'stress');
  const labels=await titles(page);
  const expected=w.records.filter(r=>r.fields.name.includes('（校稿第'));
  assert.equal(expected.length,11);
  for(const record of expected){
    const name=record.fields.name,entry=labels.find(l=>l.title===name);
    await step('悬停并核对全文 · '+name.slice(0,10),async()=>{
      assert.ok(entry&&!entry.complete,'应为可见的省略标题');
      await page.mouse.move(entry.x+entry.width*.62,entry.y+entry.height/2);
      await assertHint(page,'[data-full-title]',[name]);
      assert.deepEqual((await titles(page)).find(n=>n.id===entry.id),entry);
    });
    await page.mouse.move(6,95);
    await page.locator('[data-full-title]').waitFor({state:'hidden'});
  }
  await step('移开后标题及编号回到初始状态',async()=>{
    assert.deepEqual(await titles(page),labels);
    assert.equal(await page.locator('[data-relation-key]:visible').count(),9);
  });
}
