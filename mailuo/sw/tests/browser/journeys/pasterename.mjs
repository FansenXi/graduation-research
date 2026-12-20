import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {step,page,button}=ctx,{heading,center,count}=readingMap(ctx);
  const root='候鸟',branch='回到湿地',other='第二种开场',child='收到来信',leaf='打点行李';
  const field=page.getByLabel('主题名称',{exact:true});
  async function add(key,title){
    await page.keyboard.press(key);await field.fill(title);await field.press('Enter');
    await field.waitFor({state:'hidden'});await heading(title).waitFor();await settle(page);
  }
  async function select(name){
    await button('适配视图').click();await settle(page);
    await page.mouse.click(...await center(name));await heading(name).waitFor();
  }
  const focus=()=>page.evaluate(()=>{
    const el=document.activeElement;
    return el.labels?.[0]?.innerText.trim()||el.getAttribute('aria-label')||el.tagName;
  });
  await step('建一条包含两个子主题的分支',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const name=page.getByLabel('名称',{exact:true});
    await name.fill(root);await name.press('Enter');await count(1);await settle(page);
    await page.mouse.click(...await center(root));
    await add('Tab',branch);await add('Tab',child);await add('Enter',leaf);await select(branch);
    assert.match(await button('复制副本').innerText(),/3/);
  });
  let afterPaste,afterF2;
  await step('点右栏复制，选根节点，再点粘贴副本',async()=>{
    await button('复制副本').click();await select(root);
    await button('粘贴副本').click();await heading(branch).waitFor();await settle(page);
    afterPaste=await focus();console.log({afterPaste});
  });
  await step('按 F2 重命名当前选中的副本',async()=>{
    await page.keyboard.press('F2');await page.waitForTimeout(140);
    afterF2=await focus();console.log({afterF2});
  });
  await step('全选改名，回车确认，只改分支名称，不能再次粘贴',async()=>{
    await page.keyboard.press('Control+a');await page.keyboard.insertText(other);await page.keyboard.press('Enter');
    await settle(page);
    assert.equal(afterPaste,'CANVAS');assert.equal(afterF2,'节点名称');
    await heading(other).waitFor();await button('适配视图').click();await settle(page);await count(7);
  });
  await step('下载文件核对两个分支独立、各有两项子主题',async()=>{
    const w=await download(ctx,'改名后'),nodes=config(w).nodeDisplays;
    const label=n=>w.records.find(r=>r.id===n.entityId).fields.name;
    assert.equal(nodes.length,7);assert.equal(new Set(nodes.map(n=>n.entityId)).size,7);
    for(const name of [branch,other]){
      const parent=nodes.find(n=>label(n)===name);
      assert.deepEqual(nodes.filter(n=>n.mailuoParentDisplayId===parent.id).map(label).sort(),[leaf,child].sort());
    }
    await button('关闭项目文件').click();
  });
  await step('点复制引用，用键盘粘贴后直接按 F2，取消后焦点回到画布',async()=>{
    await select(other);await button('复制引用').click();
    assert.equal(await focus(),'CANVAS');
    await page.keyboard.press('Control+v');await page.getByRole('status').filter({hasText:'已粘贴引用'}).waitFor();
    await settle(page);await page.keyboard.press('F2');
    await page.getByRole('dialog',{name:'重命名节点'}).waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>document.activeElement?.tagName==='CANVAS');
    await button('适配视图').click();await settle(page);await count(10);
  });
}
