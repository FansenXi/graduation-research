// A new author presses Tab on the diagram while the record form is open.
// Copy before the destination exists, then create it using the same canvas.
import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button}=ctx,{heading,center,count}=readingMap(ctx);
  const root='周末观星',from='山顶观星',to='雨天去天文馆',child='集合地点';
  const input=page.getByLabel('主题名称',{exact:true});
  async function enter(name){
    await input.fill(name);await input.press('Enter');await input.waitFor({state:'hidden'});
    await heading(name).waitFor();await settle(page);
  }
  async function paste(name){
    const action=button('粘贴副本');
    assert.ok((await action.innerText()).includes('到「'+name+'」下'));
    await page.keyboard.press('Control+v');
    await heading(from).waitFor();await settle(page);
  }
  await step('用回车创建首个节点，保留记录面板',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});await field.fill(root);
    await field.press('Enter');await count(1);await settle(page);
    await button('关闭编辑面板').waitFor();
  });
  await step('直接点击画布主主题，按 Tab 创建子主题',async()=>{
    await page.mouse.click(...await center(root));
    await page.keyboard.press('Tab');
    await page.getByRole('dialog',{name:'添加子主题'}).waitFor({timeout:3500});
    await enter(from);
  });
  await step('复制后再按 Enter 新建同级粘贴目标',async()=>{
    await page.keyboard.press('Control+c');await button('粘贴副本').waitFor();
    await page.keyboard.press('Enter');await enter(to);
    await button('粘贴副本').waitFor({timeout:3500});
  });
  await step('粘贴到新建目标下，选中副本',()=>paste(to));
  await step('复制副本后选择主主题，按 Tab 创建另一个目标并粘贴',async()=>{
    await button('复制副本').click();
    await button('适配视图').click();await settle(page);
    await page.mouse.click(...await center(root));await heading(root).waitFor();
    await page.keyboard.press('Tab');await enter(child);await paste(child);
  });
  await step('下载后核对三份独立的山顶观星及各自上级',async()=>{
    await button('适配视图').click();await settle(page);
    const w=await download(ctx,'观星安排'),nodes=config(w).nodeDisplays;
    const title=n=>w.records.find(r=>r.id===n.entityId).fields.name;
    assert.equal(w.relations.length,0);assert.equal(nodes.length,6);
    const copied=nodes.filter(n=>title(n)===from);
    assert.equal(new Set(copied.map(n=>n.entityId)).size,3);
    assert.deepEqual(copied.map(n=>title(nodes.find(t=>t.id===n.mailuoParentDisplayId))).sort(),[root,to,child].sort());
    await button('关闭项目文件').click();
  });
  await step('撤销只移除最后一份副本，旧修订的剪贴板失效',async()=>{
    await button('撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();await settle(page);
    assert.equal(await button('粘贴副本').count(),0);
    const w=await download(ctx,'撤销后');
    assert.equal(config(w).nodeDisplays.length,5);
  });
}
