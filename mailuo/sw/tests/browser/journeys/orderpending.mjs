import assert from 'node:assert/strict';
import {holdEdit} from './holdedit.mjs';
import {download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const more=button('「人物」的更多操作'),other=button('「通信」的更多操作');
  const order=()=>page.locator('.authoring-layer-list__select').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
  const initial=['选择「通信」','选择「人物」'];
  const action=async()=>{
    await more.click();
    await page.getByRole('menuitem',{name:'上移',exact:true}).click();
  };
  const repeat=async()=>{
    assert.ok(await more.evaluate(el=>el===document.activeElement));
    assert.ok(await other.isDisabled());
    await page.keyboard.press('Enter');await page.keyboard.press('Space');
    assert.equal(await page.getByRole('menu').count(),0);
    assert.deepEqual(await order(),initial);
  };
  const save=async label=>{const w=await download(ctx,label);await button('关闭项目文件').click();return w;};
  await openProject('demo');
  let before;
  await step('核对两层原始顺序并下载副本',async()=>{
    assert.deepEqual(await order(),initial);before=await save('排序前');
  });
  const fail='尚未调整图层';
  const attempt=await holdEdit(ctx,{stepName:'暂扣人物层上移，按钮留在原层且继续保有焦点',control:more,action,repeat,endpoint:'commit',fail});
  await step('拒绝后原顺序不变，两个菜单均可重新打开',async()=>{
    await page.getByText(fail,{exact:false}).first().waitFor();
    assert.deepEqual(await order(),initial);
    assert.ok(await other.isEnabled()&&await more.isEnabled());
  });
  const success=await holdEdit(ctx,{stepName:'再次上移，等待确认时不能重复提交',control:more,action,repeat,endpoint:'commit'});
  assert.equal(attempt.expectedRevision,success.expectedRevision);
  assert.notEqual(attempt.requestId,success.requestId);
  await step('下载核对新顺序，撤销恢复两层原始内容',async()=>{
    await page.getByRole('status').filter({hasText:'已调整「人物」的顺序'}).waitFor();
    assert.deepEqual(await order(),initial.slice().reverse());
    const expected=structuredClone(before);
    expected.views[0].authoredDisplay.layers.reverse();
    assert.deepEqual(await save('排序后'),expected);
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual(await save('撤销排序'),before);
  });
}
