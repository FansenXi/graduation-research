import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';

export async function run({page,openProject,step,button}){
  await openProject('newton',{read:true});
  const title='轨道法与彗星预言',left='用引力解释天体运动',right='预言彗星再次回归';
  const caption=page.locator('button[data-relation-caption]:visible').filter({hasText:title});
  const area=page.locator('[data-authored-edge-labels]');
  const traces=page.locator('[data-relation-trace]');
  let number,ends,id;
  await step('从首页打开三项发现，辨认题名旁和连线上的同号数字',async()=>{
    await caption.waitFor();await settle(page);
    number=await caption.locator('[data-link-mark]').getAttribute('data-link-mark');
    assert.ok(number);id=await caption.getAttribute('data-relation-caption');
    ends=area.locator('[data-link-end][data-link-mark="'+number+'"]');
    assert.equal(await ends.count(),2);
    assert.equal(await caption.getAttribute('title'),'查看关系 · '+title);
    assert.deepEqual(await ends.evaluateAll(nodes=>nodes.map(n=>n.title)),Array(2).fill('#'+number+' · '+title));
    assert.equal(await ends.evaluateAll(nodes=>nodes.filter(n=>n.tabIndex>=0).length),0);
  });
  for(const i of [0,1]){
    await step('悬停第'+(i+1)+'个端点编号，同时指向另一端、关系线及其名称',async()=>{
      await ends.nth(i).hover({timeout:4500});
      await traces.waitFor({timeout:3500});
      assert.equal(await traces.getAttribute('data-relation-trace'),id);
      assert.equal(await caption.getAttribute('data-traced'),id);
      const traced=await page.locator('.spatial-label[data-traced] .spatial-label-text').allTextContents();
      assert.deepEqual(traced.sort(),[left,right].sort());
      assert.deepEqual(await ends.evaluateAll(nodes=>nodes.map(n=>n.dataset.traced)),[id,id]);
      assert.equal(await area.locator('[data-link-end][data-traced]').count(),2);
    });
    await page.mouse.move(5,89);await traces.waitFor({state:'detached'});
  }
  await step('点击编号读同一条关系，展开双方与原文',async()=>{
    await ends.last().click();
    const details=page.getByRole('region',{name:'关系详情'});
    await details.waitFor();
    const body=await details.innerText();
    await details.getByRole('heading',{name:title,exact:true}).waitFor();
    for(const text of [left,right,'阅读编排','牛顿的彗星轨道方法与哈雷预言','哈雷致牛顿'])assert.ok(body.includes(text),text);
  });
  await step('切到编辑连线时，端点数字让出鼠标操作',async()=>{
    await button('进入编辑').click();await button('连线').click();
    await page.getByRole('group',{name:'连线工具'}).waitFor();await settle(page);
    assert.equal(await page.locator('[data-link-end]').evaluateAll(nodes=>
      nodes.filter(n=>getComputedStyle(n).pointerEvents!=='none').length),0);
  });
}
