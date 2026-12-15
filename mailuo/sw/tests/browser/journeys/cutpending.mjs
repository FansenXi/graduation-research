import assert from 'node:assert/strict';
import {holdEdit} from './holdedit.mjs';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button}=ctx,{center,count,heading}=readingMap(ctx);
  const name='水质监测',cut=button('剪切此显示'),paste=button('粘贴已剪切节点');
  const panel=page.getByRole('complementary',{name:'剪切并粘贴节点'});
  const preview=button('预览粘贴',panel),confirm=button('确认粘贴',panel);
  const shortcut=()=>page.keyboard.press('Control+x');
  const save=async label=>{const w=await download(ctx,label);await button('关闭项目文件').click();return w;};
  let before;
  await step('新建项目和一个观测主题，复制后保留画布焦点',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});
    await field.fill(name);await field.press('Enter');await count(1);
    await button('关闭编辑面板').click();
    before=await save('剪切前');
    await settle(page);await page.mouse.click(...await center(name));await heading(name).waitFor();
    await page.keyboard.press('Control+c');await button('粘贴副本').waitFor();
  });
  const fail='未写入剪切标记';
  const rejected=await holdEdit(ctx,{stepName:'暂扣快捷键剪切并重复按键，复制和粘贴在请求期间互斥',
    endpoint:'mark-cut',control:cut,action:shortcut,fail,repeat:async()=>{
      await shortcut();await page.keyboard.press('Control+c');
      assert.ok(await button('复制副本').isDisabled());
      assert.ok(await button('粘贴副本').isDisabled());
      assert.equal(await paste.count(),0);
    }});
  await step('服务拒绝标记后，原剪贴板仍然可用',async()=>{
    await page.getByRole('status').filter({hasText:fail}).waitFor();
    assert.ok(await button('粘贴副本').isEnabled());
    assert.ok(await cut.isEnabled());
  });
  const marked=await holdEdit(ctx,{stepName:'从原操作按钮重试，重复按回车仍只有一个请求',
    endpoint:'mark-cut',control:cut,action:()=>cut.click(),repeat:()=>page.keyboard.press('Enter')});
  assert.deepEqual(rejected,marked);
  await step('确认标记后输入水平位移，检查剪切前没有额外编辑',async()=>{
    await paste.waitFor();assert.equal(await button('粘贴副本').count(),0);
    await paste.click();await panel.getByLabel('水平位移').fill('25');
  });
  const plan=await holdEdit(ctx,{stepName:'预览期间锁定落点与图层',endpoint:'preview-cut',control:preview,
    action:()=>preview.click(),repeat:async()=>{
      assert.ok(await panel.getByLabel('水平位移').isDisabled());
      assert.ok(await panel.getByLabel('目标图层').isDisabled());await page.keyboard.press('Enter');
    }});
  assert.equal(plan.expectedRevision,marked.expectedRevision);
  const commit=await holdEdit(ctx,{stepName:'确认粘贴并重复提交，等待服务核对落点',endpoint:'commit-cut',control:confirm,
    action:async()=>{
      await confirm.click();
      const manual=button('移动并转为手动排布');
      if(await manual.isVisible())await manual.click();
    },repeat:()=>page.keyboard.press('Enter')});
  assert.equal(plan.requestId,commit.requestId);
  await step('下载、撤销、重做后分别核对节点与原始记录',async()=>{
    await panel.waitFor({state:'hidden'});
    assert.equal(await paste.count(),0);
    const after=await save('剪切后');
    const node=w=>config(w).nodeDisplays[0];
    assert.deepEqual(after.records,before.records);
    assert.equal(node(after).id,node(before).id);
    assert.equal(node(after).position.x,plan.targets[0].x);
    assert.equal(node(after).position.y,plan.targets[0].y);
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    assert.deepEqual(await save('撤销'),before);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();
    assert.deepEqual(await save('重做'),after);
  });
}
