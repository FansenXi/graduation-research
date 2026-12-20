import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap,viewportCount} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx;
  const {center,count,heading}=readingMap(ctx);
  const bar=page.getByRole('navigation',{name:'工作模式',exact:true});
  const menu=page.getByRole('group',{name:'编辑菜单',exact:true});
  const edit=button('编辑',bar);
  const inMenu=name=>button(name,menu);
  const selection=n=>page.getByText('已选择 '+n+' 个节点',{exact:true}).first().waitFor();
  const removal=page.getByRole('dialog',{name:'选区删除预览'});
  const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
  const open=async()=>{await edit.click();await menu.waitFor();};
  async function command(name){
    if(!await menu.isVisible())await open();
    await inMenu(name).click();await menu.waitFor({state:'hidden'});
  }
  async function save(name){
    const w=await download(ctx,name);return w;
  }
  async function pick(name){
    await button('适配视图').click();await settle(page);
    await page.mouse.click(...await center(name));await heading(name).waitFor();
  }
  const review=page.getByRole('region',{name:'删除确认'});
  const sharing=page.getByText('共享记录 · 2 处',{exact:true});
  async function reviewScope(action,appearances){
    if(action==='删除共享记录')await sharing.click();
    await button(action).click();await button('确认删除',review).waitFor();
    assert.ok((await review.innerText()).includes('这条记录及其 '+appearances+' 处显示'));
    await button('取消',review).click();await review.waitFor({state:'hidden'});
  }
  const root='出刊',parent='校样',leaf='查对引文',peer='送印';
  let original,duplicate;
  await step('新建项目，空白画布不允许复制或批量移除',async()=>{
    await button('新建项目').click();await button('从大纲建图').waitFor();
    await open();
    for(const name of ['复制副本','复制引用','剪切显示','移除选中显示','全选本层节点'])
      assert.equal(await inMenu(name).isDisabled(),true,name);
    await page.keyboard.press('ArrowRight');
    await page.getByRole('group',{name:'记录菜单'}).waitFor();
    await page.keyboard.press('Escape');
  });
  await step('由四行大纲建图，选中有下级的校样，核对显示数和复制范围',async()=>{
    await button('从大纲建图').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'}),text=dialog.getByLabel('大纲内容');
    const outline=root+'\n  '+parent+'\n    '+leaf+'\n  '+peer;
    await text.fill(outline);await text.press('Control+a');
    assert.equal(await text.evaluate(e=>e.selectionEnd-e.selectionStart),outline.length);
    await button('添加',dialog).click();await dialog.waitFor({state:'hidden'});
    await button('适配视图').click();await count(4);
    original=await save('初稿');
    await pick(parent);await open();
    assert.match(await inMenu('复制副本').innerText(),/2/);
    assert.match(await inMenu('全选本层节点').innerText(),/4/);
    assert.equal(await inMenu('粘贴').isDisabled(),true);
  });
  await step('从菜单复制一个分支，直接用键盘粘贴，核对两条独立的新记录',async()=>{
    await command('复制副本');
    assert.equal(await canvas.evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Control+v');
    await page.getByRole('status').filter({hasText:'已粘贴独立副本'}).waitFor();
    duplicate=await save('分支副本');
    assert.equal(duplicate.records.length,6);
    const nodes=config(duplicate).nodeDisplays;
    const added=nodes.filter(n=>!config(original).nodeDisplays.some(m=>m.id===n.id));
    assert.equal(added.length,2);
    assert.ok(added.every(n=>!original.records.some(r=>r.id===n.entityId)));
    assert.ok(added.some(n=>added.some(m=>n.mailuoParentDisplayId===m.id)));
  });
  await step('同名副本各自独立，删除预览只影响一处，窄栏中的相似对象名称完整显示',async()=>{
    await pick(parent);await button('删除记录').waitFor();
    assert.equal(await page.locator('.spatial-label[data-shared]').count(),0);
    assert.equal(await sharing.count(),0);
    const similar=page.getByRole('button',{name:/^可能相似：校样/});
    await similar.waitFor();
    assert.ok(await similar.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1));
    await reviewScope('删除记录',1);
  });
  await step('菜单撤销和重做只影响刚才一次粘贴',async()=>{
    for(const [name,expected] of [['撤销',original],['重做',duplicate],['撤销',original]]){
      await command(name);await page.getByRole('status').filter({hasText:'已'+name}).waitFor();
      assert.deepEqual(await save(name+'至'+expected.records.length+'条'),expected);
    }
  });
  await step('折叠校样后只全选已展开的三个显示，移除预览保留原记录',async()=>{
    await pick(parent);await button('折叠分支').click();await count(3);await settle(page);
    await command('全选本层节点');await selection(3);
    await button('移动选中节点').click();
    const input=page.getByLabel('水平位移',{exact:true});await input.waitFor();
    assert.equal(await page.getByText('移动选中节点',{exact:true}).count(),1);
    assert.equal(await button('移动选中节点').getAttribute('aria-expanded'),'true');
    await open();assert.equal(await inMenu('重命名').isDisabled(),true);
    assert.equal(await inMenu('剪切显示').isEnabled(),true,'展开位移栏本身不会锁定选区');
    assert.match(await inMenu('复制引用').innerText(),/4/);
    await command('移除选中显示');await button('确认移除显示',removal).waitFor();
    assert.match(await removal.innerText(),/选择了 3 处显示/);
    await button('取消',removal).click();
    assert.deepEqual((await save('取消移除')).records,original.records);
  });
  await step('展开分支后在画布全选，输入框保留原生全选和剪切',async()=>{
    await pick(parent);await button('展开分支').click();await button('折叠分支').waitFor();
    // The expanded child can be off screen at the existing zoom. Select it too.
    await settle(page);await viewportCount(page,4);
    await page.mouse.click(...await center(parent));
    await page.keyboard.press('Control+a');await selection(4);
    await pick(peer);await command('重命名');
    const rename=page.getByRole('dialog',{name:'重命名节点'}),input=rename.getByRole('textbox',{name:'节点名称'});
    await input.press('Control+a');await input.press('Control+x');assert.equal(await input.inputValue(),'');
    await button('取消',rename).click();
    assert.equal(await button('取消剪切').count(),0);
  });
  await step('从菜单剪切，重新打开菜单粘贴，取消后不改动项目',async()=>{
    await pick(peer);const before=await save('剪切前');
    await command('剪切显示');await button('取消剪切').waitFor();
    await command('粘贴已剪切节点');
    const paste=page.getByRole('complementary',{name:'剪切并粘贴节点'});
    await button('关闭粘贴面板',paste).click();await button('取消剪切').click();
    assert.deepEqual(await save('取消剪切'),before);
  });
  await step('从菜单复制引用并粘贴，核对同一条记录出现两次',async()=>{
    await pick(leaf);await command('复制引用');await pick(peer);await command('粘贴引用');
    await page.getByRole('status').filter({hasText:'已粘贴引用'}).waitFor();
    const shared=await save('共享引用');
    assert.deepEqual(shared.records,original.records);
    const id=original.records.find(r=>r.fields.name===leaf).id;
    const displays=config(shared).nodeDisplays.filter(n=>n.entityId===id);
    assert.equal(displays.length,2);assert.notEqual(displays[0].id,displays[1].id);
    assert.notEqual(displays[0].mailuoParentDisplayId,displays[1].mailuoParentDisplayId);
  });
  await step('复用同一记录的两处都有链接标记，右栏明确显示共享范围',async()=>{
    await pick(leaf);await sharing.waitFor();
    const links=page.locator('.spatial-label[data-shared]:visible');
    assert.deepEqual(await links.locator('.spatial-label-text').allTextContents(),[leaf,leaf]);
  });
  await step('同一层的共享位置按显示区分，点另一处会选中对应分支',async()=>{
    const before=await save('同层定位前');
    const places=page.getByRole('group',{name:'共享记录的位置'});
    await sharing.click();await places.waitFor();
    const target=places.locator(':scope > button:enabled'),current=places.locator('[aria-current=location]');
    const ordinal=Number(/第 (\d+) 处/.exec(await target.innerText())?.[1]);
    assert.ok(ordinal===1||ordinal===2);assert.match(await current.innerText(),new RegExp('第 '+(3-ordinal)+' 处'));
    await target.click();await places.waitFor({state:'hidden'});await settle(page);
    const record=before.records.find(r=>r.fields.name===leaf);
    const node=config(before).nodeDisplays.filter(n=>n.entityId===record.id)[ordinal-1];
    const picked=page.locator('.spatial-label[data-selected=true][data-shared]:visible');
    assert.equal(await picked.getAttribute('data-render-id'),JSON.stringify(['node-display',before.views[0].id,node.id]));
    assert.deepEqual(await save('同层定位后'),before);
  });
  await step('确认删除共享记录会影响两处，取消后撤销粘贴',async()=>{
    await reviewScope('删除共享记录',2);
    await command('撤销');await viewportCount(page,4);await pick(leaf);
    await button('删除记录').waitFor();
    assert.equal(await page.locator('.spatial-label[data-shared]').count(),0);assert.equal(await sharing.count(),0);
    const undone=await save('撤销引用');
    assert.equal(config(undone).nodeDisplays.length,4);assert.deepEqual(undone.records,original.records);
  });
}
