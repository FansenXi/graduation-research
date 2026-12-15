// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs immediatemixed <new-directory> 1440
// Single-node recovery covers retry. Here the author cancels the rejected head
// while another submission is queued and a third name has not been submitted.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {config,download,load,measure} from '../authoring/files.mjs';
import {names,workshop} from '../authoring/plan.mjs';
import {pendingSelector,setup} from '../authoring/queued-nodes.mjs';

export async function run(ctx){
  const {page,step,button}=ctx;
  const {place,input,submit,source,copy,bytes}=await setup(ctx);
  const original=await load(copy);
  const pending=page.locator(pendingSelector);
  const count=n=>page.getByText(n+' 个可见节点',{exact:true}).first();
  const points=[],commits=[];
  const pattern='**/commit-canvas-node';
  let refuse;
  const gate=new Promise(resolve=>{refuse=resolve;});
  await page.route(pattern,async route=>{
    const request=route.request().postDataJSON();
    commits.push(request.expectedRevision);
    if(commits.length!==1)return route.continue();
    await gate;
    await route.fulfill({status:409,json:{error:'首个节点未写入，请重试'}});
  });
  async function draft(name){
    await input.waitFor();
    assert.equal(await input.inputValue(),name);
    assert.ok(await input.isEditable());
    assert.ok(await submit.isEnabled());
    const form=await page.getByRole('form',{name:'新建节点'}).boundingBox();
    const canvas=await page.locator('.spatial-canvas-host canvas:visible').first().boundingBox();
    assert.ok(form.x>=canvas.x&&form.x+form.width<=canvas.x+canvas.width,'命名框被两侧面板裁切');
    assert.ok(form.y>=canvas.y&&form.y+form.height<=canvas.y+canvas.height,'名称和错误提示应完整可见');
  }
  try{
    await step('暂扣第一笔写入，提交第二个节点，第三个只填名称',async()=>{
      points[0]=await place(0,names[0]);
      await Promise.all([page.waitForRequest(pattern),submit.click()]);
      await pending.filter({hasText:names[0]}).waitFor();
      points[1]=await place(1,names[1]);
      await submit.click();
      await pending.filter({hasText:names[1]}).waitFor();
      points[2]=await place(2,names[2]);
      await draft(names[2]);
      assert.equal(await pending.count(),2);
      assert.equal(commits.length,1);
    });
    await step('首笔被拒绝，原名称可编辑，第二个节点保留在画布上',async()=>{
      refuse();
      await page.getByText(/首个节点未写入/).first().waitFor();
      await draft(names[0]);
      assert.equal(await pending.count(),1);
      assert.ok(await pending.filter({hasText:names[1]}).isVisible());
      assert.equal(commits.length,1);
    });
    await step('取消第一笔，确认第二笔写入，第三个名称仍可继续编辑',async()=>{
      await button('取消',page.getByRole('form',{name:'新建节点'})).click();
      await count(1).waitFor();
      await pending.first().waitFor({state:'detached'});
      await page.locator('.spatial-label[data-visible="true"]').filter({hasText:names[1]}).waitFor();
      await draft(names[2]);
      assert.deepEqual(commits,[commits[0],commits[0]]);
    });
    await step('不重新输入，直接创建第三个节点',async()=>{
      await submit.click();
      await input.waitFor({state:'hidden'});
      await count(2).waitFor();
      await pending.first().waitFor({state:'detached'});
      assert.deepEqual(commits,[commits[0],commits[0],commits[0]+1]);
    });
    await step('下载副本，核对只新增第二、第三个节点且落点正确',async()=>{
      await page.keyboard.press('Escape');
      const saved=await download(ctx,'取消首笔后');
      if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
      const geometry=await measure(ctx,saved,workshop,'取消首笔后');
      const originals=new Set(original.records.map(r=>r.id));
      assert.deepEqual(saved.records.filter(r=>originals.has(r.id)),original.records);
      assert.deepEqual(saved.relations,original.relations);
      const added=saved.records.filter(r=>!originals.has(r.id));
      assert.deepEqual(added.map(r=>r.fields.name).sort(),names.slice(1,3).sort());
      const displays=config(saved).nodeDisplays.filter(d=>d.layerId===geometry.layerId);
      assert.equal(displays.length,2);
      for(const i of [1,2]){
        const record=added.find(r=>r.fields.name===names[i]);
        const display=displays.find(d=>d.entityId===record.id);
        assert.ok(display?.fixed&&display.position);
        const node=geometry.nodes.find(n=>n.name===names[i]);
        assert.ok(node?.inside&&Math.hypot(node.x-points[i].x,node.y-points[i].y)<2,'落点偏移 '+names[i]);
      }
    });
  }finally{
    refuse();
    await page.unrouteAll({behavior:'wait'});
    assert.deepEqual(await readFile(copy),bytes);
    assert.deepEqual(await readFile(source),bytes);
  }
}
